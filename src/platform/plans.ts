import type { Env } from "../env";
import { monthUsage, ownerHasCredit } from "./billing";
import type { Plan } from "./billing-service";
import { SpaceError } from "./errors";
import type { Schedule } from "./schedule";

/**
 * What the owner's plan lets their apps do. The shared billing service says which plan that is; until
 * plans start there (or without BILLING) nothing here applies and only the owner's credit counts.
 * If billing cannot be reached, apps go on.
 */

const MB = 1024 * 1024;

/** Counted over all apps the user owns; per month is per UTC month. */
export const FREE_LIMITS = { apps: 3, runs: 10_000, publishes: 100, schedules: 1, scheduleMinutes: 60, fileBytes: 200 * MB } as const;
/** Runs and publishes are paid for, and the limits of each app apply (APP_LIMITS, SCHEDULE_LIMITS, BLOB_LIMITS). */
export const PRO_LIMITS = { apps: 20 } as const;

const appLimit = (plan: Plan) => (plan.plan === "free" ? FREE_LIMITS : PRO_LIMITS).apps;

export async function planOf(env: Env, userId: string): Promise<Plan | null> {
  if (!env.BILLING) return null;
  try {
    return await env.BILLING.getPlan({ userId, service: "agentspace" });
  } catch (error) {
    console.error("no plan from billing; no limits applied", error);
    return null;
  }
}

const ownerOf = async (env: Env, spaceId: string) =>
  (await env.DB.prepare("SELECT user_id FROM membership WHERE space_id = ? AND role = 'owner'").bind(spaceId).first<{ user_id: string }>())?.user_id;

/** The owner's apps, the ones that run first: those they chose to keep, then the oldest. */
async function appsOf(env: Env, ownerId: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT s.id FROM membership m JOIN space s ON s.id = m.space_id WHERE m.user_id = ? AND m.role = 'owner' AND s.type = 'app'
     ORDER BY m.kept_at IS NULL, m.kept_at DESC, s.created_at, s.id`,
  )
    .bind(ownerId)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

/** Bytes of the files in all the owner's apps, uploads under way included. */
const fileBytesOf = async (env: Env, ownerId: string) =>
  Number(
    (
      await env.DB.prepare(
        "SELECT SUM(b.bytes) AS n FROM membership m JOIN space s ON s.id = m.space_id AND s.type = 'app' JOIN blob b ON b.space_id = s.id WHERE m.user_id = ? AND m.role = 'owner'",
      )
        .bind(ownerId)
        .first<{ n: number | null }>()
    )?.n ?? 0,
  );

const limit = (message: string, details?: Record<string, unknown>) => new SpaceError("plan_limit", message, details);
const USAGE_PAGE = "The owner can see it on their Usage page.";
const count = (n: number) => n.toLocaleString("en");

const noCredit = () =>
  new SpaceError("credit_exhausted", "This app is paused: its owner's credit is used up. It runs again as soon as the owner has credit; they can see it on their Usage page.");

/** Before code of an app runs: throws if the owner's plan or credit does not allow it now. */
export async function checkRun(env: Env, spaceId: string, now = Date.now()) {
  const ownerId = await ownerOf(env, spaceId);
  const plan = ownerId ? await planOf(env, ownerId) : null;
  if (!ownerId || !plan) {
    if (!(await ownerHasCredit(env, spaceId, now))) throw noCredit();
    return;
  }
  const apps = appLimit(plan);
  if (!(await appsOf(env, ownerId)).slice(0, apps).includes(spaceId)) {
    throw limit(`This app is paused: its owner's plan runs ${apps} apps, and they have more. They choose which ones run on their Usage page.`);
  }
  if (plan.plan === "pro") {
    if (plan.available <= 0) throw noCredit();
  } else if ((await monthUsage(env, ownerId, now)).runs >= FREE_LIMITS.runs) {
    throw limit(`This app is paused: its owner's apps have used the ${count(FREE_LIMITS.runs)} runs of their Free plan this month. They run again on the 1st (UTC). ${USAGE_PAGE}`);
  }
}

/** Before actions.js is published, after checkRun. */
export async function checkPublish(env: Env, spaceId: string, now = Date.now()) {
  const ownerId = await ownerOf(env, spaceId);
  if (!ownerId || (await planOf(env, ownerId))?.plan !== "free") return;
  if ((await monthUsage(env, ownerId, now)).publishes >= FREE_LIMITS.publishes) {
    throw limit(`The Free plan has ${FREE_LIMITS.publishes} publishes of actions.js a month, and they are used up until the 1st (UTC). The live version keeps running, and index.html can still be published.`);
  }
}

const oftenEnough = (schedule: Schedule) => !("everyMinutes" in schedule) || schedule.everyMinutes >= FREE_LIMITS.scheduleMinutes;
const SCHEDULE_RULE = `The Free plan has ${FREE_LIMITS.schedules} scheduled action over all the owner's apps, at most once an hour`;

/** The scheduled actions of the owner's running apps that the Free plan allows, in a fixed order. */
async function freeSchedules(env: Env, ownerId: string) {
  const apps = (await appsOf(env, ownerId)).slice(0, FREE_LIMITS.apps);
  const { results } = await env.DB.prepare("SELECT space_id, action, schedule FROM app_schedule WHERE space_id IN (SELECT value FROM json_each(?)) ORDER BY action")
    .bind(JSON.stringify(apps))
    .all<{ space_id: string; action: string; schedule: string }>();
  return results.filter((r) => oftenEnough(JSON.parse(r.schedule) as Schedule)).sort((a, b) => apps.indexOf(a.space_id) - apps.indexOf(b.space_id));
}

/** Whether an app may be published with these schedules. */
export async function checkSchedules(env: Env, spaceId: string, schedules: Schedule[]) {
  if (!schedules.length) return;
  const ownerId = await ownerOf(env, spaceId);
  if (!ownerId || (await planOf(env, ownerId))?.plan !== "free") return;
  const elsewhere = (await freeSchedules(env, ownerId)).filter((r) => r.space_id !== spaceId).length;
  if (!schedules.every(oftenEnough) || schedules.length + elsewhere > FREE_LIMITS.schedules) {
    throw limit(`${SCHEDULE_RULE}.${elsewhere ? " Another of their apps already has it." : ""} Nothing was published.`);
  }
}

/** Before a scheduled run: after moving to Free, more may be scheduled than it allows. */
export async function checkScheduled(env: Env, spaceId: string, action: string) {
  const ownerId = await ownerOf(env, spaceId);
  if (!ownerId || (await planOf(env, ownerId))?.plan !== "free") return;
  const allowed = (await freeSchedules(env, ownerId)).slice(0, FREE_LIMITS.schedules);
  if (!allowed.some((r) => r.space_id === spaceId && r.action === action)) throw limit(`${SCHEDULE_RULE}, so this one did not run.`);
}

/** Before `bytes` more are stored in an app; 0 asks whether it is full already. */
export async function checkFiles(env: Env, spaceId: string, bytes: number) {
  const ownerId = await ownerOf(env, spaceId);
  const plan = ownerId ? await planOf(env, ownerId) : null;
  if (!ownerId || !plan) return;
  if (plan.plan === "pro") {
    if (plan.available <= 0) throw new SpaceError("credit_exhausted", "No files can be added: the credit of this app's owner is used up. The files already here stay.");
    return;
  }
  const used = await fileBytesOf(env, ownerId);
  if (bytes ? used + bytes > FREE_LIMITS.fileBytes : used >= FREE_LIMITS.fileBytes) {
    throw new SpaceError("quota_exceeded", `The Free plan of this app's owner has ${FREE_LIMITS.fileBytes / MB} MB for the files of all their apps, and it is full. ${USAGE_PAGE}`);
  }
}

/** Before a user gets another app. */
export async function checkNewApp(env: Env, userId: string) {
  const plan = await planOf(env, userId);
  if (!plan) return;
  const apps = appLimit(plan);
  if ((await appsOf(env, userId)).length >= apps) throw limit(`The user's plan has ${apps} apps, and they own that many. Change one of them, or delete one first.`);
}

/** Chooses which apps run when the plan has fewer than the user owns. */
export async function keepApps(env: Env, userId: string, spaceIds: unknown, now = Date.now()) {
  const plan = await planOf(env, userId);
  if (!plan) throw new SpaceError("invalid_input", "All apps run.");
  const owned = await appsOf(env, userId);
  const apps = appLimit(plan);
  if (!Array.isArray(spaceIds) || !spaceIds.length || new Set(spaceIds).size > apps) throw new SpaceError("invalid_input", `Choose 1 to ${apps} apps.`);
  if (!spaceIds.every((id) => owned.includes(id as string))) throw new SpaceError("not_found", "Choose from the apps you own.");
  await env.DB.prepare("UPDATE membership SET kept_at = CASE WHEN space_id IN (SELECT value FROM json_each(?)) THEN ? END WHERE user_id = ? AND role = 'owner'")
    .bind(JSON.stringify(spaceIds), now, userId)
    .run();
}

/** For the usage page. */
export type PlanView = {
  plan: Plan["plan"];
  appLimit: number;
  /** All apps the user owns, and whether each runs under the plan. */
  apps: { spaceId: string; runs: boolean }[];
  /** Free only: this month's counts, and what there is now. */
  free: { runs: number; publishes: number; schedules: number; fileBytes: number } | null;
  /** Pro only. */
  pro: { allowanceUsd: number; usedUsd: number; creditUsd: number } | null;
};

export async function planView(env: Env, userId: string, now = Date.now()): Promise<PlanView | null> {
  const plan = await planOf(env, userId);
  if (!plan) return null;
  const max = appLimit(plan);
  const apps = (await appsOf(env, userId)).map((spaceId, i) => ({ spaceId, runs: i < max }));
  if (plan.plan === "pro") {
    const left = Math.max(0, plan.allowance - plan.used);
    return { plan: "pro", appLimit: max, apps, free: null, pro: { allowanceUsd: plan.allowance / 1e6, usedUsd: Math.min(plan.used, plan.allowance) / 1e6, creditUsd: (plan.available - left) / 1e6 } };
  }
  const [usage, fileBytes, schedules] = await Promise.all([monthUsage(env, userId, now), fileBytesOf(env, userId), freeSchedules(env, userId)]);
  return { plan: "free", appLimit: max, apps, free: { runs: usage.runs, publishes: usage.publishes, schedules: schedules.length, fileBytes }, pro: null };
}
