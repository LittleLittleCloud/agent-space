import { and, eq, gte, inArray, isNull, lt } from "drizzle-orm";
import * as z from "zod/v4";

import { membership } from "../../../db/schema";
import { LOCALES, type Locale } from "../../../i18n";
import { parseSpaceTime } from "../../../lib/time";
import { SpaceError } from "../../../platform/errors";
import { hasRole } from "../../../platform/roles";
import type { ReadContext, ReadTool, ToolContext, WriteTool } from "../../../platform/space-type";
import { MILESTONE_KEYS, milestonePhotos } from "../photos";
import { feedingAgendaCheck, feedingEvent } from "../schema";
import { addDays, babyAge, localDate, type BabyAge } from "./age";
import { customCandidates, isOverdue, presentCustom } from "./custom";
import { periodOf, templatesFor, type AgendaCadence, type AgendaTemplate } from "./agenda";
import { visible, type SourceId } from "./sources";
import { guideSettingsOf, presentSources } from "./tools";

export type AgendaEntry = {
  key: string;
  cadence: AgendaCadence;
  period: string;
  text: string;
  sources: SourceId[];
  done: boolean;
  /** Ticked by someone (null when only the log marked it done, or not done). */
  checked: { by: string; via: string; at: string; note: string | null; happenedOn: string | null } | null;
  doneByData: boolean;
  /** First-time items: an album photo is linked to it, which counts as done. */
  doneByPhoto?: boolean;
  /** First-time items: the newest linked album photos (thumbnail URLs); empty when there are none yet. */
  photos?: { id: string; takenAt: string; thumb: string }[];
  /** Present on to-dos the family added (sources is empty for them: they come from the family). */
  custom?: ReturnType<typeof presentCustom> & { overdue: boolean };
};

/** age is null when there is no birth date (or the guide is off): only the family's own to-dos then. */
export type Agenda = { date: string; age: BabyAge | null; entries: AgendaEntry[]; enabledSources: SourceId[] };

const mondayOf = (date: string) => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
  return addDays(date, 1 - dow);
};

async function dataDone(ctx: ReadContext, date: string, templates: AgendaTemplate[]) {
  const tz = ctx.space.timezone;
  const done = new Set<string>();
  const window = async (start: string, days: number, where: ReturnType<typeof eq>) =>
    ctx.db
      .select({ id: feedingEvent.id })
      .from(feedingEvent)
      .where(
        and(
          eq(feedingEvent.spaceId, ctx.space.id),
          isNull(feedingEvent.deletedAt),
          where,
          gte(feedingEvent.occurredAt, parseSpaceTime(`${start}T00:00`, tz)!),
          lt(feedingEvent.occurredAt, parseSpaceTime(`${addDays(start, days)}T00:00`, tz)!),
        ),
      )
      .get();
  for (const t of templates) {
    if (t.doneBy === "weight_this_week" && (await window(mondayOf(date), 7, eq(feedingEvent.kind, "weight")))) done.add(t.key);
    if (t.doneBy === "solid_today" && (await window(date, 1, eq(feedingEvent.method, "solid")))) done.add(t.key);
  }
  return done;
}

/** The to-dos for one local day, with who ticked what: the guide's items for the baby's age plus the family's own. */
export async function agendaFor(ctx: ReadContext, date: string, lang: Locale): Promise<Agenda> {
  const settings = guideSettingsOf(ctx);
  const age = settings.guideEnabled ? babyAge(settings, parseSpaceTime(`${date}T12:00`, ctx.space.timezone)!, ctx.space.timezone) : null;
  const enabled = settings.guideSources;
  const templates = age ? visible(templatesFor(age.months), enabled) : [];
  const custom = await customCandidates(ctx, date);
  const keys = [...templates.map((t) => t.key), ...custom.map((c) => c.key)];
  const checks = keys.length
    ? await ctx.db
        .select({ check: feedingAgendaCheck, name: membership.displayName })
        .from(feedingAgendaCheck)
        .leftJoin(membership, and(eq(membership.spaceId, feedingAgendaCheck.spaceId), eq(membership.userId, feedingAgendaCheck.checkedBy)))
        .where(and(eq(feedingAgendaCheck.spaceId, ctx.space.id), isNull(feedingAgendaCheck.deletedAt), inArray(feedingAgendaCheck.itemKey, keys)))
    : [];
  const byKey = new Map(checks.map((c) => [`${c.check.itemKey}|${c.check.period}`, c]));
  const checkedOf = (key: string, period: string) => {
    const c = byKey.get(`${key}|${period}`);
    return c ? { by: c.name ?? "former member", via: c.check.via, at: c.check.at.toISOString(), note: c.check.note, happenedOn: c.check.happenedOn } : null;
  };
  const fromData = await dataDone(ctx, date, templates);
  const photos = await milestonePhotos(ctx, templates.map((t) => t.key));
  const entries = templates.map((t): AgendaEntry => {
    const period = periodOf(t.cadence, date);
    const checked = checkedOf(t.key, period);
    const doneByData = fromData.has(t.key);
    const entry: AgendaEntry = { key: t.key, cadence: t.cadence, period, text: t.text[lang], sources: t.sources.filter((s) => enabled.includes(s)), done: !!checked || doneByData, checked, doneByData };
    if (MILESTONE_KEYS.includes(t.key)) {
      const linked = photos.get(t.key) ?? [];
      Object.assign(entry, { photos: linked, doneByPhoto: linked.length > 0, done: entry.done || linked.length > 0 });
    }
    return entry;
  });
  for (const c of custom) {
    const checked = checkedOf(c.key, c.period);
    // A one-off to-do that was done drops off once its day has passed; an open one stays as overdue.
    if (c.item.repeat === "none" && checked && date > c.item.date) continue;
    entries.push({
      key: c.key,
      cadence: c.cadence,
      period: c.period,
      text: c.item.text,
      sources: [],
      done: !!checked,
      checked,
      doneByData: false,
      custom: { ...presentCustom(c.item, c.addedBy), overdue: !checked && isOverdue(c.item, date) },
    });
  }
  return { date, age, entries, enabledSources: enabled };
}

const dateInput = z.iso.date().optional().describe("Local date, YYYY-MM-DD. Defaults to today in the space time zone.");
const langInput = z.enum(LOCALES).default("en").describe("Language of the item texts. Agents can leave the default and translate.");

async function requireAgenda(ctx: ToolContext, date: string | undefined, lang: Locale) {
  return agendaFor(ctx, date ?? localDate(ctx.now, ctx.space.timezone), lang);
}

const getAgenda: ReadTool<{ date: typeof dateInput; lang: typeof langInput }> = {
  kind: "read",
  name: "get_agenda",
  title: "Today's to-dos",
  description:
    "The to-dos for a day (default today): the growth guide's daily, weekly and one-off items for the baby's age (skin-to-skin, tummy time, check-ups, milestone self-checks, first times; a first time with album photos counts as done and lists them), each with its sources, plus the family's own to-dos (custom: {...}, overdue ones included), and whether someone already did each. Use it for 'what should we do today'. The guide's items need a birth date and the guide turned on; the family's own to-dos always show.",
  minRole: "viewer",
  input: { date: dateInput, lang: langInput },
  async run(ctx, input) {
    const agenda = await requireAgenda(ctx, input.date, input.lang);
    return {
      date: agenda.date,
      age: agenda.age && { months: agenda.age.months, days: agenda.age.days, corrected: agenda.age.corrected },
      items: agenda.entries,
      sources: presentSources(agenda.enabledSources, input.lang),
    };
  },
};

const checkText = {
  "zh-CN": { check: (who: string, what: string) => `${who} 完成了：${what}`, uncheck: (who: string, what: string) => `${who} 取消勾选：${what}` },
  en: { check: (who: string, what: string) => `${who} checked off: ${what}`, uncheck: (who: string, what: string) => `${who} unchecked: ${what}` },
};

function findEntry(agenda: Agenda, key: string) {
  const entry = agenda.entries.find((e) => e.key === key);
  if (!entry) {
    throw new SpaceError("invalid_input", `${key} is not on the agenda for ${agenda.date}. Valid keys: ${agenda.entries.map((e) => e.key).join(", ")}.`);
  }
  return entry;
}

const checkAgendaItem: WriteTool<{
  key: z.ZodString;
  date: typeof dateInput;
  note: z.ZodOptional<z.ZodString>;
  happenedOn: z.ZodOptional<z.ZodISODate>;
}> = {
  kind: "write",
  name: "check_agenda_item",
  title: "Check off a growth to-do",
  description:
    "Mark a to-do from get_agenda as done, e.g. when the user says 'we just did 5 minutes of tummy time' (key tummy_time, note '5 min'). For first-time items (first_smile, first_roll, first_steps) pass happenedOn. Read back what was checked off.",
  minRole: "member",
  input: {
    key: z.string().min(1).max(64).describe("Item key from get_agenda"),
    date: dateInput,
    note: z.string().trim().max(200).optional(),
    happenedOn: z.iso.date().optional().describe("For first-time items: the day it happened"),
  },
  async plan(ctx, input) {
    const agenda = await requireAgenda(ctx, input.date, ctx.space.locale);
    const entry = findEntry(agenda, input.key);
    const at = ctx.now.getTime();
    return {
      statements: [
        ctx.env.DB.prepare(
          `INSERT INTO feeding_agenda_check (space_id, item_key, period, checked_by, via, note, happened_on, at, deleted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
           ON CONFLICT (space_id, item_key, period) DO UPDATE SET checked_by = excluded.checked_by, via = excluded.via,
             note = excluded.note, happened_on = excluded.happened_on, at = excluded.at, deleted_at = NULL`,
        ).bind(ctx.space.id, entry.key, entry.period, ctx.actor.userId, ctx.actor.via, input.note ?? null, input.happenedOn ?? null, at),
      ],
      result: { checked: { key: entry.key, period: entry.period, text: entry.text, note: input.note ?? null, happenedOn: input.happenedOn ?? null } },
      activity: {
        entityType: "feeding_agenda",
        entityId: `${entry.key}|${entry.period}`,
        action: "check",
        summary: checkText[ctx.space.locale].check(ctx.actor.displayName, entry.text),
        data: { after: { key: entry.key, period: entry.period, note: input.note ?? null, happenedOn: input.happenedOn ?? null } },
        // Routine: the family sees it on the agenda, no push.
        notify: false,
      },
    };
  },
};

const uncheckAgendaItem: WriteTool<{ key: z.ZodString; date: typeof dateInput }> = {
  kind: "write",
  name: "uncheck_agenda_item",
  title: "Uncheck a growth to-do",
  description: "Undo a check-off. Your own check-offs need member; someone else's need admin.",
  minRole: "member",
  input: { key: z.string().min(1).max(64), date: dateInput },
  async plan(ctx, input) {
    const agenda = await requireAgenda(ctx, input.date, ctx.space.locale);
    const entry = findEntry(agenda, input.key);
    const row = await ctx.db
      .select()
      .from(feedingAgendaCheck)
      .where(
        and(
          eq(feedingAgendaCheck.spaceId, ctx.space.id),
          eq(feedingAgendaCheck.itemKey, entry.key),
          eq(feedingAgendaCheck.period, entry.period),
          isNull(feedingAgendaCheck.deletedAt),
        ),
      )
      .get();
    if (!row) throw new SpaceError("conflict", `${entry.key} is not checked off for ${entry.period}.`);
    if (row.checkedBy !== ctx.actor.userId && !hasRole(ctx.actor.role, "admin")) {
      throw new SpaceError("forbidden", "Only admins and the owner can uncheck what someone else checked off.");
    }
    return {
      statements: [
        ctx.env.DB.prepare("UPDATE feeding_agenda_check SET deleted_at = ? WHERE space_id = ? AND item_key = ? AND period = ?").bind(
          ctx.now.getTime(),
          ctx.space.id,
          entry.key,
          entry.period,
        ),
      ],
      result: { unchecked: { key: entry.key, period: entry.period, text: entry.text } },
      activity: {
        entityType: "feeding_agenda",
        entityId: `${entry.key}|${entry.period}`,
        action: "uncheck",
        summary: checkText[ctx.space.locale].uncheck(ctx.actor.displayName, entry.text),
        data: { before: { key: entry.key, period: entry.period, note: row.note, happenedOn: row.happenedOn } },
        notify: false,
      },
    };
  },
};

export const agendaTools = [getAgenda, checkAgendaItem, uncheckAgendaItem];
