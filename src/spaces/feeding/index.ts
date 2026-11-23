import { and, desc, eq, gte, isNull, lt, lte } from "drizzle-orm";
import * as z from "zod/v4";

import { activity, membership } from "../../db/schema";
import type { Env } from "../../env";
import {
  formatSpaceClock,
  formatSpaceTime,
  humanizeDuration,
  parseSpaceTime,
  startOfSpaceDay,
} from "../../lib/time";
import { SpaceError } from "../../platform/errors";
import { hasRole } from "../../platform/roles";
import { defineSpaceType, type ReadTool, type ToolContext, type WritePlan, type WriteTool } from "../../platform/space-type";
import { DIAPER_KINDS, FEED_METHODS, feedingEvent } from "./schema";

const ML_PER_OZ = 29.5735;

export const feedingSettings = z.object({
  babyName: z.string().trim().max(40).optional(),
  birthDate: z.iso.date().optional(),
  volumeUnit: z.enum(["ml", "oz"]).default("ml"),
  locale: z.enum(["zh-CN", "en"]).default("zh-CN"),
});
type FeedingSettings = z.infer<typeof feedingSettings>;

type Event = typeof feedingEvent.$inferSelect;
type Method = (typeof FEED_METHODS)[number];
type Diaper = (typeof DIAPER_KINDS)[number];

const text = {
  "zh-CN": {
    method: { breast_left: "亲喂（左）", breast_right: "亲喂（右）", bottle_breastmilk: "瓶喂母乳", bottle_formula: "配方奶", solid: "辅食" } as Record<Method, string>,
    diaper: { wet: "尿", dirty: "便", both: "尿+便" } as Record<Diaper, string>,
    feed: (who: string, what: string, at: string) => `${who} 记录喂奶：${what}（${at}）`,
    diaperLog: (who: string, what: string, at: string) => `${who} 记录换尿布：${what}（${at}）`,
    sleepStart: (who: string, at: string) => `${who} 记录开始睡觉（${at}）`,
    sleepEnd: (who: string, at: string, length: string) => `${who} 记录醒来（${at}，睡了 ${length}）`,
    updated: (who: string, at: string) => `${who} 修改了 ${at} 的记录`,
    deleted: (who: string, at: string) => `${who} 删除了 ${at} 的记录`,
    undone: (who: string, what: string) => `${who} 撤销了：${what}`,
    minutes: (n: number) => `${n} 分钟`,
  },
  en: {
    method: { breast_left: "breast (left)", breast_right: "breast (right)", bottle_breastmilk: "bottle, breast milk", bottle_formula: "formula bottle", solid: "solids" } as Record<Method, string>,
    diaper: { wet: "wet", dirty: "dirty", both: "wet + dirty" } as Record<Diaper, string>,
    feed: (who: string, what: string, at: string) => `${who} logged a feed: ${what} at ${at}`,
    diaperLog: (who: string, what: string, at: string) => `${who} logged a diaper: ${what} at ${at}`,
    sleepStart: (who: string, at: string) => `${who} logged sleep starting at ${at}`,
    sleepEnd: (who: string, at: string, length: string) => `${who} logged waking at ${at} after ${length}`,
    updated: (who: string, at: string) => `${who} edited the ${at} entry`,
    deleted: (who: string, at: string) => `${who} deleted the ${at} entry`,
    undone: (who: string, what: string) => `${who} undid: ${what}`,
    minutes: (n: number) => `${n} min`,
  },
};

function settingsOf(ctx: ToolContext): FeedingSettings {
  return feedingSettings.parse(ctx.space.settings);
}

function t(ctx: ToolContext) {
  return text[settingsOf(ctx).locale];
}

function formatAmount(ml: number, unit: "ml" | "oz"): string {
  return unit === "oz" ? `${Math.round((ml / ML_PER_OZ) * 10) / 10} oz` : `${Math.round(ml)} ml`;
}

function describeEvent(ctx: ToolContext, event: Event): string {
  const tx = t(ctx);
  const at = formatSpaceClock(event.occurredAt, ctx.space.timezone);
  if (event.kind === "feed") {
    const parts = [event.method ? tx.method[event.method] : ""];
    if (event.amountMl) parts.push(formatAmount(event.amountMl, settingsOf(ctx).volumeUnit));
    if (event.endedAt) parts.push(tx.minutes(Math.round((event.endedAt.getTime() - event.occurredAt.getTime()) / 60000)));
    return tx.feed(ctx.actor.displayName, parts.filter(Boolean).join(" "), at);
  }
  if (event.kind === "diaper") return tx.diaperLog(ctx.actor.displayName, event.diaper ? tx.diaper[event.diaper] : "", at);
  if (event.endedAt) {
    return tx.sleepEnd(
      ctx.actor.displayName,
      formatSpaceClock(event.endedAt, ctx.space.timezone),
      humanizeDuration(event.endedAt.getTime() - event.occurredAt.getTime()),
    );
  }
  return tx.sleepStart(ctx.actor.displayName, at);
}

function parseTime(ctx: ToolContext, value: string | undefined, field: string): Date {
  if (value === undefined) return ctx.now;
  const parsed = parseSpaceTime(value, ctx.space.timezone);
  if (!parsed) {
    throw new SpaceError("invalid_input", `${field} must be ISO 8601 ("2026-11-23T03:00" in the space time zone, or with an offset).`);
  }
  if (parsed.getTime() > ctx.now.getTime() + 5 * 60_000) throw new SpaceError("invalid_input", `${field} is in the future.`);
  return parsed;
}

function toMl(ctx: ToolContext, amount: number | undefined, unit: "ml" | "oz" | undefined): number | null {
  if (amount === undefined) return null;
  return (unit ?? settingsOf(ctx).volumeUnit) === "oz" ? amount * ML_PER_OZ : amount;
}

/** Event as returned to agents: local times plus who recorded it. */
function present(ctx: ToolContext, event: Event, recordedBy?: string | null) {
  const tz = ctx.space.timezone;
  const unit = settingsOf(ctx).volumeUnit;
  return {
    id: event.id,
    kind: event.kind,
    occurredAt: formatSpaceTime(event.occurredAt, tz),
    endedAt: event.endedAt ? formatSpaceTime(event.endedAt, tz) : null,
    method: event.method,
    amount: event.amountMl === null ? null : formatAmount(event.amountMl, unit),
    diaper: event.diaper,
    note: event.note,
    recordedBy: recordedBy ?? (event.createdBy === ctx.actor.userId ? ctx.actor.displayName : null),
    recordedVia: event.createdVia,
    deleted: event.deletedAt !== null,
  };
}

const EVENT_COLUMNS = "id, space_id, kind, occurred_at, ended_at, method, amount_ml, diaper, note, created_by, created_via, recorded_at, updated_at, deleted_at";

function insertEvent(env: Env, e: Event): D1PreparedStatement {
  return env.DB.prepare(`INSERT INTO feeding_event (${EVENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
    e.id, e.spaceId, e.kind, e.occurredAt.getTime(), e.endedAt?.getTime() ?? null, e.method, e.amountMl, e.diaper, e.note,
    e.createdBy, e.createdVia, e.recordedAt.getTime(), e.updatedAt?.getTime() ?? null, e.deletedAt?.getTime() ?? null,
  );
}

/** Overwrites the mutable columns of an event, scoped to its space. */
function writeEvent(env: Env, e: Event): D1PreparedStatement {
  return env.DB.prepare(
    "UPDATE feeding_event SET occurred_at = ?, ended_at = ?, method = ?, amount_ml = ?, diaper = ?, note = ?, updated_at = ?, deleted_at = ? WHERE id = ? AND space_id = ?",
  ).bind(
    e.occurredAt.getTime(), e.endedAt?.getTime() ?? null, e.method, e.amountMl, e.diaper, e.note,
    e.updatedAt?.getTime() ?? null, e.deletedAt?.getTime() ?? null, e.id, e.spaceId,
  );
}

/** JSON-safe snapshot for activity.data, restorable by undo. */
function snapshot(e: Event) {
  return { ...e, occurredAt: e.occurredAt.getTime(), endedAt: e.endedAt?.getTime() ?? null, recordedAt: e.recordedAt.getTime(), updatedAt: e.updatedAt?.getTime() ?? null, deletedAt: e.deletedAt?.getTime() ?? null };
}

function fromSnapshot(s: ReturnType<typeof snapshot>): Event {
  return { ...s, occurredAt: new Date(s.occurredAt), endedAt: s.endedAt === null ? null : new Date(s.endedAt), recordedAt: new Date(s.recordedAt), updatedAt: s.updatedAt === null ? null : new Date(s.updatedAt), deletedAt: s.deletedAt === null ? null : new Date(s.deletedAt) };
}

async function loadEvent(ctx: ToolContext, id: string): Promise<Event> {
  const row = await ctx.db
    .select()
    .from(feedingEvent)
    .where(and(eq(feedingEvent.id, id), eq(feedingEvent.spaceId, ctx.space.id)))
    .get();
  if (!row) throw new SpaceError("not_found", "Event not found in this space.");
  return row;
}

function assertCanEdit(ctx: ToolContext, event: Event) {
  if (event.createdBy !== ctx.actor.userId && !hasRole(ctx.actor.role, "admin")) {
    throw new SpaceError("forbidden", "Only admins and the owner can change entries someone else recorded.");
  }
}

function newEvent(ctx: ToolContext, fields: Pick<Event, "kind" | "occurredAt"> & Partial<Event>): Event {
  return {
    id: crypto.randomUUID(),
    spaceId: ctx.space.id,
    endedAt: null,
    method: null,
    amountMl: null,
    diaper: null,
    note: null,
    createdBy: ctx.actor.userId,
    createdVia: ctx.actor.via,
    recordedAt: ctx.now,
    updatedAt: null,
    deletedAt: null,
    ...fields,
  };
}

function createPlan(ctx: ToolContext, event: Event): WritePlan {
  return {
    statements: [insertEvent(ctx.env, event)],
    result: { event: present(ctx, event) },
    activity: {
      entityType: "feeding_event",
      entityId: event.id,
      action: "create",
      summary: describeEvent(ctx, event),
      data: { after: snapshot(event) },
      notify: true,
    },
  };
}

const time = (what: string) =>
  z.string().optional().describe(`${what}. ISO 8601: local "2026-11-23T03:00" in the space time zone, or with an offset. Defaults to now.`);
const note = z.string().trim().max(500).optional();
const unit = z.enum(["ml", "oz"]).optional().describe("Unit of amount. Defaults to the space's volume unit.");

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

const logFeed: WriteTool<{
  method: z.ZodEnum<{ [K in Method]: K }>;
  amount: z.ZodOptional<z.ZodNumber>;
  unit: typeof unit;
  durationMin: z.ZodOptional<z.ZodNumber>;
  occurredAt: ReturnType<typeof time>;
  note: typeof note;
}> = {
  kind: "write",
  name: "log_feed",
  title: "Log a feed",
  description: "Record one feed (breast, bottle or solids). Returns the stored entry; read it back to the user so they can correct mistakes.",
  minRole: "member",
  input: {
    method: z.enum(FEED_METHODS).describe("breast_left / breast_right (nursing), bottle_breastmilk, bottle_formula, solid"),
    amount: z.number().positive().max(1000).optional().describe("Volume for bottles; omit for nursing"),
    unit,
    durationMin: z.number().int().positive().max(240).optional().describe("Nursing duration in minutes"),
    occurredAt: time("When the feed started"),
    note,
  },
  async plan(ctx, input) {
    const occurredAt = parseTime(ctx, input.occurredAt, "occurredAt");
    const event = newEvent(ctx, {
      kind: "feed",
      occurredAt,
      method: input.method,
      amountMl: toMl(ctx, input.amount, input.unit),
      endedAt: input.durationMin ? new Date(occurredAt.getTime() + input.durationMin * 60_000) : null,
      note: input.note ?? null,
    });
    return createPlan(ctx, event);
  },
};

const logDiaper: WriteTool<{ diaper: z.ZodEnum<{ [K in Diaper]: K }>; occurredAt: ReturnType<typeof time>; note: typeof note }> = {
  kind: "write",
  name: "log_diaper",
  title: "Log a diaper change",
  description: "Record one diaper change: wet, dirty or both.",
  minRole: "member",
  input: {
    diaper: z.enum(DIAPER_KINDS),
    occurredAt: time("When the diaper was changed"),
    note,
  },
  async plan(ctx, input) {
    return createPlan(ctx, newEvent(ctx, { kind: "diaper", occurredAt: parseTime(ctx, input.occurredAt, "occurredAt"), diaper: input.diaper, note: input.note ?? null }));
  },
};

async function openSleep(ctx: ToolContext): Promise<Event | undefined> {
  return ctx.db
    .select()
    .from(feedingEvent)
    .where(and(eq(feedingEvent.spaceId, ctx.space.id), eq(feedingEvent.kind, "sleep"), isNull(feedingEvent.endedAt), isNull(feedingEvent.deletedAt)))
    .orderBy(desc(feedingEvent.occurredAt))
    .get();
}

const logSleep: WriteTool<{ action: z.ZodEnum<{ start: "start"; end: "end" }>; at: ReturnType<typeof time>; note: typeof note }> = {
  kind: "write",
  name: "log_sleep",
  title: "Start or end a sleep",
  description: "action=start opens a sleep; action=end closes the open one. Fails if starting while a sleep is open, or ending when none is.",
  minRole: "member",
  input: {
    action: z.enum(["start", "end"]),
    at: time("When the baby fell asleep or woke up"),
    note,
  },
  async plan(ctx, input) {
    const at = parseTime(ctx, input.at, "at");
    const open = await openSleep(ctx);
    if (input.action === "start") {
      if (open) {
        throw new SpaceError("conflict", `A sleep has been open since ${formatSpaceTime(open.occurredAt, ctx.space.timezone)}; end it first.`, { openEventId: open.id });
      }
      return createPlan(ctx, newEvent(ctx, { kind: "sleep", occurredAt: at, note: input.note ?? null }));
    }
    if (!open) throw new SpaceError("conflict", "No sleep is open. Log the whole sleep with action=start and then end, or use update_event.");
    if (at.getTime() <= open.occurredAt.getTime()) throw new SpaceError("invalid_input", "Wake time must be after the sleep started.");
    const after: Event = { ...open, endedAt: at, updatedAt: ctx.now, note: input.note ?? open.note };
    return {
      statements: [writeEvent(ctx.env, after)],
      result: { event: present(ctx, after) },
      activity: {
        entityType: "feeding_event",
        entityId: open.id,
        action: "update",
        summary: describeEvent(ctx, after),
        data: { before: snapshot(open), after: snapshot(after) },
        notify: true,
      },
    };
  },
};

const updateEvent: WriteTool<{
  eventId: z.ZodString;
  occurredAt: z.ZodOptional<z.ZodString>;
  endedAt: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  method: z.ZodOptional<z.ZodEnum<{ [K in Method]: K }>>;
  amount: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  unit: typeof unit;
  diaper: z.ZodOptional<z.ZodEnum<{ [K in Diaper]: K }>>;
  note: z.ZodOptional<z.ZodNullable<z.ZodString>>;
}> = {
  kind: "write",
  name: "update_event",
  title: "Correct an entry",
  description: "Change fields of an existing entry. Your own entries need member; someone else's need admin. Pass null to clear endedAt, amount or note.",
  minRole: "member",
  input: {
    eventId: z.string(),
    occurredAt: z.string().optional(),
    endedAt: z.string().nullable().optional(),
    method: z.enum(FEED_METHODS).optional(),
    amount: z.number().positive().max(1000).nullable().optional(),
    unit,
    diaper: z.enum(DIAPER_KINDS).optional(),
    note: z.string().trim().max(500).nullable().optional(),
  },
  async plan(ctx, input) {
    const before = await loadEvent(ctx, input.eventId);
    if (before.deletedAt) throw new SpaceError("conflict", "That entry was deleted.");
    assertCanEdit(ctx, before);
    const after: Event = { ...before, updatedAt: ctx.now };
    if (input.occurredAt !== undefined) after.occurredAt = parseTime(ctx, input.occurredAt, "occurredAt");
    if (input.endedAt !== undefined) after.endedAt = input.endedAt === null ? null : parseTime(ctx, input.endedAt, "endedAt");
    if (input.method !== undefined) {
      if (before.kind !== "feed") throw new SpaceError("invalid_input", "method applies to feeds only.");
      after.method = input.method;
    }
    if (input.amount !== undefined) after.amountMl = input.amount === null ? null : toMl(ctx, input.amount, input.unit);
    if (input.diaper !== undefined) {
      if (before.kind !== "diaper") throw new SpaceError("invalid_input", "diaper applies to diaper changes only.");
      after.diaper = input.diaper;
    }
    if (input.note !== undefined) after.note = input.note;
    if (after.endedAt && after.endedAt.getTime() <= after.occurredAt.getTime()) {
      throw new SpaceError("invalid_input", "endedAt must be after occurredAt.");
    }
    return {
      statements: [writeEvent(ctx.env, after)],
      result: { event: present(ctx, after) },
      activity: {
        entityType: "feeding_event",
        entityId: before.id,
        action: "update",
        summary: t(ctx).updated(ctx.actor.displayName, formatSpaceClock(before.occurredAt, ctx.space.timezone)),
        data: { before: snapshot(before), after: snapshot(after) },
      },
    };
  },
};

const deleteEvent: WriteTool<{ eventId: z.ZodString }> = {
  kind: "write",
  name: "delete_event",
  title: "Delete an entry",
  description: "Soft-delete an entry (undo_last or the web app can restore it). Your own entries need member; someone else's need admin.",
  minRole: "member",
  destructive: true,
  input: { eventId: z.string() },
  async plan(ctx, input) {
    const before = await loadEvent(ctx, input.eventId);
    if (before.deletedAt) throw new SpaceError("conflict", "That entry is already deleted.");
    assertCanEdit(ctx, before);
    const after: Event = { ...before, deletedAt: ctx.now };
    return {
      statements: [writeEvent(ctx.env, after)],
      result: { deleted: present(ctx, after) },
      activity: {
        entityType: "feeding_event",
        entityId: before.id,
        action: "delete",
        summary: t(ctx).deleted(ctx.actor.displayName, formatSpaceClock(before.occurredAt, ctx.space.timezone)),
        data: { before: snapshot(before), after: snapshot(after) },
      },
    };
  },
};

const undoLast: WriteTool<Record<string, never>> = {
  kind: "write",
  name: "undo_last",
  title: "Undo my last change",
  description: "Revert the caller's own most recent change in this space (a log, edit or delete). Repeating it walks further back.",
  minRole: "member",
  destructive: true,
  input: {},
  async plan(ctx) {
    const recent = await ctx.db
      .select({ seq: activity.seq, action: activity.action, entityId: activity.entityId, summary: activity.summary, data: activity.data })
      .from(activity)
      .where(and(eq(activity.spaceId, ctx.space.id), eq(activity.actorUserId, ctx.actor.userId), eq(activity.entityType, "feeding_event")))
      .orderBy(desc(activity.seq))
      .limit(50);
    const undone = new Set<number>();
    for (const row of recent) {
      const data = JSON.parse(row.data) as { undoesSeq?: number };
      if (row.action === "undo" && data.undoesSeq !== undefined) undone.add(data.undoesSeq);
    }
    const target = recent.find((row) => row.action !== "undo" && !undone.has(row.seq));
    if (!target) throw new SpaceError("nothing_to_undo", "You have no recent changes to undo in this space.");

    const current = await loadEvent(ctx, target.entityId);
    const data = JSON.parse(target.data) as { before?: ReturnType<typeof snapshot> };
    let restored: Event;
    if (target.action === "create") restored = { ...current, deletedAt: ctx.now };
    else if (data.before) restored = { ...fromSnapshot(data.before), updatedAt: ctx.now };
    else throw new SpaceError("nothing_to_undo", "That change cannot be undone.");
    // Reverting an edit of someone else's entry still needs the right to edit it now.
    if (target.action !== "create") assertCanEdit(ctx, current);
    return {
      statements: [writeEvent(ctx.env, restored)],
      result: { undid: target.summary, event: present(ctx, restored) },
      activity: {
        entityType: "feeding_event",
        entityId: current.id,
        action: "undo",
        summary: t(ctx).undone(ctx.actor.displayName, target.summary),
        data: { before: snapshot(current), after: snapshot(restored), undoesSeq: target.seq },
      },
    };
  },
};

const listEvents: ReadTool<{
  kind: z.ZodOptional<z.ZodEnum<{ feed: "feed"; diaper: "diaper"; sleep: "sleep" }>>;
  from: z.ZodOptional<z.ZodString>;
  to: z.ZodOptional<z.ZodString>;
  limit: z.ZodDefault<z.ZodNumber>;
  includeDeleted: z.ZodDefault<z.ZodBoolean>;
}> = {
  kind: "read",
  name: "list_events",
  title: "List entries",
  description: "List entries newest first, optionally filtered by kind and time range (local times in the space time zone).",
  minRole: "viewer",
  input: {
    kind: z.enum(["feed", "diaper", "sleep"]).optional(),
    from: z.string().optional().describe("Earliest occurredAt, inclusive"),
    to: z.string().optional().describe("Latest occurredAt, exclusive"),
    limit: z.number().int().min(1).max(100).default(20),
    includeDeleted: z.boolean().default(false),
  },
  async run(ctx, input) {
    const conditions = [eq(feedingEvent.spaceId, ctx.space.id)];
    if (input.kind) conditions.push(eq(feedingEvent.kind, input.kind));
    if (input.from) conditions.push(gte(feedingEvent.occurredAt, parseTime(ctx, input.from, "from")));
    if (input.to) {
      const to = parseSpaceTime(input.to, ctx.space.timezone);
      if (!to) throw new SpaceError("invalid_input", "to must be ISO 8601.");
      conditions.push(lt(feedingEvent.occurredAt, to));
    }
    if (!input.includeDeleted) conditions.push(isNull(feedingEvent.deletedAt));
    const rows = await ctx.db
      .select({ event: feedingEvent, recordedBy: membership.displayName })
      .from(feedingEvent)
      .leftJoin(membership, and(eq(membership.spaceId, feedingEvent.spaceId), eq(membership.userId, feedingEvent.createdBy)))
      .where(and(...conditions))
      .orderBy(desc(feedingEvent.occurredAt))
      .limit(input.limit + 1);
    return {
      events: rows.slice(0, input.limit).map((r) => present(ctx, r.event, r.recordedBy ?? "former member")),
      hasMore: rows.length > input.limit,
    };
  },
};

const summarize: ReadTool<{ date: z.ZodOptional<z.ZodISODate>; lastHours: z.ZodOptional<z.ZodNumber> }> = {
  kind: "read",
  name: "summarize",
  title: "Summarize feeds, diapers and sleep",
  description: "Totals for a local calendar day (date, default today) or the last N hours, plus time since the last feed and diaper. Computed on the server; prefer this over listing entries to answer 'how is it going'.",
  minRole: "viewer",
  input: {
    date: z.iso.date().optional().describe("Local calendar day, YYYY-MM-DD"),
    lastHours: z.number().int().min(1).max(72).optional(),
  },
  async run(ctx, input) {
    if (input.date && input.lastHours) throw new SpaceError("invalid_input", "Pass date or lastHours, not both.");
    const tz = ctx.space.timezone;
    let from: Date;
    let to: Date;
    if (input.lastHours) {
      to = ctx.now;
      from = new Date(ctx.now.getTime() - input.lastHours * 3_600_000);
    } else {
      from = input.date ? parseSpaceTime(`${input.date}T00:00`, tz)! : startOfSpaceDay(ctx.now, tz);
      to = new Date(startOfSpaceDay(new Date(from.getTime() + 36 * 3_600_000), tz));
    }
    const rows = await ctx.db
      .select()
      .from(feedingEvent)
      .where(and(eq(feedingEvent.spaceId, ctx.space.id), isNull(feedingEvent.deletedAt), gte(feedingEvent.occurredAt, from), lt(feedingEvent.occurredAt, to)));
    const feeds = rows.filter((r) => r.kind === "feed");
    const byMethod: Partial<Record<Method, number>> = {};
    for (const f of feeds) if (f.method) byMethod[f.method] = (byMethod[f.method] ?? 0) + 1;
    const totalMl = feeds.reduce((sum, f) => sum + (f.amountMl ?? 0), 0);
    const diapers = rows.filter((r) => r.kind === "diaper");
    const sleepMs = rows
      .filter((r) => r.kind === "sleep")
      .reduce((sum, s) => sum + (Math.min((s.endedAt ?? ctx.now).getTime(), to.getTime()) - s.occurredAt.getTime()), 0);

    const latest = async (kind: "feed" | "diaper") =>
      ctx.db
        .select()
        .from(feedingEvent)
        .where(and(eq(feedingEvent.spaceId, ctx.space.id), eq(feedingEvent.kind, kind), isNull(feedingEvent.deletedAt), lte(feedingEvent.occurredAt, ctx.now)))
        .orderBy(desc(feedingEvent.occurredAt))
        .get();
    const [lastFeed, lastDiaper, open] = await Promise.all([latest("feed"), latest("diaper"), openSleep(ctx)]);
    const since = (e: Event | undefined) =>
      e ? { at: formatSpaceTime(e.occurredAt, tz), ago: humanizeDuration(ctx.now.getTime() - e.occurredAt.getTime()) } : null;

    return {
      window: { from: formatSpaceTime(from, tz), to: formatSpaceTime(to, tz), timezone: tz },
      feeds: { count: feeds.length, total: formatAmount(totalMl, settingsOf(ctx).volumeUnit), byMethod },
      diapers: {
        count: diapers.length,
        wet: diapers.filter((d) => d.diaper === "wet" || d.diaper === "both").length,
        dirty: diapers.filter((d) => d.diaper === "dirty" || d.diaper === "both").length,
      },
      sleep: { total: humanizeDuration(Math.max(0, sleepMs)), sleepingNow: open ? { since: formatSpaceTime(open.occurredAt, tz) } : null },
      lastFeed: since(lastFeed),
      lastDiaper: since(lastDiaper),
    };
  },
};

export const feedingSpace = defineSpaceType({
  id: "feeding",
  displayName: "Baby feeding log",
  description: "A shared log of feeds, diaper changes and sleep for one baby.",
  agentGuide: [
    "One space tracks one baby. Every family member logs through their own agent; everyone reads the same log.",
    "Times: pass local wall time like 2026-11-23T03:00 (space time zone) or ISO with offset; omit for now. Resolve 'just now', 'at 3' using get_space's localNow.",
    "Map speech to tools: nursing → log_feed method breast_left/breast_right (+durationMin); bottle → bottle_breastmilk or bottle_formula (+amount); 'pee/poop' → log_diaper wet/dirty/both; 'fell asleep'/'woke up' → log_sleep start/end.",
    "After every write, repeat the stored entry back to the user. If they say it is wrong, call update_event, or undo_last for their latest change.",
    "To answer 'how is it going' or 'when did she last eat', call summarize instead of listing everything.",
    "Pass a fresh clientRequestId (UUID) on each write so retries never double-log.",
  ].join("\n"),
  settingsSchema: feedingSettings,
  tools: [logFeed, logDiaper, logSleep, updateEvent, deleteEvent, undoLast, listEvents, summarize],
  deleteSpaceData: (env, spaceId) => [env.DB.prepare("DELETE FROM feeding_event WHERE space_id = ?").bind(spaceId)],
});
