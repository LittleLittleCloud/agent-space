import { index, integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const FEEDING_KINDS = ["feed", "diaper", "sleep", "weight", "height", "head", "jaundice", "bath", "outdoor"] as const;
export const FEED_METHODS = ["breast_left", "breast_right", "bottle_breastmilk", "bottle_formula", "solid"] as const;
export const DIAPER_KINDS = ["wet", "dirty", "both"] as const;
export const DIAPER_AMOUNTS = ["small", "normal", "large"] as const;
export const BILIRUBIN_METHODS = ["transcutaneous", "serum"] as const;

/**
 * Business table of the "feeding" space type. Platform columns (space_id,
 * created_by, created_via, recorded_at) are required on every type table.
 * No foreign key to the platform tables: type tables stay independent of the
 * platform schema; the platform deletes rows by space_id.
 */
export const feedingEvent = sqliteTable(
  "feeding_event",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").notNull(),
    kind: text("kind", { enum: FEEDING_KINDS }).notNull(),
    occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }),
    method: text("method", { enum: FEED_METHODS }),
    amountMl: real("amount_ml"),
    diaper: text("diaper", { enum: DIAPER_KINDS }),
    wetAmount: text("wet_amount", { enum: DIAPER_AMOUNTS }),
    dirtyAmount: text("dirty_amount", { enum: DIAPER_AMOUNTS }),
    // Growth measurements (kind = "weight", or "height" / "head" without a weight), stored in metric.
    weightG: real("weight_g"),
    lengthCm: real("length_cm"),
    headCm: real("head_cm"),
    // Jaundice (kind = "jaundice"): bilirubin stored in mg/dL.
    bilirubinMgdl: real("bilirubin_mgdl"),
    bilirubinMethod: text("bilirubin_method", { enum: BILIRUBIN_METHODS }),
    note: text("note"),
    createdBy: text("created_by").notNull(),
    createdVia: text("created_via").notNull(),
    recordedAt: integer("recorded_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("feeding_event_space_time_idx").on(t.spaceId, t.occurredAt)],
);

/**
 * Growth-guide to-dos that someone ticked off. One row per item and period
 * ("2026-11-24" for daily items, "2026-W48" for weekly, "once" for one-off
 * items); unticking soft-deletes the row.
 */
export const feedingAgendaCheck = sqliteTable(
  "feeding_agenda_check",
  {
    spaceId: text("space_id").notNull(),
    itemKey: text("item_key").notNull(),
    period: text("period").notNull(),
    checkedBy: text("checked_by").notNull(),
    via: text("via").notNull(),
    note: text("note"),
    /** For "first time" items: the day it happened. */
    happenedOn: text("happened_on"),
    at: integer("at", { mode: "timestamp_ms" }).notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.itemKey, t.period] })],
);

export const CUSTOM_REPEATS = ["none", "daily", "weekly"] as const;

/** To-dos a family member added themselves ("pediatrician visit next Wednesday"). Deleting soft-deletes. */
export const feedingCustomItem = sqliteTable(
  "feeding_custom_item",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").notNull(),
    text: text("text").notNull(),
    /** Local date in the space time zone, YYYY-MM-DD; first day for repeating items. */
    date: text("date").notNull(),
    /** Optional local time, HH:MM. */
    time: text("time"),
    repeat: text("repeat", { enum: CUSTOM_REPEATS }).notNull().default("none"),
    /** Last day for repeating items (inclusive). */
    until: text("until"),
    createdBy: text("created_by").notNull(),
    createdVia: text("created_via").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("feeding_custom_item_space_date_idx").on(t.spaceId, t.date)],
);

/**
 * The family album: one row per photo. The image itself is a platform blob
 * (src/platform/blobs.ts) attached to { type: "feeding.photo", id }; deleting
 * soft-deletes the row and releases the blob, undo restores both.
 */
export const feedingPhoto = sqliteTable(
  "feeding_photo",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").notNull(),
    /** The photo, or the video. */
    blobId: text("blob_id").notNull(),
    /** "photo" or "video". */
    media: text("media", { enum: ["photo", "video"] }).notNull().default("photo"),
    /** A video's cover image, a frame the uploader's browser took; null when there is none. */
    posterBlobId: text("poster_blob_id"),
    /** A video's length, when known. */
    durationMs: integer("duration_ms"),
    /** From the photo's EXIF (a video's creation time) when it has one, else the upload time; editable. */
    takenAt: integer("taken_at", { mode: "timestamp_ms" }).notNull(),
    caption: text("caption"),
    /** A growth-guide "first time" item, e.g. first_roll. */
    milestoneKey: text("milestone_key"),
    createdBy: text("created_by").notNull(),
    createdVia: text("created_via").notNull(),
    recordedAt: integer("recorded_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("feeding_photo_space_taken_idx").on(t.spaceId, t.takenAt), index("feeding_photo_space_milestone_idx").on(t.spaceId, t.milestoneKey)],
);
