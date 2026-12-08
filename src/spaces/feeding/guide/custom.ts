import { and, eq, isNull, lte } from "drizzle-orm";
import * as z from "zod/v4";

import { membership } from "../../../db/schema";
import type { Locale } from "../../../i18n";
import { SpaceError } from "../../../platform/errors";
import { hasRole } from "../../../platform/roles";
import type { ReadContext, ToolContext, WriteTool } from "../../../platform/space-type";
import { CUSTOM_REPEATS, feedingCustomItem } from "../schema";
import { addDays, daysBetween } from "./age";
import { periodOf, type AgendaCadence } from "./agenda";

/**
 * To-dos the family adds themselves. They sit in the same agenda as the
 * guide's items and are checked off with the same tools (key custom:<id>),
 * but they are not filtered by the source setting and show even when the
 * guide is off or no birth date is set.
 */
export type CustomItem = typeof feedingCustomItem.$inferSelect;
export type CustomRepeat = (typeof CUSTOM_REPEATS)[number];

/** One-off items appear this many days before their date. */
export const CUSTOM_LEAD_DAYS = 3;

export const customKey = (id: string) => `custom:${id}`;
export const cadenceOf = (repeat: CustomRepeat): AgendaCadence => (repeat === "daily" ? "daily" : repeat === "weekly" ? "weekly" : "once");

export type CustomCandidate = { item: CustomItem; addedBy: string; key: string; cadence: AgendaCadence; period: string };

/**
 * Items that may appear on `date`: one-off items from 3 days before their
 * date onward (the caller drops checked ones once their date has passed),
 * repeating items from their first day until `until`.
 */
export async function customCandidates(ctx: ReadContext, date: string): Promise<CustomCandidate[]> {
  const rows = await ctx.db
    .select({ item: feedingCustomItem, addedBy: membership.displayName })
    .from(feedingCustomItem)
    .leftJoin(membership, and(eq(membership.spaceId, feedingCustomItem.spaceId), eq(membership.userId, feedingCustomItem.createdBy)))
    .where(and(eq(feedingCustomItem.spaceId, ctx.space.id), isNull(feedingCustomItem.deletedAt), lte(feedingCustomItem.date, addDays(date, CUSTOM_LEAD_DAYS))))
    .orderBy(feedingCustomItem.date, feedingCustomItem.time);
  return rows
    .filter(({ item }) => item.repeat === "none" || (item.date <= date && (!item.until || date <= item.until)))
    .map(({ item, addedBy }) => {
      const cadence = cadenceOf(item.repeat);
      return { item, addedBy: addedBy ?? "former member", key: customKey(item.id), cadence, period: periodOf(cadence, date) };
    });
}

/** Whether a one-off item is past its date (shown as overdue until someone checks it off). */
export const isOverdue = (item: CustomItem, date: string) => item.repeat === "none" && daysBetween(item.date, date) > 0;

const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "12月2日 10:30" / "Dec 2 10:30". */
export function formatWhen(date: string, time: string | null, locale: Locale): string {
  const [, m, d] = date.split("-").map(Number) as [number, number, number];
  const day = locale === "zh-CN" ? `${m}月${d}日` : `${MONTHS_EN.at(m - 1)} ${d}`;
  return time ? `${day} ${time}` : day;
}

export function presentCustom(item: CustomItem, addedBy: string) {
  return { id: item.id, text: item.text, date: item.date, time: item.time, repeat: item.repeat, until: item.until, addedBy, addedById: item.createdBy };
}

const text = {
  "zh-CN": {
    added: (who: string, when: string, what: string) => `${who} 添加了待办：${when} ${what}`,
    updated: (who: string, what: string) => `${who} 修改了待办：${what}`,
    deleted: (who: string, what: string) => `${who} 删除了待办：${what}`,
  },
  en: {
    added: (who: string, when: string, what: string) => `${who} added a to-do: ${what}, ${when}`,
    updated: (who: string, what: string) => `${who} edited a to-do: ${what}`,
    deleted: (who: string, what: string) => `${who} deleted a to-do: ${what}`,
  },
};

const itemText = z.string().trim().min(1).max(100);
const itemDate = z.iso.date();
const itemTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM");
const repeat = z.enum(CUSTOM_REPEATS);

function checkUntil(date: string, until: string | null | undefined, rep: CustomRepeat) {
  if (until && rep === "none") throw new SpaceError("invalid_input", "until applies to repeating to-dos only.");
  if (until && until < date) throw new SpaceError("invalid_input", "until must be on or after date.");
}

const ENTITY = "feeding_custom_item";

const sql = {
  insert: (ctx: ToolContext, i: CustomItem) =>
    ctx.env.DB.prepare(
      "INSERT INTO feeding_custom_item (id, space_id, text, date, time, repeat, until, created_by, created_via, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)",
    ).bind(i.id, i.spaceId, i.text, i.date, i.time, i.repeat, i.until, i.createdBy, i.createdVia, i.createdAt.getTime()),
  write: (ctx: ToolContext, i: CustomItem) =>
    ctx.env.DB.prepare("UPDATE feeding_custom_item SET text = ?, date = ?, time = ?, repeat = ?, until = ?, updated_at = ?, deleted_at = ? WHERE id = ? AND space_id = ?").bind(
      i.text,
      i.date,
      i.time,
      i.repeat,
      i.until,
      i.updatedAt?.getTime() ?? null,
      i.deletedAt?.getTime() ?? null,
      i.id,
      i.spaceId,
    ),
};

async function loadOwn(ctx: ToolContext, id: string): Promise<CustomItem> {
  const item = await ctx.db
    .select()
    .from(feedingCustomItem)
    .where(and(eq(feedingCustomItem.id, id), eq(feedingCustomItem.spaceId, ctx.space.id), isNull(feedingCustomItem.deletedAt)))
    .get();
  if (!item) throw new SpaceError("not_found", "To-do not found in this space.");
  if (item.createdBy !== ctx.actor.userId && !hasRole(ctx.actor.role, "admin")) {
    throw new SpaceError("forbidden", "Only admins and the owner can change a to-do someone else added.");
  }
  return item;
}

const addAgendaItem: WriteTool<{
  text: typeof itemText;
  date: typeof itemDate;
  time: z.ZodOptional<typeof itemTime>;
  repeat: z.ZodDefault<typeof repeat>;
  until: z.ZodOptional<typeof itemDate>;
}> = {
  kind: "write",
  name: "add_agenda_item",
  title: "Add a to-do",
  description:
    "Add the family's own to-do, e.g. 'pediatrician visit next Wednesday at 10:30' → text 'Pediatrician visit', date (resolve with get_space's localNow), time '10:30'. It shows on the agenda from 3 days before, stays until checked off, and is reminded the evening before and on the day. repeat daily / weekly for routines. Read back the date and time you stored.",
  minRole: "member",
  input: {
    text: itemText.describe("What to do, in the user's words"),
    date: itemDate.describe("Local date, YYYY-MM-DD (first day for repeating to-dos)"),
    time: itemTime.optional().describe("Local time, HH:MM"),
    repeat: repeat.default("none"),
    until: itemDate.optional().describe("Last day, for repeating to-dos"),
  },
  async plan(ctx, input) {
    checkUntil(input.date, input.until, input.repeat);
    const item: CustomItem = {
      id: crypto.randomUUID(),
      spaceId: ctx.space.id,
      text: input.text,
      date: input.date,
      time: input.time ?? null,
      repeat: input.repeat,
      until: input.until ?? null,
      createdBy: ctx.actor.userId,
      createdVia: ctx.actor.via,
      createdAt: ctx.now,
      updatedAt: null,
      deletedAt: null,
    };
    return {
      statements: [sql.insert(ctx, item)],
      result: { item: { ...presentCustom(item, ctx.actor.displayName), key: customKey(item.id) } },
      activity: {
        entityType: ENTITY,
        entityId: item.id,
        action: "create",
        summary: text[ctx.space.locale].added(ctx.actor.displayName, formatWhen(item.date, item.time, ctx.space.locale), item.text),
        data: { after: item },
        notify: true,
      },
    };
  },
};

const updateAgendaItem: WriteTool<{
  id: z.ZodString;
  text: z.ZodOptional<typeof itemText>;
  date: z.ZodOptional<typeof itemDate>;
  time: z.ZodOptional<z.ZodNullable<typeof itemTime>>;
  repeat: z.ZodOptional<typeof repeat>;
  until: z.ZodOptional<z.ZodNullable<typeof itemDate>>;
}> = {
  kind: "write",
  name: "update_agenda_item",
  title: "Change a to-do",
  description: "Change a to-do the family added (text, date, time, repeat, until). Your own need member; someone else's need admin. Pass null to clear time or until.",
  minRole: "member",
  input: {
    id: z.string(),
    text: itemText.optional(),
    date: itemDate.optional(),
    time: itemTime.nullable().optional(),
    repeat: repeat.optional(),
    until: itemDate.nullable().optional(),
  },
  async plan(ctx, input) {
    const before = await loadOwn(ctx, input.id);
    const after: CustomItem = { ...before, updatedAt: ctx.now };
    if (input.text !== undefined) after.text = input.text;
    if (input.date !== undefined) after.date = input.date;
    if (input.time !== undefined) after.time = input.time;
    if (input.repeat !== undefined) after.repeat = input.repeat;
    if (input.until !== undefined) after.until = input.until;
    if (after.repeat === "none") after.until = null;
    checkUntil(after.date, after.until, after.repeat);
    return {
      statements: [sql.write(ctx, after)],
      result: { item: presentCustom(after, ctx.actor.displayName) },
      activity: {
        entityType: ENTITY,
        entityId: after.id,
        action: "update",
        summary: text[ctx.space.locale].updated(ctx.actor.displayName, after.text),
        data: { before, after },
      },
    };
  },
};

const deleteAgendaItem: WriteTool<{ id: z.ZodString }> = {
  kind: "write",
  name: "delete_agenda_item",
  title: "Delete a to-do",
  description: "Delete a to-do the family added. Your own need member; someone else's need admin.",
  minRole: "member",
  destructive: true,
  input: { id: z.string() },
  async plan(ctx, input) {
    const before = await loadOwn(ctx, input.id);
    const after: CustomItem = { ...before, deletedAt: ctx.now, updatedAt: ctx.now };
    return {
      statements: [sql.write(ctx, after)],
      result: { deleted: { id: before.id, text: before.text } },
      activity: {
        entityType: ENTITY,
        entityId: before.id,
        action: "delete",
        summary: text[ctx.space.locale].deleted(ctx.actor.displayName, before.text),
        data: { before },
      },
    };
  },
};

export const customTools = [addAgendaItem, updateAgendaItem, deleteAgendaItem];
