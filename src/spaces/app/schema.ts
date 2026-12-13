import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * The actions of app spaces that run by themselves, kept in step with the code
 * at every publish. The code in AppSpaceDO decides: a row that no longer
 * matches it runs nothing.
 */
export const appSchedule = sqliteTable(
  "app_schedule",
  {
    spaceId: text("space_id").notNull(),
    action: text("action").notNull(),
    /** JSON Schedule (src/platform/schedule.ts). */
    schedule: text("schedule").notNull(),
    /** Null: paused after too many failures in a row, until the owner publishes again. */
    nextRunAt: integer("next_run_at", { mode: "timestamp_ms" }),
    /** The planned time of the last run that finished, and when it did. */
    lastDueAt: integer("last_due_at", { mode: "timestamp_ms" }),
    lastRunAt: integer("last_run_at", { mode: "timestamp_ms" }),
    /** Why the last run failed; null when it worked. */
    lastError: text("last_error"),
    /** Failures in a row. */
    failures: integer("failures").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.action] }), index("app_schedule_next_idx").on(t.nextRunAt)],
);
