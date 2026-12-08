import { and, desc, eq, gte, inArray, isNull, lte } from "drizzle-orm";

import type { Locale } from "../../../i18n";
import { parseSpaceTime } from "../../../lib/time";
import type { ReadContext, ReminderDue } from "../../../platform/space-type";
import { membership } from "../../../db/schema";
import { feedingAgendaCheck, feedingCustomItem, feedingEvent } from "../schema";
import type { FeedingSettings } from "../settings";
import { addDays, babyAge, daysBetween, localDate, monthAnniversary } from "./age";
import { isoWeek } from "./agenda";
import { agendaFor, type AgendaEntry } from "./agenda-tools";
import { bandFor } from "./catalog";
import { customKey } from "./custom";
import { AAP_CHECKUPS, CDC_SELF_CHECKS, NHC_CHECKUPS, NHC_WARNING_AGES } from "./schedules";
import { SOURCES, type SourceId } from "./sources";
import { guideSettingsOf } from "./tools";

/** Reminder kinds members can turn off one by one (Family & settings). */
export const FEEDING_REMINDER_KINDS = [
  { id: "month", label: { "zh-CN": "满月提醒", en: "Monthly milestones" } },
  { id: "daily", label: { "zh-CN": "今日待办", en: "Daily to-dos" } },
  { id: "nudge", label: { "zh-CN": "未完成提醒", en: "Unfinished to-dos" } },
  { id: "checkup", label: { "zh-CN": "体检提醒", en: "Check-up reminders" } },
  { id: "selfcheck", label: { "zh-CN": "里程碑自查", en: "Milestone self-checks" } },
  { id: "warning", label: { "zh-CN": "预警提醒", en: "Warning signs" } },
  { id: "weight", label: { "zh-CN": "称重提醒", en: "Weigh-in reminders" } },
  { id: "solids", label: { "zh-CN": "辅食提醒", en: "Starting solids" } },
  { id: "safety", label: { "zh-CN": "安全提醒", en: "Safety tips" } },
  { id: "custom", label: { "zh-CN": "家人待办", en: "Family to-dos" } },
] as const;

/** Local times: the morning list, the afternoon nudge, and midday for everything else. */
export const REMIND_AT = "09:00";
export const NUDGE_AT = "16:00";
export const MIDDAY_AT = "12:00";
/** Family to-dos: the evening before, and on the day one hour before their time (or at REMIND_AT). */
export const EVE_AT = "20:00";

/** "趴趴〔AAP〕" / "Tummy time [AAP]": every reminder line shows where it comes from. */
export function tagged(text: string, sources: SourceId[], locale: Locale): string {
  const labels = sources.map((s) => SOURCES[s].label[locale]);
  if (!labels.length) return text;
  return locale === "zh-CN" ? `${text}〔${labels.join("、")}〕` : `${text} [${labels.join(", ")}]`;
}

const join = (entries: AgendaEntry[], locale: Locale) => entries.map((e) => tagged(e.text, e.sources, locale)).join(" · ");

const text = {
  "zh-CN": {
    month: (name: string, n: number, corrected: boolean) => `${name}${corrected ? "矫正月龄" : ""}满 ${n} 个月了`,
    monthBody: (items: string) => (items ? `本月重点：${items}` : "看看这个月的成长指南"),
    daily: (name: string) => `${name}的今日待办`,
    nudge: (name: string, n: number) => `${name}今天还有 ${n} 项待办`,
    checkup: (name: string, n: number) => `${name}的 ${n} 月龄体检快到了`,
    checkupBody: (date: string, n: number) => `${date} 满 ${n} 个月，记得预约儿保体检`,
    selfcheck: (name: string, n: number) => `${name}的 ${n} 个月里程碑自查`,
    selfcheckBody: "对照本月里程碑看看做到了哪些，没做到的下次体检时问问医生",
    warning: (name: string, n: number) => `${name} ${n} 个月：出现以下情况请咨询医生`,
    warningJoin: "；",
    weight: "该称体重了",
    weightBody: (days: number) => `已经 ${days} 天没有记录体重了`,
    solids: (name: string) => `${name}满 6 个月了`,
    solidsBody: "可以开始添加辅食，从富含铁的食物开始",
    roll: "宝宝快会翻身了",
    rollBody: "不要把宝宝单独留在床上或沙发上，收好小物件和纽扣电池",
    crawl: "宝宝快会爬了",
    crawlBody: "做一次居家安全检查：插座保护、楼梯栅栏、桌角防撞",
    customEve: (what: string, time: string | null) => `明天${time ? ` ${time}` : ""}：${what}`,
    customDay: (what: string, time: string | null) => `今天${time ? ` ${time}` : ""}：${what}`,
    customBody: (who: string) => `${who} 添加的待办`,
  },
  en: {
    month: (name: string, n: number, corrected: boolean) => `${name} is ${n} month${n === 1 ? "" : "s"} old${corrected ? " (corrected)" : ""}`,
    monthBody: (items: string) => (items ? `This month: ${items}` : "See this month's growth guide"),
    daily: (name: string) => `Today for ${name}`,
    nudge: (name: string, n: number) => `${n} to-do${n === 1 ? "" : "s"} left today for ${name}`,
    checkup: (name: string, n: number) => `${name}'s ${n}-month check-up is coming up`,
    checkupBody: (date: string, n: number) => `${n} months on ${date}: book the check-up`,
    selfcheck: (name: string, n: number) => `${n}-month milestone check for ${name}`,
    selfcheckBody: "Go through this month's milestones; ask the doctor about any not reached yet at the next check-up",
    warning: (name: string, n: number) => `${name} at ${n} months: see the doctor if any of these apply`,
    warningJoin: "; ",
    weight: "Time for a weigh-in",
    weightBody: (days: number) => `No weight logged for ${days} days`,
    solids: (name: string) => `${name} is 6 months old`,
    solidsBody: "Time to start solids, beginning with iron-rich foods",
    roll: "Rolling over is coming",
    rollBody: "Never leave the baby alone on a bed or sofa; put away small objects and button batteries",
    crawl: "Crawling is coming",
    crawlBody: "Do a baby-proofing check: outlet covers, stair gates, corner guards",
    customEve: (what: string, time: string | null) => `Tomorrow${time ? ` ${time}` : ""}: ${what}`,
    customDay: (what: string, time: string | null) => `Today${time ? ` ${time}` : ""}: ${what}`,
    customBody: (who: string) => `Added by ${who}`,
  },
};

/** Weigh-in reminders: weekly in the first month, then monthly. */
const weightGapDays = (ageDays: number) => (ageDays < 30 ? 7 : 30);

const has = (settings: FeedingSettings, ...sources: SourceId[]) => sources.some((s) => settings.guideSources.includes(s));

/** The feeding type's `reminders` hook. Every rule is a pure function of the settings, the log and the date. */
export async function feedingReminders(ctx: ReadContext, window: { from: Date; to: Date }): Promise<ReminderDue[]> {
  const settings = guideSettingsOf(ctx);
  // The guide's rules need it on and a birth date; the family's own to-dos are reminded regardless.
  const birth = settings.guideEnabled ? settings.birthDate : undefined;
  const tz = ctx.space.timezone;
  const locale = ctx.space.locale;
  const tx = text[locale];
  const name = settings.babyName ?? ctx.space.name;
  const url = `/spaces/${ctx.space.id}/growth`;
  const out: ReminderDue[] = [];
  const inWindow = (at: Date) => at.getTime() > window.from.getTime() && at.getTime() <= window.to.getTime();
  const at = (date: string, time: string) => parseSpaceTime(`${date}T${time}`, tz)!;
  const push = (r: ReminderDue) => out.push(r);

  // Family to-dos (one-off): the evening before and on the day, unless checked off or deleted.
  const firstDay = localDate(window.from, tz);
  const lastDay = addDays(localDate(window.to, tz), 1);
  const items = await ctx.db
    .select()
    .from(feedingCustomItem)
    .where(and(eq(feedingCustomItem.spaceId, ctx.space.id), isNull(feedingCustomItem.deletedAt), eq(feedingCustomItem.repeat, "none"), gte(feedingCustomItem.date, firstDay), lte(feedingCustomItem.date, lastDay)));
  if (items.length) {
    const done = new Set(
      (
        await ctx.db
          .select({ key: feedingAgendaCheck.itemKey })
          .from(feedingAgendaCheck)
          .where(and(eq(feedingAgendaCheck.spaceId, ctx.space.id), isNull(feedingAgendaCheck.deletedAt), inArray(feedingAgendaCheck.itemKey, items.map((i) => customKey(i.id)))))
      ).map((r) => r.key),
    );
    const names = new Map(
      (await ctx.db.select({ userId: membership.userId, name: membership.displayName }).from(membership).where(eq(membership.spaceId, ctx.space.id))).map((m) => [m.userId, m.name]),
    );
    for (const item of items) {
      if (done.has(customKey(item.id))) continue;
      const who = names.get(item.createdBy) ?? "—";
      const eve = at(addDays(item.date, -1), EVE_AT);
      const day = item.time ? new Date(at(item.date, item.time).getTime() - 3600_000) : at(item.date, REMIND_AT);
      // Keys carry the date, so a to-do moved to another day is reminded again.
      if (inWindow(eve)) push({ key: `custom:${item.id}:${item.date}:eve`, kind: "custom", dueAt: eve, title: tx.customEve(item.text, item.time), body: tx.customBody(who), url });
      if (inWindow(day)) push({ key: `custom:${item.id}:${item.date}:day`, kind: "custom", dueAt: day, title: tx.customDay(item.text, item.time), body: tx.customBody(who), url });
    }
  }

  const last = localDate(window.to, tz);
  for (let date = localDate(window.from, tz), i = 0; date <= last && i < 7; date = addDays(date, 1), i++) {
    const age = birth && daysBetween(birth, date) >= 0 ? babyAge(settings, at(date, MIDDAY_AT), tz) : null;
    const agendaAt = async () => agendaFor(ctx, date, locale);

    // 09:00: month anniversary (with the day's to-dos), otherwise the to-do list.
    const morning = at(date, REMIND_AT);
    if (inWindow(morning)) {
      const daily = (await agendaAt()).entries.filter((e) => e.cadence === "daily");
      const n = age?.months ?? -1;
      if (age && n >= 1 && n <= 36 && age.days >= 0 && monthAnniversary(age.from, n) === date) {
        push({ key: `month:${n}`, kind: "month", dueAt: morning, title: tx.month(name, n, age.corrected), body: tx.monthBody(join(daily.slice(0, 3), locale)), url });
      } else {
        const open = daily.filter((e) => !e.done);
        if (open.length) push({ key: `daily:${date}`, kind: "daily", dueAt: morning, title: tx.daily(name), body: join(open, locale), url });
      }
    }

    // 16:00: what is still open today.
    const afternoon = at(date, NUDGE_AT);
    if (inWindow(afternoon)) {
      const open = (await agendaAt()).entries.filter((e) => e.cadence === "daily" && !e.done);
      if (open.length) push({ key: `nudge:${date}`, kind: "nudge", dueAt: afternoon, title: tx.nudge(name, open.length), body: join(open, locale), url });
    }

    // 12:00: check-ups, self-checks, weigh-ins, solids, safety.
    const midday = at(date, MIDDAY_AT);
    if (!birth || !age || !inWindow(midday)) continue;

    // Check-ups follow chronological age, 7 days ahead; one reminder when both schedules agree.
    for (const n of [...new Set([...NHC_CHECKUPS, ...AAP_CHECKUPS])].sort((a, b) => a - b)) {
      const sources = [...(NHC_CHECKUPS.includes(n) && has(settings, "nhc") ? ["nhc" as const] : []), ...(AAP_CHECKUPS.includes(n) && has(settings, "aap") ? ["aap" as const] : [])];
      const day = monthAnniversary(birth, n);
      if (sources.length && addDays(day, -7) === date) {
        push({ key: `checkup:${n}m`, kind: "checkup", dueAt: midday, title: tx.checkup(name, n), body: tagged(tx.checkupBody(day, n), sources, locale), url });
      }
    }

    // CDC self-checks a week after each checklist age (corrected age when it applies).
    if (has(settings, "cdc")) {
      for (const n of CDC_SELF_CHECKS) {
        if (addDays(monthAnniversary(age.from, n), 7) === date) {
          push({ key: `selfcheck:${n}m`, kind: "selfcheck", dueAt: midday, title: tx.selfcheck(name, n), body: tagged(tx.selfcheckBody, ["cdc"], locale), url });
        }
      }
    }

    // NHC warning signs a week after each warning age, as their own push (members can turn them off separately).
    if (has(settings, "nhc")) {
      for (const n of NHC_WARNING_AGES) {
        const signs = bandFor(n).warnings;
        if (signs.length && addDays(monthAnniversary(age.from, n), 7) === date) {
          const body = tagged(signs.map((w) => w.text[locale]).join(tx.warningJoin), ["nhc"], locale);
          push({ key: `warning:${n}m`, kind: "warning", dueAt: midday, title: tx.warning(name, n), body, url: `${url}#warnings` });
        }
      }
    }

    if (has(settings, "common")) {
      const lastWeight = await ctx.db
        .select({ at: feedingEvent.occurredAt })
        .from(feedingEvent)
        .where(and(eq(feedingEvent.spaceId, ctx.space.id), eq(feedingEvent.kind, "weight"), isNull(feedingEvent.deletedAt)))
        .orderBy(desc(feedingEvent.occurredAt))
        .get();
      const since = lastWeight ? localDate(lastWeight.at, tz) : birth;
      const gap = daysBetween(since, date);
      const chronological = daysBetween(birth, date);
      if (chronological > 0 && gap >= weightGapDays(chronological)) {
        push({ key: `weight:${isoWeek(date)}`, kind: "weight", dueAt: midday, title: tx.weight, body: tagged(tx.weightBody(gap), ["common"], locale), url });
      }
      // The day after the 4- and 7-month anniversaries, ahead of rolling and crawling.
      if (addDays(monthAnniversary(age.from, 4), 1) === date) push({ key: "safety:roll", kind: "safety", dueAt: midday, title: tx.roll, body: tagged(tx.rollBody, ["common"], locale), url });
      if (addDays(monthAnniversary(age.from, 7), 1) === date) push({ key: "safety:crawl", kind: "safety", dueAt: midday, title: tx.crawl, body: tagged(tx.crawlBody, ["common"], locale), url });
    }

    // Solids: from 6 months while no solid feed is logged (until 9 months).
    if (has(settings, "nhc") && age.months >= 6 && age.months < 9) {
      const solid = await ctx.db
        .select({ id: feedingEvent.id })
        .from(feedingEvent)
        .where(and(eq(feedingEvent.spaceId, ctx.space.id), eq(feedingEvent.method, "solid"), isNull(feedingEvent.deletedAt)))
        .get();
      if (!solid) push({ key: "solids:6m", kind: "solids", dueAt: midday, title: tx.solids(name), body: tagged(tx.solidsBody, ["nhc"], locale), url });
    }
  }
  return out;
}
