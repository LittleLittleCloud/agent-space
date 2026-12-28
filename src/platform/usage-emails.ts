import { type Email, sendEmail, usageEmail } from "../email";
import type { Env } from "../env";
import type { Locale } from "../i18n";
import type { AppMessages } from "../i18n/messages";
import type { Service } from "./billing-service";
import { utcDay } from "./meter";
import { type PlanView, planView } from "./plans";
import { thisService } from "./shared-billing";

/**
 * Emails to people whose plan is running out: once when 80% of something is used, once when all of it
 * is, and on Pro once more when the credit after it is gone too. Nothing is sent until plans start.
 */

const CHECK_EVERY_MS = 60 * 60_000;
/** Users per cron run. With more than 12 times as many, each is checked less often than hourly. */
const CHECK_BATCH = 25;
const TYPE_OF: Record<Service, string> = { agentspace: "app", feed: "feeding", machine: "machine" };

const NEARLY = 0.8;
/** A file that does not fit is refused, so storage never quite reaches its limit. */
const FILES_FULL = 0.99;
/** Below this, files that were deleted made room, and the emails start over. */
const FILES_ROOM = 0.7;

/** What was last said about one thing. month: null for storage, which does not start again on the 1st. */
type Told = { level: number; month: string | null };
type Item = keyof AppMessages["email"]["usage"]["items"];
export type UsageNotice = { item: Item; /** 1: nearly used up, 2: used up, 3: Pro's credit too. */ level: number };

/** How far each thing of the plan is used. 0: nothing to say. */
function levels(view: PlanView): { item: Item; level: number; room: boolean; monthly: boolean }[] {
  if (view.pro) {
    const { usedUsd, allowanceUsd, creditUsd } = view.pro;
    const used = usedUsd / allowanceUsd;
    return [{ item: `${view.service}.pro`, level: used >= 1 ? (creditUsd > 0 ? 2 : 3) : used >= NEARLY ? 1 : 0, room: false, monthly: true }];
  }
  return view.counts.flatMap(({ id, used, max }) => {
    // Using the one schedule there is, is what it is for.
    if (id === "schedules") return [];
    const files = id === "files";
    const share = used / max;
    return [{ item: `${view.service}.${id}` as Item, level: share >= (files ? FILES_FULL : 1) ? 2 : share >= NEARLY ? 1 : 0, room: files && share < FILES_ROOM, monthly: !files }];
  });
}

/** What to say now, and what will have been said then. */
export function usageNotices(view: PlanView, told: Record<string, Told>, month: string): { notices: UsageNotice[]; told: Record<string, Told> } {
  const next: Record<string, Told> = {};
  const notices: UsageNotice[] = [];
  // What was said about the other plan's things stays: changing plans back and forth sends nothing twice.
  for (const [item, t] of Object.entries(told)) if (t.month === null || t.month === month) next[item] = t;
  for (const { item, level, room, monthly } of levels(view)) {
    const before = next[item]?.level ?? 0;
    if (level > before) notices.push({ item, level });
    if (room) delete next[item];
    else if (level > before) next[item] = { level, month: monthly ? month : null };
    // Credit was added after it ran out: running out again is news.
    else if (before === 3 && level === 2) next[item] = { level, month };
  }
  return { notices: notices.sort((a, b) => b.level - a.level), told: next };
}

type Row = { id: string; email: string; locale: Locale; told: string | null };

async function checkUser(env: Env, user: Row, view: PlanView, now: number, send: (env: Env, email: Email) => Promise<void>) {
  const before = user.told ?? "{}";
  const { notices, told } = usageNotices(view, JSON.parse(before) as Record<string, Told>, utcDay(now).slice(0, 7));
  const after = JSON.stringify(told);
  const save = (value: string) => env.DB.prepare("UPDATE usage_email SET told = ? WHERE user_id = ?").bind(value, user.id).run();
  // Written down first: a failure in between loses an email rather than repeating it every hour.
  if (after !== before) await save(after);
  if (!notices.length) return;
  try {
    await send(env, usageEmail(user.email, notices, user.locale));
  } catch (error) {
    await save(before);
    throw error;
  }
}

/** Cron: checks the owners of this product's spaces, each about once an hour, those not checked for longest first. */
export async function sweepUsageEmails(env: Env, now = Date.now(), service = thisService(), send = sendEmail) {
  if (!env.BILLING) return;
  try {
    // In the language of the user's first space: users have none of their own.
    const { results } = await env.DB.prepare(
      `SELECT u.id, u.email, s.locale, MIN(s.created_at), e.told FROM space s
       JOIN membership m ON m.space_id = s.id AND m.role = 'owner' JOIN user u ON u.id = m.user_id LEFT JOIN usage_email e ON e.user_id = u.id
       WHERE s.type = ? AND (e.checked_at IS NULL OR e.checked_at <= ?) GROUP BY u.id ORDER BY e.checked_at LIMIT ?`,
    )
      .bind(TYPE_OF[service], now - CHECK_EVERY_MS, CHECK_BATCH)
      .all<Row>();
    for (const user of results) {
      const view = await planView(env, user.id, service, now);
      // Plans have not started, or billing cannot be reached: the same for everyone.
      if (!view) return;
      const claimed = await env.DB.prepare(
        "INSERT INTO usage_email (user_id, checked_at, told) VALUES (?1, ?2, '{}') ON CONFLICT DO UPDATE SET checked_at = ?2 WHERE checked_at <= ?3",
      )
        .bind(user.id, now, now - CHECK_EVERY_MS)
        .run();
      // Another run was faster.
      if (!claimed.meta.changes) continue;
      try {
        await checkUser(env, user, view, now, send);
      } catch (error) {
        console.error("usage email not sent; tried again in an hour", user.id, error);
      }
    }
  } catch (error) {
    console.error("usage emails not checked; the next run tries again", error);
  }
}
