import type { Env, NotifyMessage } from "../../env";
import type { Locale } from "../../i18n";
import type { CodeHandler } from "../../platform/code-runner";
import { latestRun, nextRun, type Schedule } from "../../platform/schedule";
import type { SpaceRecord } from "../../platform/space-type";
import { addReminder } from "../../push/outbox";
import { appStub } from "./stub";
import { appText } from "./text";

/** Schedules started per cron run; the longest overdue go first. */
const SWEEP_BATCH = 500;
/** Failures in a row after which a schedule stops until the owner publishes again. */
export const MAX_FAILURES = 5;
/** The reminder kind of everything a schedule pushes; members can turn it off. */
export const REMINDER_KIND = "scheduled";

type Row = { space_id: string; action: string; schedule: string; next_run_at: number | null; last_run_at: number | null; last_error: string | null };

/** After a publish: one row per scheduled action. An unchanged schedule keeps its time; a paused one starts again. */
export async function syncSchedules(env: Env, space: Pick<SpaceRecord, "id" | "timezone">, actions: CodeHandler[], now: Date) {
  const scheduled = actions.filter((a) => a.schedule);
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM app_schedule WHERE space_id = ? AND action NOT IN (SELECT value FROM json_each(?))`).bind(space.id, JSON.stringify(scheduled.map((a) => a.name))),
    ...scheduled.map((a) =>
      env.DB.prepare(
        `INSERT INTO app_schedule (space_id, action, schedule, next_run_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (space_id, action) DO UPDATE SET
           next_run_at = CASE WHEN schedule = excluded.schedule THEN COALESCE(next_run_at, excluded.next_run_at) ELSE excluded.next_run_at END,
           schedule = excluded.schedule, failures = 0`,
      ).bind(space.id, a.name, JSON.stringify(a.schedule), nextRun(a.schedule!, space.timezone, now).getTime()),
    ),
  ]);
}

/** The space's clock changed: "daily at 21:00" now means another moment. Paused schedules stay paused. */
export async function rescheduleSpace(env: Env, space: Pick<SpaceRecord, "id" | "timezone">, now = new Date()) {
  const rows = await env.DB.prepare("SELECT action, schedule FROM app_schedule WHERE space_id = ? AND next_run_at IS NOT NULL").bind(space.id).all<Pick<Row, "action" | "schedule">>();
  if (!rows.results.length) return;
  await env.DB.batch(
    rows.results.map((row) =>
      env.DB.prepare("UPDATE app_schedule SET next_run_at = ? WHERE space_id = ? AND action = ? AND next_run_at IS NOT NULL").bind(
        nextRun(JSON.parse(row.schedule) as Schedule, space.timezone, now).getTime(), space.id, row.action,
      ),
    ),
  );
}

export type ScheduleStatus = { nextRunAt: Date | null; lastRunAt: Date | null; lastError: string | null };

export async function scheduleStatuses(env: Env, spaceId: string): Promise<Map<string, ScheduleStatus>> {
  const rows = await env.DB.prepare("SELECT * FROM app_schedule WHERE space_id = ?").bind(spaceId).all<Row>();
  const date = (ms: number | null) => (ms === null ? null : new Date(ms));
  return new Map(rows.results.map((r) => [r.action, { nextRunAt: date(r.next_run_at), lastRunAt: date(r.last_run_at), lastError: r.last_error }]));
}

/**
 * Cron: queues every action whose time has come. It never runs one itself, so
 * a slow app cannot hold up the sweep. The message goes out before the row
 * moves on: a crash in between sends it twice, and AppSpaceDO runs it once.
 */
export async function sweepSchedules(env: Env, now = new Date()) {
  const due = await env.DB.prepare(
    `SELECT a.*, s.timezone FROM app_schedule a JOIN space s ON s.id = a.space_id WHERE a.next_run_at <= ? ORDER BY a.next_run_at LIMIT ?`,
  )
    .bind(now.getTime(), SWEEP_BATCH)
    .all<Row & { next_run_at: number; timezone: string }>();
  let queued = 0;
  for (const row of due.results) {
    try {
      const schedule = JSON.parse(row.schedule) as Schedule;
      const dueAt = Math.max(row.next_run_at, latestRun(schedule, row.timezone, now).getTime());
      await env.NOTIFY_QUEUE.send({ kind: "app_run", spaceId: row.space_id, action: row.action, schedule, dueAt });
      await env.DB.prepare("UPDATE app_schedule SET next_run_at = ? WHERE space_id = ? AND action = ? AND next_run_at = ?")
        .bind(nextRun(schedule, row.timezone, now).getTime(), row.space_id, row.action, row.next_run_at)
        .run();
      queued++;
    } catch (error) {
      // One broken row must not stop the others; it is still due at the next sweep.
      console.error("app schedule not queued", row.space_id, row.action, error);
    }
  }
  return { queued };
}

/**
 * Queue consumer: runs one scheduled action and records how it went. Safe to
 * repeat: AppSpaceDO returns the same outcome for the same planned time, and
 * everything written here happens once per planned time.
 */
export async function runSchedule(env: Env, message: Extract<NotifyMessage, { kind: "app_run" }>) {
  const { spaceId, action, dueAt } = message;
  const space = await env.DB.prepare("SELECT name, timezone, locale FROM space WHERE id = ? AND type = 'app'").bind(spaceId).first<{ name: string; timezone: string; locale: Locale }>();
  if (!space) return;
  const outcome = await appStub(env, spaceId).runScheduled(spaceId, action, message.schedule, dueAt, space.timezone);
  // The owner changed or removed the schedule since it was queued.
  if (!outcome) return;

  const now = new Date();
  const remind = (key: string, title: string, body: string) =>
    addReminder(env, spaceId, { key, kind: REMINDER_KIND, dueAt: new Date(dueAt), title, body, url: `/spaces/${spaceId}` }, now);
  if (outcome.notice) await remind(`scheduled:${action}:${dueAt}`, outcome.notice.title, outcome.notice.body);

  // Running out of the day's quota or of the owner's credit is not the action's fault and ends by itself.
  const counts = outcome.error !== null && outcome.error.code !== "rate_limited" && outcome.error.code !== "credit_exhausted" ? 1 : 0;
  const row = await env.DB.prepare(
    `UPDATE app_schedule SET last_due_at = ?1, last_run_at = ?2, last_error = ?3,
       failures = CASE WHEN ?3 IS NULL THEN 0 ELSE failures + ?4 END,
       next_run_at = CASE WHEN ?3 IS NOT NULL AND failures + ?4 >= ?5 THEN NULL ELSE next_run_at END
     WHERE space_id = ?6 AND action = ?7 AND (last_due_at IS NULL OR last_due_at < ?1) RETURNING next_run_at`,
  )
    .bind(dueAt, now.getTime(), outcome.error?.message ?? null, counts, MAX_FAILURES, spaceId, action)
    .first<{ next_run_at: number | null }>();
  if (row && row.next_run_at === null) {
    await remind(`paused:${action}:${dueAt}`, space.name, appText[space.locale].paused(action));
  }
}
