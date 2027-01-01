import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, lte } from "drizzle-orm";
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
import { defineSpaceType, type NoWrite, type ReadTool, type ToolContext, type WritePlan, type WriteTool } from "../../platform/space-type";
import { agendaTools } from "./guide/agenda-tools";
import { customTools } from "./guide/custom";
import { FEEDING_REMINDER_KINDS, feedingReminders } from "./guide/reminders";
import { guideTools } from "./guide/tools";
import { deletePhotoRows, PHOTO_BATCH_ENTITY, PHOTO_ENTITY, photoReadTools, photoWriteTools, recentPhotos, undoPhotoChange } from "./photos";
import { feedingUiMessages } from "./ui-messages";
import { BILIRUBIN_METHODS, DIAPER_AMOUNTS, DIAPER_KINDS, FEED_METHODS, FEEDING_KINDS, feedingEvent } from "./schema";

const ML_PER_OZ = 29.5735;
const G_PER_OZ = 28.349523125;
const G_PER_LB = 453.59237;
const CM_PER_IN = 2.54;

const UMOL_PER_MGDL = 17.1;

import {
  BILIRUBIN_UNITS,
  LENGTH_UNITS,
  WEIGHT_UNITS,
  feedingSettings,
  type BilirubinUnit,
  type FeedingSettings,
  type LengthUnit,
  type WeightUnit,
} from "./settings";

export { BILIRUBIN_UNITS, LENGTH_UNITS, WEIGHT_UNITS, feedingSettings } from "./settings";

type Event = typeof feedingEvent.$inferSelect;
type Method = (typeof FEED_METHODS)[number];
type Diaper = (typeof DIAPER_KINDS)[number];
type DiaperAmount = (typeof DIAPER_AMOUNTS)[number];
type BilirubinMethod = (typeof BILIRUBIN_METHODS)[number];

// Sanity bounds in metric; they catch unit mix-ups such as 3.4 with unit "g".
const WEIGHT_RANGE_G = [200, 30_000] as const;
const LENGTH_RANGE_CM = [20, 130] as const;
const HEAD_RANGE_CM = [20, 60] as const;
const BILIRUBIN_RANGE_MGDL = [0.1, 35] as const;

/** Activity lines, written in the space's language (they are shared and pushed to everyone). */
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
    weightLog: (who: string, what: string, at: string) => `${who} 记录体重：${what}（${at}）`,
    heightLog: (who: string, what: string, at: string) => `${who} 记录身高：${what}（${at}）`,
    headLog: (who: string, what: string, at: string) => `${who} 记录头围：${what}（${at}）`,
    length: (v: string) => `身长 ${v}`,
    head: (v: string) => `头围 ${v}`,
    birthInfo: (who: string) => `${who} 更新了出生信息`,
    wet: "尿",
    dirty: "便",
    amount: { small: "少量", normal: "正常", large: "大量" } as Record<DiaperAmount, string>,
    withAmount: (what: string, amount: string) => `${what}（${amount}）`,
    jaundiceLog: (who: string, what: string, at: string) => `${who} 记录黄疸值：${what}（${at}）`,
    bathLog: (who: string, at: string) => `${who} 记录洗澡（${at}）`,
    bathLogFor: (who: string, at: string, length: string) => `${who} 记录洗澡（${at}，${length}）`,
    outdoorLog: (who: string, at: string, length: string) => `${who} 记录户外活动（${at}，${length}）`,
    displaySettings: (who: string) => `${who} 更新了显示设置`,
    bilirubinMethod: { transcutaneous: "经皮", serum: "血清" } as Record<BilirubinMethod, string>,
    imported: (who: string, n: number) => `${who} 导入了 ${n} 条历史记录`,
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
    weightLog: (who: string, what: string, at: string) => `${who} logged a weight: ${what} at ${at}`,
    heightLog: (who: string, what: string, at: string) => `${who} logged a height: ${what} at ${at}`,
    headLog: (who: string, what: string, at: string) => `${who} logged a head circumference: ${what} at ${at}`,
    length: (v: string) => `length ${v}`,
    head: (v: string) => `head ${v}`,
    birthInfo: (who: string) => `${who} updated the birth details`,
    wet: "wet",
    dirty: "dirty",
    amount: { small: "small", normal: "normal", large: "large" } as Record<DiaperAmount, string>,
    withAmount: (what: string, amount: string) => `${what} (${amount})`,
    jaundiceLog: (who: string, what: string, at: string) => `${who} logged bilirubin: ${what} at ${at}`,
    bathLog: (who: string, at: string) => `${who} logged a bath at ${at}`,
    bathLogFor: (who: string, at: string, length: string) => `${who} logged a ${length} bath at ${at}`,
    outdoorLog: (who: string, at: string, length: string) => `${who} logged ${length} outdoors at ${at}`,
    displaySettings: (who: string) => `${who} updated the display settings`,
    bilirubinMethod: { transcutaneous: "skin meter", serum: "blood test" } as Record<BilirubinMethod, string>,
    imported: (who: string, n: number) => `${who} imported ${n} past ${n === 1 ? "entry" : "entries"}`,
  },
};

function settingsOf(ctx: ToolContext): FeedingSettings {
  return feedingSettings.parse(ctx.space.settings);
}

function t(ctx: ToolContext) {
  return text[ctx.space.locale];
}

function formatAmount(ml: number, unit: "ml" | "oz"): string {
  return unit === "oz" ? `${Math.round((ml / ML_PER_OZ) * 10) / 10} oz` : `${Math.round(ml)} ml`;
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

export function formatWeight(grams: number, unit: WeightUnit): string {
  const sign = grams < 0 ? "-" : "";
  const g = Math.abs(grams);
  if (unit === "kg") return `${sign}${round(g / 1000, 3)} kg`;
  if (unit === "oz") return `${sign}${round(g / G_PER_OZ, 1)} oz`;
  if (unit === "lb") {
    let lb = Math.floor(g / G_PER_LB);
    let oz = round((g - lb * G_PER_LB) / G_PER_OZ, 1);
    if (oz >= 16) {
      lb += 1;
      oz = round(oz - 16, 1);
    }
    return lb ? `${sign}${lb} lb ${oz} oz` : `${sign}${oz} oz`;
  }
  return `${sign}${Math.round(g)} g`;
}

function formatLength(cm: number, unit: LengthUnit): string {
  return unit === "in" ? `${round(cm / CM_PER_IN, 1)} in` : `${round(cm, 1)} cm`;
}

export function toGrams(value: number, unit: WeightUnit): number {
  return unit === "kg" ? value * 1000 : unit === "lb" ? value * G_PER_LB : unit === "oz" ? value * G_PER_OZ : value;
}

function toCm(value: number, unit: LengthUnit): number {
  return unit === "in" ? value * CM_PER_IN : value;
}

function inRange(value: number, [min, max]: readonly [number, number], what: string, shown: string): number {
  if (value < min || value > max) {
    throw new SpaceError("invalid_input", `${what} ${shown} is outside the plausible range; check the unit.`);
  }
  return value;
}

function weightG(ctx: ToolContext, value: number, unit: WeightUnit | undefined): number {
  const u = unit ?? settingsOf(ctx).weightUnit;
  return inRange(toGrams(value, u), WEIGHT_RANGE_G, "Weight", `${value} ${u}`);
}

function lengthCm(ctx: ToolContext, value: number, unit: LengthUnit | undefined, range: readonly [number, number], what: string): number {
  const u = unit ?? settingsOf(ctx).lengthUnit;
  return inRange(toCm(value, u), range, what, `${value} ${u}`);
}

export function formatBilirubin(mgdl: number, unit: BilirubinUnit): string {
  return unit === "umol/L" ? `${Math.round(mgdl * UMOL_PER_MGDL)} μmol/L` : `${round(mgdl, 1)} mg/dL`;
}

function bilirubinMgdl(ctx: ToolContext, value: number, unit: BilirubinUnit | undefined): number {
  const u = unit ?? settingsOf(ctx).bilirubinUnit;
  return inRange(u === "umol/L" ? value / UMOL_PER_MGDL : value, BILIRUBIN_RANGE_MGDL, "Bilirubin", `${value} ${u}`);
}

/** Amounts only for the parts a diaper has: wetAmount needs wet/both, dirtyAmount needs dirty/both. */
function diaperAmounts(diaper: Diaper, wet: DiaperAmount | null | undefined, dirty: DiaperAmount | null | undefined) {
  if (wet && diaper === "dirty") throw new SpaceError("invalid_input", "wetAmount needs diaper wet or both.");
  if (dirty && diaper === "wet") throw new SpaceError("invalid_input", "dirtyAmount needs diaper dirty or both.");
  return { wetAmount: wet ?? null, dirtyAmount: dirty ?? null };
}

function describeDiaper(ctx: ToolContext, event: Event): string {
  const tx = t(ctx);
  if (!event.diaper) return "";
  if (!event.wetAmount && !event.dirtyAmount) return tx.diaper[event.diaper];
  const part = (word: string, amount: DiaperAmount | null) => (amount ? tx.withAmount(word, tx.amount[amount]) : word);
  const parts = [];
  if (event.diaper !== "dirty") parts.push(part(tx.wet, event.wetAmount));
  if (event.diaper !== "wet") parts.push(part(tx.dirty, event.dirtyAmount));
  return parts.join(" + ");
}

function describeBilirubin(ctx: ToolContext, event: Event): string {
  const value = event.bilirubinMgdl === null ? "" : formatBilirubin(event.bilirubinMgdl, settingsOf(ctx).bilirubinUnit);
  return event.bilirubinMethod ? `${value} ${t(ctx).bilirubinMethod[event.bilirubinMethod]}` : value;
}

function describeGrowth(ctx: ToolContext, event: Event): string {
  const tx = t(ctx);
  const { weightUnit, lengthUnit } = settingsOf(ctx);
  const parts = [event.weightG !== null ? formatWeight(event.weightG, weightUnit) : ""];
  if (event.lengthCm !== null) parts.push(event.kind === "height" ? formatLength(event.lengthCm, lengthUnit) : tx.length(formatLength(event.lengthCm, lengthUnit)));
  if (event.headCm !== null) parts.push(event.kind === "head" ? formatLength(event.headCm, lengthUnit) : tx.head(formatLength(event.headCm, lengthUnit)));
  return parts.filter(Boolean).join(", ");
}

function describeEvent(ctx: ToolContext, event: Event): string {
  const tx = t(ctx);
  const at = formatSpaceClock(event.occurredAt, ctx.space.timezone);
  if (event.kind === "weight") return tx.weightLog(ctx.actor.displayName, describeGrowth(ctx, event), at);
  if (event.kind === "height") return tx.heightLog(ctx.actor.displayName, describeGrowth(ctx, event), at);
  if (event.kind === "head") return tx.headLog(ctx.actor.displayName, describeGrowth(ctx, event), at);
  if (event.kind === "feed") {
    const parts = [event.method ? tx.method[event.method] : ""];
    if (event.amountMl) parts.push(formatAmount(event.amountMl, settingsOf(ctx).volumeUnit));
    if (event.endedAt) parts.push(tx.minutes(Math.round((event.endedAt.getTime() - event.occurredAt.getTime()) / 60000)));
    return tx.feed(ctx.actor.displayName, parts.filter(Boolean).join(" "), at);
  }
  if (event.kind === "diaper") return tx.diaperLog(ctx.actor.displayName, describeDiaper(ctx, event), at);
  if (event.kind === "jaundice") return tx.jaundiceLog(ctx.actor.displayName, describeBilirubin(ctx, event), at);
  if (event.kind === "bath") {
    if (!event.endedAt) return tx.bathLog(ctx.actor.displayName, at);
    return tx.bathLogFor(ctx.actor.displayName, at, tx.minutes(Math.round((event.endedAt.getTime() - event.occurredAt.getTime()) / 60000)));
  }
  if (event.kind === "outdoor") {
    const minutes = event.endedAt ? Math.round((event.endedAt.getTime() - event.occurredAt.getTime()) / 60000) : 0;
    return tx.outdoorLog(ctx.actor.displayName, at, tx.minutes(minutes));
  }
  if (event.endedAt) {
    return tx.sleepEnd(
      ctx.actor.displayName,
      formatSpaceClock(event.endedAt, ctx.space.timezone),
      humanizeDuration(event.endedAt.getTime() - event.occurredAt.getTime(), ctx.space.locale),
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
  const { volumeUnit: unit, weightUnit, lengthUnit, bilirubinUnit } = settingsOf(ctx);
  return {
    id: event.id,
    kind: event.kind,
    occurredAt: formatSpaceTime(event.occurredAt, tz),
    endedAt: event.endedAt ? formatSpaceTime(event.endedAt, tz) : null,
    durationMin: event.kind === "feed" && event.endedAt ? Math.round((event.endedAt.getTime() - event.occurredAt.getTime()) / 60_000) : null,
    method: event.method,
    amount: event.amountMl === null ? null : formatAmount(event.amountMl, unit),
    diaper: event.diaper,
    wetAmount: event.wetAmount,
    dirtyAmount: event.dirtyAmount,
    bilirubin: event.bilirubinMgdl === null ? null : formatBilirubin(event.bilirubinMgdl, bilirubinUnit),
    bilirubinMethod: event.bilirubinMethod,
    weight: event.weightG === null ? null : formatWeight(event.weightG, weightUnit),
    length: event.lengthCm === null ? null : formatLength(event.lengthCm, lengthUnit),
    headCircumference: event.headCm === null ? null : formatLength(event.headCm, lengthUnit),
    note: event.note,
    recordedBy: recordedBy ?? (event.createdBy === ctx.actor.userId ? ctx.actor.displayName : null),
    recordedVia: event.createdVia,
    deleted: event.deletedAt !== null,
  };
}

const EVENT_COLUMNS =
  "id, space_id, kind, occurred_at, ended_at, method, amount_ml, diaper, wet_amount, dirty_amount, weight_g, length_cm, head_cm, bilirubin_mgdl, bilirubin_method, note, created_by, created_via, recorded_at, updated_at, deleted_at";

function insertEvent(env: Env, e: Event): D1PreparedStatement {
  return env.DB.prepare(`INSERT INTO feeding_event (${EVENT_COLUMNS}) VALUES (${EVENT_COLUMNS.split(", ").map(() => "?").join(", ")})`).bind(
    e.id, e.spaceId, e.kind, e.occurredAt.getTime(), e.endedAt?.getTime() ?? null, e.method, e.amountMl, e.diaper,
    e.wetAmount, e.dirtyAmount, e.weightG, e.lengthCm, e.headCm, e.bilirubinMgdl, e.bilirubinMethod, e.note,
    e.createdBy, e.createdVia, e.recordedAt.getTime(), e.updatedAt?.getTime() ?? null, e.deletedAt?.getTime() ?? null,
  );
}

/** Overwrites the mutable columns of an event, scoped to its space. */
function writeEvent(env: Env, e: Event): D1PreparedStatement {
  return env.DB.prepare(
    "UPDATE feeding_event SET occurred_at = ?, ended_at = ?, method = ?, amount_ml = ?, diaper = ?, wet_amount = ?, dirty_amount = ?, weight_g = ?, length_cm = ?, head_cm = ?, bilirubin_mgdl = ?, bilirubin_method = ?, note = ?, updated_at = ?, deleted_at = ? WHERE id = ? AND space_id = ?",
  ).bind(
    e.occurredAt.getTime(), e.endedAt?.getTime() ?? null, e.method, e.amountMl, e.diaper, e.wetAmount, e.dirtyAmount,
    e.weightG, e.lengthCm, e.headCm, e.bilirubinMgdl, e.bilirubinMethod, e.note,
    e.updatedAt?.getTime() ?? null, e.deletedAt?.getTime() ?? null, e.id, e.spaceId,
  );
}

/** JSON-safe snapshot for activity.data, restorable by undo. */
function snapshot(e: Event) {
  return { ...e, occurredAt: e.occurredAt.getTime(), endedAt: e.endedAt?.getTime() ?? null, recordedAt: e.recordedAt.getTime(), updatedAt: e.updatedAt?.getTime() ?? null, deletedAt: e.deletedAt?.getTime() ?? null };
}

function fromSnapshot(s: ReturnType<typeof snapshot>): Event {
  // Snapshots taken before growth tracking existed lack the growth columns.
  return {
    ...s,
    wetAmount: s.wetAmount ?? null,
    dirtyAmount: s.dirtyAmount ?? null,
    weightG: s.weightG ?? null,
    lengthCm: s.lengthCm ?? null,
    headCm: s.headCm ?? null,
    bilirubinMgdl: s.bilirubinMgdl ?? null,
    bilirubinMethod: s.bilirubinMethod ?? null,
    occurredAt: new Date(s.occurredAt), endedAt: s.endedAt === null ? null : new Date(s.endedAt), recordedAt: new Date(s.recordedAt), updatedAt: s.updatedAt === null ? null : new Date(s.updatedAt), deletedAt: s.deletedAt === null ? null : new Date(s.deletedAt) };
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
    wetAmount: null,
    dirtyAmount: null,
    weightG: null,
    lengthCm: null,
    headCm: null,
    bilirubinMgdl: null,
    bilirubinMethod: null,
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

const feedDuration = z.number().int().positive().max(240);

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
  description: "Record one feed (breast, bottle or solids). Returns the stored entry.",
  minRole: "member",
  input: {
    method: z.enum(FEED_METHODS).describe("breast_left / breast_right (nursing), bottle_breastmilk, bottle_formula, solid"),
    amount: z.number().positive().max(1000).optional().describe("Volume for bottles; omit for nursing"),
    unit,
    durationMin: feedDuration.optional().describe("How long the feed took in minutes, for nursing, bottles and solids"),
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

const diaperAmount = (what: string) => z.enum(DIAPER_AMOUNTS).optional().describe(`How much ${what}: small / normal / large`);

const logDiaper: WriteTool<{
  diaper: z.ZodEnum<{ [K in Diaper]: K }>;
  wetAmount: ReturnType<typeof diaperAmount>;
  dirtyAmount: ReturnType<typeof diaperAmount>;
  occurredAt: ReturnType<typeof time>;
  note: typeof note;
}> = {
  kind: "write",
  name: "log_diaper",
  title: "Log a diaper change",
  description: "Record one diaper change: wet, dirty or both, optionally how much of each (small / normal / large).",
  minRole: "member",
  input: {
    diaper: z.enum(DIAPER_KINDS),
    wetAmount: diaperAmount("pee (wet or both)"),
    dirtyAmount: diaperAmount("poop (dirty or both)"),
    occurredAt: time("When the diaper was changed"),
    note,
  },
  async plan(ctx, input) {
    return createPlan(
      ctx,
      newEvent(ctx, {
        kind: "diaper",
        occurredAt: parseTime(ctx, input.occurredAt, "occurredAt"),
        diaper: input.diaper,
        ...diaperAmounts(input.diaper, input.wetAmount, input.dirtyAmount),
        note: input.note ?? null,
      }),
    );
  },
};

const bilirubinUnit = z.enum(BILIRUBIN_UNITS).optional().describe("mg/dL or umol/L (μmol/L). Defaults to the space's bilirubin unit.");
const bilirubinMethod = z.enum(BILIRUBIN_METHODS).describe("transcutaneous = skin meter (TcB, 经皮); serum = blood test (TSB, 血清)");

const logJaundice: WriteTool<{
  value: z.ZodNumber;
  unit: typeof bilirubinUnit;
  method: z.ZodDefault<typeof bilirubinMethod>;
  occurredAt: ReturnType<typeof time>;
  note: typeof note;
}> = {
  kind: "write",
  name: "log_jaundice",
  title: "Log a jaundice (bilirubin) reading",
  description:
    "Record a bilirubin measurement from a skin meter (transcutaneous, the default) or a blood test (serum). Stores the value only; it does not say whether a reading is safe, which depends on the baby's age in hours and risk factors and is for a doctor to judge.",
  minRole: "member",
  input: {
    value: z.number().positive().describe("Bilirubin value in `unit`"),
    unit: bilirubinUnit,
    method: bilirubinMethod.default("transcutaneous"),
    occurredAt: time("When it was measured"),
    note,
  },
  async plan(ctx, input) {
    return createPlan(
      ctx,
      newEvent(ctx, {
        kind: "jaundice",
        occurredAt: parseTime(ctx, input.occurredAt, "occurredAt"),
        bilirubinMgdl: bilirubinMgdl(ctx, input.value, input.unit),
        bilirubinMethod: input.method,
        note: input.note ?? null,
      }),
    );
  },
};

const bathDuration = z.number().int().positive().max(120).optional().describe("How long the bath took, in minutes");

const logBath: WriteTool<{ durationMin: typeof bathDuration; occurredAt: ReturnType<typeof time>; note: typeof note }> = {
  kind: "write",
  name: "log_bath",
  title: "Log a bath",
  description: "Record a bath, optionally with how many minutes it took.",
  minRole: "member",
  input: {
    durationMin: bathDuration,
    occurredAt: time("When the bath started"),
    note,
  },
  async plan(ctx, input) {
    const occurredAt = parseTime(ctx, input.occurredAt, "occurredAt");
    return createPlan(
      ctx,
      newEvent(ctx, {
        kind: "bath",
        occurredAt,
        endedAt: input.durationMin ? new Date(occurredAt.getTime() + input.durationMin * 60_000) : null,
        note: input.note ?? null,
      }),
    );
  },
};

const outdoorDuration = z.number().int().positive().max(720).describe("How long the baby was outdoors, in minutes");

const logOutdoor: WriteTool<{ durationMin: typeof outdoorDuration; occurredAt: ReturnType<typeof time>; note: typeof note }> = {
  kind: "write",
  name: "log_outdoor",
  title: "Log time outdoors",
  description:
    "Record time the baby spent outdoors (a walk, the park, sunbathing) and how many minutes it lasted. occurredAt is when it started.",
  minRole: "member",
  input: {
    durationMin: outdoorDuration,
    occurredAt: time("When the outing started"),
    note,
  },
  async plan(ctx, input) {
    const occurredAt = parseTime(ctx, input.occurredAt, "occurredAt");
    return createPlan(
      ctx,
      newEvent(ctx, { kind: "outdoor", occurredAt, endedAt: new Date(occurredAt.getTime() + input.durationMin * 60_000), note: input.note ?? null }),
    );
  },
};

const setDisplaySettings: WriteTool<{ showOutdoorTime: z.ZodOptional<z.ZodBoolean> }> = {
  kind: "write",
  name: "set_display_settings",
  title: "Configure what the web app shows",
  description: "Choose what the space's web app shows. showOutdoorTime: whether the trends page shows time spent outdoors. Admins and the owner only.",
  minRole: "admin",
  input: {
    showOutdoorTime: z.boolean().optional().describe("Show time outdoors on the trends page"),
  },
  async plan(ctx, input) {
    const before = settingsOf(ctx);
    const stored = feedingSettings.parse({ ...before, ...(input.showOutdoorTime === undefined ? {} : { showOutdoorTime: input.showOutdoorTime }) });
    const shown = { showOutdoorTime: stored.showOutdoorTime };
    return {
      statements: [ctx.env.DB.prepare("UPDATE space SET settings = ? WHERE id = ?").bind(JSON.stringify(stored), ctx.space.id)],
      result: shown,
      activity: {
        entityType: "feeding_settings",
        entityId: ctx.space.id,
        action: "update",
        summary: text[ctx.space.locale].displaySettings(ctx.actor.displayName),
        data: { before: { showOutdoorTime: before.showOutdoorTime }, after: shown },
      },
    };
  },
};

const weightUnit = z.enum(WEIGHT_UNITS).optional().describe("Unit of weight. Defaults to the space's weight unit.");
const lengthUnit = z.enum(LENGTH_UNITS).optional().describe("Unit of length and head circumference. Defaults to the space's length unit.");

const logWeight: WriteTool<{
  weight: z.ZodNumber;
  unit: typeof weightUnit;
  length: z.ZodOptional<z.ZodNumber>;
  headCircumference: z.ZodOptional<z.ZodNumber>;
  lengthUnit: typeof lengthUnit;
  occurredAt: ReturnType<typeof time>;
  note: typeof note;
}> = {
  kind: "write",
  name: "log_weight",
  title: "Log a weight",
  description:
    "Record the baby's weight, optionally with length and head circumference (e.g. from a check-up). The weight is one number: 7 lb 8 oz is 7.5 lb or 120 oz. Returns the stored entry.",
  minRole: "member",
  input: {
    weight: z.number().positive().describe("Weight in `unit`"),
    unit: weightUnit,
    length: z.number().positive().optional().describe("Body length in `lengthUnit`"),
    headCircumference: z.number().positive().optional().describe("Head circumference in `lengthUnit`"),
    lengthUnit,
    occurredAt: time("When the baby was weighed"),
    note,
  },
  async plan(ctx, input) {
    return createPlan(
      ctx,
      newEvent(ctx, {
        kind: "weight",
        occurredAt: parseTime(ctx, input.occurredAt, "occurredAt"),
        weightG: weightG(ctx, input.weight, input.unit),
        lengthCm: input.length === undefined ? null : lengthCm(ctx, input.length, input.lengthUnit, LENGTH_RANGE_CM, "Length"),
        headCm: input.headCircumference === undefined ? null : lengthCm(ctx, input.headCircumference, input.lengthUnit, HEAD_RANGE_CM, "Head circumference"),
        note: input.note ?? null,
      }),
    );
  },
};

const logHeight: WriteTool<{
  height: z.ZodNumber;
  unit: typeof lengthUnit;
  headCircumference: z.ZodOptional<z.ZodNumber>;
  occurredAt: ReturnType<typeof time>;
  note: typeof note;
}> = {
  kind: "write",
  name: "log_height",
  title: "Log a height",
  description:
    "Record the baby's height (body length), optionally with head circumference. For a height measured on its own; a weight entry can hold the length measured with it. Returns the stored entry.",
  minRole: "member",
  input: {
    height: z.number().positive().describe("Height (body length) in `unit`"),
    unit: lengthUnit,
    headCircumference: z.number().positive().optional().describe("Head circumference in `unit`"),
    occurredAt: time("When the baby was measured"),
    note,
  },
  async plan(ctx, input) {
    return createPlan(
      ctx,
      newEvent(ctx, {
        kind: "height",
        occurredAt: parseTime(ctx, input.occurredAt, "occurredAt"),
        lengthCm: lengthCm(ctx, input.height, input.unit, LENGTH_RANGE_CM, "Height"),
        headCm: input.headCircumference === undefined ? null : lengthCm(ctx, input.headCircumference, input.unit, HEAD_RANGE_CM, "Head circumference"),
        note: input.note ?? null,
      }),
    );
  },
};

const logHead: WriteTool<{
  headCircumference: z.ZodNumber;
  unit: typeof lengthUnit;
  occurredAt: ReturnType<typeof time>;
  note: typeof note;
}> = {
  kind: "write",
  name: "log_head",
  title: "Log a head circumference",
  description:
    "Record the baby's head circumference on its own. Weight and height entries can hold the one measured with them. Returns the stored entry.",
  minRole: "member",
  input: {
    headCircumference: z.number().positive().describe("Head circumference in `unit`"),
    unit: lengthUnit,
    occurredAt: time("When the baby was measured"),
    note,
  },
  async plan(ctx, input) {
    return createPlan(
      ctx,
      newEvent(ctx, {
        kind: "head",
        occurredAt: parseTime(ctx, input.occurredAt, "occurredAt"),
        headCm: lengthCm(ctx, input.headCircumference, input.unit, HEAD_RANGE_CM, "Head circumference"),
        note: input.note ?? null,
      }),
    );
  },
};

const setBirthInfo: WriteTool<{
  birthDate: z.ZodOptional<z.ZodISODate>;
  birthTime: z.ZodOptional<z.ZodNullable<z.ZodISOTime>>;
  birthWeight: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  unit: typeof weightUnit;
  dueDate: z.ZodOptional<z.ZodNullable<z.ZodISODate>>;
}> = {
  kind: "write",
  name: "set_birth_info",
  title: "Set birth details",
  description:
    "Store the baby's birth date, time and weight (and due date) in the space settings, so totals can show the change from birth weight and the growth guide can use the baby's age. Admins and the owner only. null clears birthTime, birthWeight or dueDate.",
  minRole: "admin",
  input: {
    birthDate: z.iso.date().optional().describe("YYYY-MM-DD"),
    birthTime: z.iso.time({ precision: -1 }).nullable().optional().describe("Local time of birth, HH:MM"),
    birthWeight: z.number().positive().nullable().optional().describe("Birth weight in `unit`"),
    unit: weightUnit,
    dueDate: z.iso.date().nullable().optional().describe("Due date, YYYY-MM-DD. Babies born 3+ weeks early get corrected age in the growth guide."),
  },
  async plan(ctx, input) {
    const before = settingsOf(ctx);
    const after: FeedingSettings = { ...before };
    if (input.birthDate !== undefined) after.birthDate = input.birthDate;
    if (input.birthTime !== undefined) after.birthTime = input.birthTime ?? undefined;
    if (input.birthWeight !== undefined) {
      after.birthWeightG = input.birthWeight === null ? undefined : round(weightG(ctx, input.birthWeight, input.unit), 1);
    }
    if (input.dueDate !== undefined) after.dueDate = input.dueDate ?? undefined;
    // Rejects malformed and future birth dates the same way as event times.
    if (after.birthDate) parseTime(ctx, `${after.birthDate}T${after.birthTime ?? "00:00"}`, "birthDate");
    const stored = feedingSettings.parse(after);
    return {
      // Settings live on the platform's space row; this type only ever rewrites its own settings JSON.
      statements: [ctx.env.DB.prepare("UPDATE space SET settings = ? WHERE id = ?").bind(JSON.stringify(stored), ctx.space.id)],
      result: { birth: presentBirth(stored) },
      activity: {
        entityType: "feeding_settings",
        entityId: ctx.space.id,
        action: "update",
        summary: t(ctx).birthInfo(ctx.actor.displayName),
        data: { before: { birthDate: before.birthDate, birthTime: before.birthTime, birthWeightG: before.birthWeightG, dueDate: before.dueDate }, after: presentBirth(stored) },
      },
    };
  },
};

function presentBirth(s: FeedingSettings) {
  return {
    birthDate: s.birthDate ?? null,
    birthTime: s.birthTime ?? null,
    birthWeight: s.birthWeightG === undefined ? null : formatWeight(s.birthWeightG, s.weightUnit),
    dueDate: s.dueDate ?? null,
  };
}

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
  durationMin: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  method: z.ZodOptional<z.ZodEnum<{ [K in Method]: K }>>;
  amount: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  unit: typeof unit;
  diaper: z.ZodOptional<z.ZodEnum<{ [K in Diaper]: K }>>;
  weight: z.ZodOptional<z.ZodNumber>;
  weightUnit: typeof weightUnit;
  length: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  headCircumference: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  lengthUnit: typeof lengthUnit;
  wetAmount: z.ZodOptional<z.ZodNullable<z.ZodEnum<{ [K in DiaperAmount]: K }>>>;
  dirtyAmount: z.ZodOptional<z.ZodNullable<z.ZodEnum<{ [K in DiaperAmount]: K }>>>;
  bilirubin: z.ZodOptional<z.ZodNumber>;
  bilirubinUnit: typeof bilirubinUnit;
  bilirubinMethod: z.ZodOptional<typeof bilirubinMethod>;
  note: z.ZodOptional<z.ZodNullable<z.ZodString>>;
}> = {
  kind: "write",
  name: "update_event",
  title: "Correct an entry",
  description:
    "Change fields of an existing entry. Your own entries need member; someone else's need admin. null clears endedAt, durationMin, amount, wetAmount, dirtyAmount, length, headCircumference or note.",
  minRole: "member",
  input: {
    eventId: z.string(),
    occurredAt: z.string().optional(),
    endedAt: z.string().nullable().optional(),
    durationMin: feedDuration.nullable().optional().describe("Feeds only: how long the feed took in minutes, instead of endedAt"),
    method: z.enum(FEED_METHODS).optional(),
    amount: z.number().positive().max(1000).nullable().optional(),
    unit,
    diaper: z.enum(DIAPER_KINDS).optional(),
    weight: z.number().positive().optional().describe("Weight entries only, in `weightUnit`"),
    weightUnit,
    length: z.number().positive().nullable().optional().describe("Weight and height entries only, in `lengthUnit`; cannot be cleared on a height entry"),
    headCircumference: z.number().positive().nullable().optional().describe("Weight, height and head entries only, in `lengthUnit`; cannot be cleared on a head entry"),
    lengthUnit,
    wetAmount: z.enum(DIAPER_AMOUNTS).nullable().optional().describe("Diaper changes only"),
    dirtyAmount: z.enum(DIAPER_AMOUNTS).nullable().optional().describe("Diaper changes only"),
    bilirubin: z.number().positive().optional().describe("Jaundice entries only, in `bilirubinUnit`"),
    bilirubinUnit,
    bilirubinMethod: bilirubinMethod.optional(),
    note: z.string().trim().max(500).nullable().optional(),
  },
  async plan(ctx, input) {
    const before = await loadEvent(ctx, input.eventId);
    const onlyFor = (kind: Event["kind"], fields: unknown[], names: string) => {
      if (fields.some((v) => v !== undefined) && before.kind !== kind) {
        throw new SpaceError("invalid_input", `${names} apply to ${kind} entries only.`);
      }
    };
    onlyFor("diaper", [input.wetAmount, input.dirtyAmount], "wetAmount and dirtyAmount");
    onlyFor("jaundice", [input.bilirubin, input.bilirubinMethod], "bilirubin and bilirubinMethod");
    if (before.kind === "jaundice" && (input.amount !== undefined || input.endedAt !== undefined)) {
      throw new SpaceError("invalid_input", "amount and endedAt do not apply to jaundice entries.");
    }
    onlyFor("weight", [input.weight], "weight");
    onlyFor("feed", [input.durationMin], "durationMin");
    if (input.durationMin !== undefined && input.endedAt !== undefined) {
      throw new SpaceError("invalid_input", "Pass durationMin or endedAt, not both.");
    }
    const isGrowth = before.kind === "weight" || before.kind === "height" || before.kind === "head";
    if (input.length !== undefined && (!isGrowth || before.kind === "head")) {
      throw new SpaceError("invalid_input", "length applies to weight and height entries only.");
    }
    if (!isGrowth && input.headCircumference !== undefined) {
      throw new SpaceError("invalid_input", "headCircumference applies to weight, height and head entries only.");
    }
    if (isGrowth && (input.amount !== undefined || input.endedAt !== undefined)) {
      throw new SpaceError("invalid_input", `amount and endedAt do not apply to ${before.kind} entries.`);
    }
    if (before.kind === "height" && input.length === null) throw new SpaceError("invalid_input", "A height entry needs its length; delete the entry instead.");
    if (before.kind === "head" && input.headCircumference === null) throw new SpaceError("invalid_input", "A head entry needs its headCircumference; delete the entry instead.");
    if (before.kind === "bath" && input.amount !== undefined) throw new SpaceError("invalid_input", "amount does not apply to baths.");
    if (before.kind === "outdoor" && input.amount !== undefined) throw new SpaceError("invalid_input", "amount does not apply to time outdoors.");
    if (before.kind === "outdoor" && input.endedAt === null) throw new SpaceError("invalid_input", "Time outdoors needs an end time.");
    if (before.deletedAt) throw new SpaceError("conflict", "That entry was deleted.");
    assertCanEdit(ctx, before);
    const after: Event = { ...before, updatedAt: ctx.now };
    if (input.occurredAt !== undefined) after.occurredAt = parseTime(ctx, input.occurredAt, "occurredAt");
    if (input.endedAt !== undefined) after.endedAt = input.endedAt === null ? null : parseTime(ctx, input.endedAt, "endedAt");
    else if (input.durationMin !== undefined) {
      after.endedAt = input.durationMin === null ? null : new Date(after.occurredAt.getTime() + input.durationMin * 60_000);
    } else if (before.kind === "feed" && before.endedAt) {
      // A feed moved to another start keeps how long it took.
      after.endedAt = new Date(after.occurredAt.getTime() + before.endedAt.getTime() - before.occurredAt.getTime());
    }
    if (input.method !== undefined) {
      if (before.kind !== "feed") throw new SpaceError("invalid_input", "method applies to feeds only.");
      after.method = input.method;
    }
    if (input.amount !== undefined) after.amountMl = input.amount === null ? null : toMl(ctx, input.amount, input.unit);
    if (input.diaper !== undefined) {
      if (before.kind !== "diaper") throw new SpaceError("invalid_input", "diaper applies to diaper changes only.");
      after.diaper = input.diaper;
      // Amounts for a part the diaper no longer has are dropped.
      if (after.diaper === "wet") after.dirtyAmount = null;
      if (after.diaper === "dirty") after.wetAmount = null;
    }
    if (before.kind === "diaper" && (input.wetAmount !== undefined || input.dirtyAmount !== undefined)) {
      Object.assign(
        after,
        diaperAmounts(
          after.diaper!,
          input.wetAmount === undefined ? after.wetAmount : input.wetAmount,
          input.dirtyAmount === undefined ? after.dirtyAmount : input.dirtyAmount,
        ),
      );
    }
    if (input.bilirubin !== undefined) after.bilirubinMgdl = bilirubinMgdl(ctx, input.bilirubin, input.bilirubinUnit);
    if (input.bilirubinMethod !== undefined) after.bilirubinMethod = input.bilirubinMethod;
    if (input.weight !== undefined) after.weightG = weightG(ctx, input.weight, input.weightUnit);
    if (input.length !== undefined) {
      after.lengthCm = input.length === null ? null : lengthCm(ctx, input.length, input.lengthUnit, LENGTH_RANGE_CM, "Length");
    }
    if (input.headCircumference !== undefined) {
      after.headCm =
        input.headCircumference === null ? null : lengthCm(ctx, input.headCircumference, input.lengthUnit, HEAD_RANGE_CM, "Head circumference");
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
  description: "Soft-delete an entry; it can be restored. Your own entries need member; someone else's need admin.",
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
  description: "Revert the caller's own most recent change in this space (a log, edit or delete, including album photos). Repeating it walks further back.",
  minRole: "member",
  destructive: true,
  input: {},
  async plan(ctx) {
    const recent = await ctx.db
      .select({ seq: activity.seq, action: activity.action, entityType: activity.entityType, entityId: activity.entityId, summary: activity.summary, data: activity.data })
      .from(activity)
      .where(
        and(
          eq(activity.spaceId, ctx.space.id),
          eq(activity.actorUserId, ctx.actor.userId),
          inArray(activity.entityType, ["feeding_event", IMPORT_ENTITY, PHOTO_ENTITY, PHOTO_BATCH_ENTITY]),
        ),
      )
      .orderBy(desc(activity.seq))
      .limit(50);
    const undone = new Set<number>();
    for (const row of recent) {
      const data = JSON.parse(row.data) as { undoesSeq?: number };
      if (row.action === "undo" && data.undoesSeq !== undefined) undone.add(data.undoesSeq);
    }
    const target = recent.find((row) => row.action !== "undo" && !undone.has(row.seq));
    if (!target) throw new SpaceError("nothing_to_undo", "You have no recent changes to undo in this space.");
    if (target.entityType === IMPORT_ENTITY) return undoImport(ctx, target);
    if (target.entityType === PHOTO_ENTITY || target.entityType === PHOTO_BATCH_ENTITY) return undoPhotoChange(ctx, target);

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

// ---------------------------------------------------------------------------
// Bulk import
// ---------------------------------------------------------------------------

const IMPORT_ENTITY = "feeding_import";
const MAX_IMPORT_ROWS = 1000;

const importTime = (what: string) => z.string().describe(`${what}. ISO 8601: local "2026-11-23T03:00" in the space time zone, or with an offset.`);

const importRow = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("feed"),
    method: z.enum(FEED_METHODS),
    amount: z.number().positive().max(1000).optional(),
    unit,
    durationMin: feedDuration.optional(),
    occurredAt: importTime("When the feed started"),
    note,
  }),
  z.strictObject({
    kind: z.literal("diaper"),
    diaper: z.enum(DIAPER_KINDS),
    wetAmount: diaperAmount("pee"),
    dirtyAmount: diaperAmount("poop"),
    occurredAt: importTime("When the diaper was changed"),
    note,
  }),
  z.strictObject({
    kind: z.literal("jaundice"),
    value: z.number().positive(),
    unit: bilirubinUnit,
    method: bilirubinMethod.default("transcutaneous"),
    occurredAt: importTime("When it was measured"),
    note,
  }),
  z.strictObject({ kind: z.literal("sleep"), occurredAt: importTime("When the baby fell asleep"), endedAt: importTime("When the baby woke up"), note }),
  z.strictObject({ kind: z.literal("bath"), durationMin: bathDuration, occurredAt: importTime("When the bath started"), note }),
  z.strictObject({ kind: z.literal("outdoor"), durationMin: outdoorDuration, occurredAt: importTime("When the outing started"), note }),
  z.strictObject({
    kind: z.literal("weight"),
    weight: z.number().positive(),
    unit: weightUnit,
    length: z.number().positive().optional(),
    headCircumference: z.number().positive().optional(),
    lengthUnit,
    occurredAt: importTime("When the baby was weighed"),
    note,
  }),
  z.strictObject({
    kind: z.literal("height"),
    height: z.number().positive(),
    unit: lengthUnit,
    headCircumference: z.number().positive().optional(),
    occurredAt: importTime("When the baby was measured"),
    note,
  }),
  z.strictObject({
    kind: z.literal("head"),
    headCircumference: z.number().positive(),
    unit: lengthUnit,
    occurredAt: importTime("When the baby was measured"),
    note,
  }),
]);
type ImportRow = z.infer<typeof importRow>;

function importedEvent(ctx: ToolContext, row: ImportRow): Event {
  const occurredAt = parseTime(ctx, row.occurredAt, "occurredAt");
  const common = { occurredAt, note: row.note ?? null };
  switch (row.kind) {
    case "feed":
      return newEvent(ctx, {
        ...common,
        kind: "feed",
        method: row.method,
        amountMl: toMl(ctx, row.amount, row.unit),
        endedAt: row.durationMin ? new Date(occurredAt.getTime() + row.durationMin * 60_000) : null,
      });
    case "diaper":
      return newEvent(ctx, { ...common, kind: "diaper", diaper: row.diaper, ...diaperAmounts(row.diaper, row.wetAmount, row.dirtyAmount) });
    case "jaundice":
      return newEvent(ctx, { ...common, kind: "jaundice", bilirubinMgdl: bilirubinMgdl(ctx, row.value, row.unit), bilirubinMethod: row.method });
    case "sleep": {
      const endedAt = parseTime(ctx, row.endedAt, "endedAt");
      if (endedAt.getTime() <= occurredAt.getTime()) throw new SpaceError("invalid_input", "endedAt must be after occurredAt.");
      return newEvent(ctx, { ...common, kind: "sleep", endedAt });
    }
    case "bath":
      return newEvent(ctx, { ...common, kind: "bath", endedAt: row.durationMin ? new Date(occurredAt.getTime() + row.durationMin * 60_000) : null });
    case "outdoor":
      return newEvent(ctx, { ...common, kind: "outdoor", endedAt: new Date(occurredAt.getTime() + row.durationMin * 60_000) });
    case "weight":
      return newEvent(ctx, {
        ...common,
        kind: "weight",
        weightG: weightG(ctx, row.weight, row.unit),
        lengthCm: row.length === undefined ? null : lengthCm(ctx, row.length, row.lengthUnit, LENGTH_RANGE_CM, "Length"),
        headCm: row.headCircumference === undefined ? null : lengthCm(ctx, row.headCircumference, row.lengthUnit, HEAD_RANGE_CM, "Head circumference"),
      });
    case "height":
      return newEvent(ctx, {
        ...common,
        kind: "height",
        lengthCm: lengthCm(ctx, row.height, row.unit, LENGTH_RANGE_CM, "Height"),
        headCm: row.headCircumference === undefined ? null : lengthCm(ctx, row.headCircumference, row.unit, HEAD_RANGE_CM, "Head circumference"),
      });
    case "head":
      return newEvent(ctx, { ...common, kind: "head", headCm: lengthCm(ctx, row.headCircumference, row.unit, HEAD_RANGE_CM, "Head circumference") });
  }
}

/** Two entries are the same record when kind, times and the main measurement match. */
function fingerprint(e: Event): string {
  const r = (v: number | null) => (v === null ? "" : String(Math.round(v)));
  const bili = e.bilirubinMgdl === null ? "" : String(Math.round(e.bilirubinMgdl * 10));
  const height = e.kind === "height" && e.lengthCm !== null ? String(Math.round(e.lengthCm * 10)) : "";
  const head = e.kind === "head" && e.headCm !== null ? String(Math.round(e.headCm * 10)) : "";
  return [e.kind, e.occurredAt.getTime(), e.endedAt?.getTime() ?? "", e.method ?? "", r(e.amountMl), e.diaper ?? "", r(e.weightG), bili, height, head].join("|");
}

/** Inserts any number of events in one statement (D1 counts statements, not rows). */
function insertEvents(env: Env, events: Event[]): D1PreparedStatement {
  const rows = events.map(snapshot);
  const cols = EVENT_COLUMNS.split(", ");
  const keys = ["id", "spaceId", "kind", "occurredAt", "endedAt", "method", "amountMl", "diaper", "wetAmount", "dirtyAmount", "weightG", "lengthCm", "headCm", "bilirubinMgdl", "bilirubinMethod", "note", "createdBy", "createdVia", "recordedAt", "updatedAt", "deletedAt"];
  return env.DB.prepare(
    `INSERT INTO feeding_event (${cols.join(", ")}) SELECT ${keys.map((k) => `json_extract(value, '$.${k}')`).join(", ")} FROM json_each(?)`,
  ).bind(JSON.stringify(rows));
}

type ImportRowResult = { index: number; status: "imported" | "duplicate" | "invalid"; eventId?: string; error?: string; event?: ReturnType<typeof present> };

const importShape = {
  events: z
    .array(importRow)
    .min(1)
    .max(MAX_IMPORT_ROWS)
    .describe("Past entries, each { kind: feed | diaper | sleep | weight | height | head | jaundice | bath | outdoor, ...the same fields as that kind's own logging tool }. occurredAt is required; sleeps need endedAt."),
  atomic: z.boolean().default(true).describe("true (default): if any row is invalid, nothing is imported. false: import the valid rows and report the invalid ones."),
  dryRun: z.boolean().default(false).describe("Validate and return what would be stored without writing anything."),
};

const importEvents: WriteTool<typeof importShape> = {
  kind: "write",
  name: "import_events",
  title: "Import past entries",
  description:
    `Bulk-import history (e.g. from another app's export), up to ${MAX_IMPORT_ROWS} rows per call. Rows identical to an existing entry are skipped as duplicates, so re-running an import never double-logs. dryRun checks the rows without storing them. An import is one change, and undoing it reverts all its rows.`,
  minRole: "member",
  input: importShape,
  async plan(ctx, input): Promise<WritePlan | NoWrite> {
    const rows: (ImportRowResult & { built?: Event })[] = input.events.map((row, index) => {
      try {
        return { index, status: "imported" as const, built: importedEvent(ctx, row) };
      } catch (error) {
        if (!(error instanceof SpaceError)) throw error;
        return { index, status: "invalid" as const, error: error.message };
      }
    });

    const invalid = rows.filter((r) => r.status === "invalid");
    if (invalid.length && input.atomic) {
      throw new SpaceError(
        "invalid_input",
        `Nothing imported: ${invalid.length} of ${rows.length} rows are invalid. Fix them, or pass atomic=false to import the rest.`,
        { invalidRows: invalid.map(({ index, error }) => ({ index, error })) },
      );
    }

    const built = rows.filter((r) => r.built).map((r) => r.built!);
    const seen = new Set<string>();
    if (built.length) {
      const times = built.map((e) => e.occurredAt.getTime());
      const existing = await ctx.db
        .select()
        .from(feedingEvent)
        .where(
          and(
            eq(feedingEvent.spaceId, ctx.space.id),
            isNull(feedingEvent.deletedAt),
            gte(feedingEvent.occurredAt, new Date(Math.min(...times))),
            lte(feedingEvent.occurredAt, new Date(Math.max(...times))),
          ),
        );
      for (const e of existing) seen.add(fingerprint(e));
    }
    for (const row of rows) {
      if (!row.built) continue;
      const key = fingerprint(row.built);
      if (seen.has(key)) row.status = "duplicate";
      seen.add(key);
    }

    const toInsert = rows.filter((r) => r.status === "imported").map((r) => r.built!);
    const count = (status: ImportRowResult["status"]) => rows.filter((r) => r.status === status).length;
    const result = {
      dryRun: input.dryRun,
      imported: input.dryRun ? 0 : toInsert.length,
      ...(input.dryRun ? { wouldImport: toInsert.length } : {}),
      duplicates: count("duplicate"),
      invalid: count("invalid"),
      rows: rows.map(({ built, ...r }) => ({
        ...r,
        ...(built && r.status === "imported" ? (input.dryRun ? { event: present(ctx, built) } : { eventId: built.id }) : {}),
      })),
    };
    if (input.dryRun || toInsert.length === 0) return { noWrite: true, result };

    const batchId = crypto.randomUUID();
    return {
      statements: [insertEvents(ctx.env, toInsert)],
      result: { batchId, ...result },
      activity: {
        entityType: IMPORT_ENTITY,
        entityId: batchId,
        action: "import",
        summary: t(ctx).imported(ctx.actor.displayName, toInsert.length),
        data: { after: { eventIds: toInsert.map((e) => e.id) } },
        // History, not news: don't wake the family for an import.
        notify: false,
      },
    };
  },
};

/** Soft-deletes what an import added (entries already deleted since stay as they are). */
function undoImport(ctx: ToolContext, target: { seq: number; entityId: string; summary: string; data: string }): WritePlan {
  const { after } = JSON.parse(target.data) as { after?: { eventIds?: string[] } };
  const eventIds = after?.eventIds ?? [];
  return {
    statements: [
      ctx.env.DB.prepare(
        "UPDATE feeding_event SET deleted_at = ?, updated_at = ? WHERE space_id = ? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))",
      ).bind(ctx.now.getTime(), ctx.now.getTime(), ctx.space.id, JSON.stringify(eventIds)),
    ],
    result: { undid: target.summary, removed: eventIds.length },
    activity: {
      entityType: IMPORT_ENTITY,
      entityId: target.entityId,
      action: "undo",
      summary: t(ctx).undone(ctx.actor.displayName, target.summary),
      data: { undoesSeq: target.seq, after: { eventIds } },
    },
  };
}

const listEvents: ReadTool<{
  kind: z.ZodOptional<z.ZodEnum<{ feed: "feed"; diaper: "diaper"; sleep: "sleep"; weight: "weight"; height: "height"; head: "head"; jaundice: "jaundice"; bath: "bath"; outdoor: "outdoor" }>>;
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
    kind: z.enum(FEEDING_KINDS).optional(),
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
  title: "Summarize feeds, diapers, sleep, baths, time outdoors, growth and jaundice",
  description:
    "Totals for a local calendar day (date, default today) or the last N hours, time outdoors, plus time since the last feed, diaper and bath, growth (latest weight, latest height, latest head circumference and change since birth weight), jaundice (latest bilirubin, change since the previous reading, age in hours) and album photos added in the last 7 days (the newest ones' ids). Computed on the server.",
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
    // Outings that started in the window, cut at its end and at now (one logged ahead of time).
    const outdoors = rows.filter((r) => r.kind === "outdoor");
    const outdoorMs = outdoors.reduce(
      (sum, o) => sum + Math.max(0, Math.min((o.endedAt ?? o.occurredAt).getTime(), to.getTime(), ctx.now.getTime()) - o.occurredAt.getTime()),
      0,
    );

    const latest = async (kind: "feed" | "diaper" | "weight" | "bath") =>
      ctx.db
        .select()
        .from(feedingEvent)
        .where(and(eq(feedingEvent.spaceId, ctx.space.id), eq(feedingEvent.kind, kind), isNull(feedingEvent.deletedAt), lte(feedingEvent.occurredAt, ctx.now)))
        .orderBy(desc(feedingEvent.occurredAt))
        .get();
    // Height comes from height entries and from weigh-ins that recorded a length.
    const latestHeight = ctx.db
      .select()
      .from(feedingEvent)
      .where(and(eq(feedingEvent.spaceId, ctx.space.id), inArray(feedingEvent.kind, ["weight", "height"]), isNotNull(feedingEvent.lengthCm), isNull(feedingEvent.deletedAt), lte(feedingEvent.occurredAt, ctx.now)))
      .orderBy(desc(feedingEvent.occurredAt))
      .get();
    // Head circumference comes from head entries and from any weigh-in or height that recorded it.
    const latestHead = ctx.db
      .select()
      .from(feedingEvent)
      .where(and(eq(feedingEvent.spaceId, ctx.space.id), inArray(feedingEvent.kind, ["weight", "height", "head"]), isNotNull(feedingEvent.headCm), isNull(feedingEvent.deletedAt), lte(feedingEvent.occurredAt, ctx.now)))
      .orderBy(desc(feedingEvent.occurredAt))
      .get();
    const [lastFeed, lastDiaper, open, lastWeight, lastBath, lastHeight, lastHead] = await Promise.all([latest("feed"), latest("diaper"), openSleep(ctx), latest("weight"), latest("bath"), latestHeight, latestHead]);
    const since = (e: Event | undefined) =>
      e
        ? {
            at: formatSpaceTime(e.occurredAt, tz),
            ago: humanizeDuration(ctx.now.getTime() - e.occurredAt.getTime()),
            minutesAgo: Math.max(0, Math.floor((ctx.now.getTime() - e.occurredAt.getTime()) / 60_000)),
          }
        : null;

    return {
      window: { from: formatSpaceTime(from, tz), to: formatSpaceTime(to, tz), timezone: tz },
      feeds: { count: feeds.length, total: formatAmount(totalMl, settingsOf(ctx).volumeUnit), byMethod },
      diapers: {
        count: diapers.length,
        wet: diapers.filter((d) => d.diaper === "wet" || d.diaper === "both").length,
        dirty: diapers.filter((d) => d.diaper === "dirty" || d.diaper === "both").length,
      },
      sleep: {
        total: humanizeDuration(Math.max(0, sleepMs)),
        minutes: Math.round(Math.max(0, sleepMs) / 60_000),
        sleepingNow: open ? { since: formatSpaceTime(open.occurredAt, tz) } : null,
      },
      baths: { count: rows.filter((r) => r.kind === "bath").length },
      outdoor: { count: outdoors.length, total: humanizeDuration(outdoorMs), minutes: Math.round(outdoorMs / 60_000) },
      lastFeed: since(lastFeed),
      lastDiaper: since(lastDiaper),
      lastBath: since(lastBath),
      growth: growthSummary(ctx, lastWeight, lastHeight, lastHead),
      jaundice: await jaundiceSummary(ctx),
      photos: await recentPhotos(ctx),
    };
  },
};

/** Latest bilirubin reading, the change since the previous one, and the baby's age in hours when measured. */
async function jaundiceSummary(ctx: ToolContext) {
  const settings = settingsOf(ctx);
  const tz = ctx.space.timezone;
  const [latest, previous] = await ctx.db
    .select()
    .from(feedingEvent)
    .where(and(eq(feedingEvent.spaceId, ctx.space.id), eq(feedingEvent.kind, "jaundice"), isNull(feedingEvent.deletedAt)))
    .orderBy(desc(feedingEvent.occurredAt))
    .limit(2);
  if (!latest || latest.bilirubinMgdl === null) return null;
  const birth = settings.birthDate ? parseSpaceTime(`${settings.birthDate}T${settings.birthTime ?? "00:00"}`, tz) : null;
  const reading = (e: Event) => ({
    at: formatSpaceTime(e.occurredAt, tz),
    value: formatBilirubin(e.bilirubinMgdl!, settings.bilirubinUnit),
    method: e.bilirubinMethod,
    ageHours: birth ? Math.floor((e.occurredAt.getTime() - birth.getTime()) / 3_600_000) : null,
  });
  let change = null;
  if (previous && previous.bilirubinMgdl !== null) {
    const diff = latest.bilirubinMgdl - previous.bilirubinMgdl;
    const shown = formatBilirubin(Math.abs(diff), settings.bilirubinUnit);
    change = { since: formatSpaceTime(previous.occurredAt, tz), change: `${diff > 0 ? "+" : diff < 0 ? "-" : "±"}${shown}`, trend: diff > 0 ? "rising" : diff < 0 ? "falling" : "flat" };
  }
  return { latest: reading(latest), previous: previous && previous.bilirubinMgdl !== null ? reading(previous) : null, change };
}

/** Latest growth measurement, latest height, latest head circumference, and the weight's change since birth weight (when birth weight is set). */
function growthSummary(ctx: ToolContext, last: Event | undefined, lastHeight: Event | undefined, lastHead: Event | undefined) {
  const settings = settingsOf(ctx);
  const tz = ctx.space.timezone;
  const birthWeight = settings.birthWeightG ?? null;
  const latest = last && last.weightG !== null ? last : undefined;
  let sinceBirth = null;
  if (latest && birthWeight !== null) {
    const diff = latest.weightG! - birthWeight;
    sinceBirth = {
      change: `${diff > 0 ? "+" : ""}${formatWeight(diff, settings.weightUnit)}`,
      percent: round((diff / birthWeight) * 100, 1),
      backToBirthWeight: diff >= 0,
    };
  }
  let ageDays = null;
  if (settings.birthDate) {
    const birth = parseSpaceTime(`${settings.birthDate}T${settings.birthTime ?? "00:00"}`, tz);
    if (birth) ageDays = Math.floor((ctx.now.getTime() - birth.getTime()) / 86_400_000);
  }
  return {
    latest: latest
      ? {
          at: formatSpaceTime(latest.occurredAt, tz),
          weight: formatWeight(latest.weightG!, settings.weightUnit),
          length: latest.lengthCm === null ? null : formatLength(latest.lengthCm, settings.lengthUnit),
          headCircumference: latest.headCm === null ? null : formatLength(latest.headCm, settings.lengthUnit),
        }
      : null,
    latestHeight: lastHeight ? { at: formatSpaceTime(lastHeight.occurredAt, tz), height: formatLength(lastHeight.lengthCm!, settings.lengthUnit) } : null,
    latestHead: lastHead ? { at: formatSpaceTime(lastHead.occurredAt, tz), headCircumference: formatLength(lastHead.headCm!, settings.lengthUnit) } : null,
    birthWeight: birthWeight === null ? null : formatWeight(birthWeight, settings.weightUnit),
    sinceBirth,
    ageDays,
  };
}

export const feedingSpace = defineSpaceType({
  id: "feeding",
  displayName: { en: "Baby feeding log", "zh-CN": "宝宝喂养记录" },
  description: {
    en: "A shared log of feeds, diaper changes, sleep, baths, time outdoors, growth and jaundice for one baby.",
    "zh-CN": "一个宝宝的共享记录：喂奶、换尿布、睡眠、洗澡、户外活动、生长和黄疸。",
  },
  uiMessages: feedingUiMessages,
  webViews: ["trends", "growth", "album"],
  blobs: { kinds: ["image", "video"] },
  agentGuide: [
    "One space tracks one baby. Every family member logs through their own agent; everyone reads the same log.",
    "Times: pass local wall time like 2026-11-23T03:00 (space time zone) or ISO with offset; omit for now. Resolve 'just now', 'at 3' using get_space's localNow.",
    "Map speech to tools: nursing → log_feed method breast_left/breast_right (+durationMin); bottle → bottle_breastmilk or bottle_formula (+amount, +durationMin if they say how long); 'pee/poop' → log_diaper wet/dirty/both; 'fell asleep'/'woke up' → log_sleep start/end; 'gave her a bath' / '洗澡了' → log_bath (+durationMin if they say how long); 'went for a walk', 'outside for an hour' / '出去晒太阳了', '户外 40 分钟' → log_outdoor (durationMin; ask how long if they don't say).",
    "After every write, repeat the stored entry back to the user so they can correct mistakes. If they say it is wrong, call update_event, or undo_last for their latest change.",
    "Moving from another app: convert its export to import_events rows (same fields as log_feed, log_diaper and so on; dryRun first, then the real call with a clientRequestId); duplicates are skipped and undo_last reverts the import.",
    "Diapers: 'wet normal, a little poop' → log_diaper diaper=both wetAmount=normal dirtyAmount=small.",
    "Jaundice: 'TcB 12.5' or '黄疸 210' → log_jaundice (value + unit mg/dL or umol/L; method transcutaneous for skin meters, serum for blood tests). Never judge a reading as safe or dangerous; summarize gives the trend and age in hours, the doctor interprets it: thresholds depend on the baby's age in hours and risk factors.",
    "Weight: 'she weighs 3.6 kg' → log_weight (weight + unit; add length / headCircumference from check-ups). Birth date, time and weight → set_birth_info (admins), which lets summarize report change since birth weight.",
    "Height: 'she is 60 cm' / '身高 60' → log_height (height + unit cm or in); measured together with weight → log_weight with length instead.",
    "Head circumference: 'her head is 38 cm' / '头围 38' → log_head (headCircumference + unit cm or in); measured together with weight or height → pass headCircumference to log_weight / log_height instead. Never judge a reading as normal or not.",
    "To answer 'how is it going', 'when did she last eat' or 'is she back to birth weight', call summarize instead of listing everything.",
    "Growth guide: 'what should we work on this month', 'is it normal that…' → get_milestones (milestones, activities, warning signs, each with sources). Never judge whether development is normal; relay the sources and suggest asking the doctor. Due date for preemies → set_birth_info dueDate. Which sources to show → set_guide_settings (admins).",
    "Growth to-dos: 'what should we do today' → get_agenda; 'we did tummy time', 'she smiled for the first time' → check_agenda_item (key from get_agenda; happenedOn for first_* items). Repeat back what you checked off.",
    "Family to-dos: 'pediatrician visit next Wednesday at 10:30' → add_agenda_item (resolve the date with localNow; read back date and time); 'move it to Thursday' → update_agenda_item; 'we went' → check_agenda_item key custom:<id>.",
    "Album: photos and videos live in a shared album (list_photos to find them, media filters one kind; get_photo to see up to 4, a video as its cover; add_photo / add_video for a small file you have as bytes. Most chat apps cannot pass on a file the user sent in chat: then get_upload_page gives the user a link to pick photos and videos; update_photo / delete_photo work on both; set_video_poster gives a video a cover; undo_last restores). milestoneKey links an item to a first time such as first_roll.",
    "Pass a fresh clientRequestId (UUID) on each write so retries never double-log.",
  ].join("\n"),
  settingsSchema: feedingSettings,
  tools: [logFeed, logDiaper, logSleep, logWeight, logHeight, logHead, logJaundice, logBath, logOutdoor, setBirthInfo, setDisplaySettings, importEvents, updateEvent, deleteEvent, undoLast, listEvents, summarize, ...guideTools, ...agendaTools, ...customTools, ...photoWriteTools, ...photoReadTools],
  reminders: feedingReminders,
  reminderKinds: FEEDING_REMINDER_KINDS,
  deleteSpaceData: (env, spaceId) => [
    env.DB.prepare("DELETE FROM feeding_event WHERE space_id = ?").bind(spaceId),
    env.DB.prepare("DELETE FROM feeding_agenda_check WHERE space_id = ?").bind(spaceId),
    env.DB.prepare("DELETE FROM feeding_custom_item WHERE space_id = ?").bind(spaceId),
    deletePhotoRows(env, spaceId),
  ],
});
