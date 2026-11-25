import type { Locale } from "../../../i18n";
import { parseSpaceTime } from "../../../lib/time";
import type { ReadContext, ReminderDue } from "../../../platform/space-type";
import { addDays, babyAge, localDate, monthAnniversary } from "./age";
import { agendaFor, type AgendaEntry } from "./agenda-tools";
import { SOURCES, type SourceId } from "./sources";
import { guideSettingsOf } from "./tools";

/** Reminder kinds members can turn off one by one (Family & settings). */
export const FEEDING_REMINDER_KINDS = [
  { id: "month", label: { "zh-CN": "满月提醒", en: "Monthly milestones" } },
  { id: "daily", label: { "zh-CN": "今日待办", en: "Daily to-dos" } },
] as const;

/** Local time most reminders go out. */
export const REMIND_AT = "09:00";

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
  },
  en: {
    month: (name: string, n: number, corrected: boolean) => `${name} is ${n} month${n === 1 ? "" : "s"} old${corrected ? " (corrected)" : ""}`,
    monthBody: (items: string) => (items ? `This month: ${items}` : "See this month's growth guide"),
    daily: (name: string) => `Today for ${name}`,
  },
};

/** Local dates whose reminder time falls inside the window (a sweep window spans minutes, at most a few days). */
function datesIn(window: { from: Date; to: Date }, timeZone: string): { date: string; at: Date }[] {
  const out: { date: string; at: Date }[] = [];
  const last = localDate(window.to, timeZone);
  for (let d = localDate(window.from, timeZone), i = 0; d <= last && i < 7; d = addDays(d, 1), i++) {
    const at = parseSpaceTime(`${d}T${REMIND_AT}`, timeZone)!;
    if (at.getTime() > window.from.getTime() && at.getTime() <= window.to.getTime()) out.push({ date: d, at });
  }
  return out;
}

/** The feeding type's `reminders` hook: month anniversaries and the morning to-do list. */
export async function feedingReminders(ctx: ReadContext, window: { from: Date; to: Date }): Promise<ReminderDue[]> {
  const settings = guideSettingsOf(ctx);
  if (!settings.guideEnabled || !settings.birthDate) return [];
  const tz = ctx.space.timezone;
  const locale = ctx.space.locale;
  const tx = text[locale];
  const name = settings.babyName ?? ctx.space.name;
  const url = `/spaces/${ctx.space.id}/growth`;
  const out: ReminderDue[] = [];

  for (const { date, at } of datesIn(window, tz)) {
    const age = babyAge(settings, at, tz);
    if (!age) continue;
    const agenda = await agendaFor(ctx, date, locale);
    const daily = (agenda?.entries ?? []).filter((e) => e.cadence === "daily");

    const n = age.months;
    if (n >= 1 && n <= 36 && age.days >= 0 && monthAnniversary(age.from, n) === date) {
      out.push({
        key: `month:${n}`,
        kind: "month",
        dueAt: at,
        title: tx.month(name, n, age.corrected),
        body: tx.monthBody(join(daily.slice(0, 3), locale)),
        url,
      });
      // The month reminder already carries the day's to-dos.
      continue;
    }

    const open = daily.filter((e) => !e.done);
    if (open.length) out.push({ key: `daily:${date}`, kind: "daily", dueAt: at, title: tx.daily(name), body: join(open, locale), url });
  }
  return out;
}
