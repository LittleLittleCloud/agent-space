import { index, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const FEEDING_KINDS = ["feed", "diaper", "sleep", "weight", "jaundice"] as const;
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
    // Growth measurements (kind = "weight"), stored in metric.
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
