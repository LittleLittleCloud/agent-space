import * as z from "zod/v4";

import { formatSpaceTime, parseSpaceTime } from "../lib/time";

/** When an app's action runs by itself. Times are found by the cron sweep, so a run starts up to 5 minutes late. */
export const SCHEDULE_LIMITS = { perApp: 5, minMinutes: 15, maxMinutes: 1440 } as const;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** `daily`: HH:MM on the space's clock. `everyMinutes`: counted from 00:00 UTC on 1970-01-01, so 60 means on the hour. */
export type Schedule = { daily: string } | { everyMinutes: number };

export const scheduleInput: z.ZodType<Schedule> = z.union(
  [
    z.strictObject({ daily: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }),
    z.strictObject({ everyMinutes: z.number().int().multipleOf(5).min(SCHEDULE_LIMITS.minMinutes).max(SCHEDULE_LIMITS.maxMinutes) }),
  ],
  { error: `use { daily: "21:00" } or { everyMinutes: n }, n a multiple of 5 from ${SCHEDULE_LIMITS.minMinutes} to ${SCHEDULE_LIMITS.maxMinutes}` },
);

/** The daily time on the local day `offset` days from the one `at` falls on. */
function dailyAt(time: string, timeZone: string, at: Date, offset: number): Date {
  const today = formatSpaceTime(at, timeZone).slice(0, 10);
  const day = new Date(Date.parse(`${today}T00:00:00Z`) + offset * DAY).toISOString().slice(0, 10);
  return parseSpaceTime(`${day}T${time}`, timeZone)!;
}

/** The first time after `after`. */
export function nextRun(schedule: Schedule, timeZone: string, after: Date): Date {
  if ("everyMinutes" in schedule) {
    const step = schedule.everyMinutes * MINUTE;
    return new Date((Math.floor(after.getTime() / step) + 1) * step);
  }
  for (let offset = 0; ; offset++) {
    const at = dailyAt(schedule.daily, timeZone, after, offset);
    if (at.getTime() > after.getTime()) return at;
  }
}

/** The latest time at or before `now`: after an outage only this one runs, not every one that was missed. */
export function latestRun(schedule: Schedule, timeZone: string, now: Date): Date {
  if ("everyMinutes" in schedule) {
    const step = schedule.everyMinutes * MINUTE;
    return new Date(Math.floor(now.getTime() / step) * step);
  }
  for (let offset = 0; ; offset--) {
    const at = dailyAt(schedule.daily, timeZone, now, offset);
    if (at.getTime() <= now.getTime()) return at;
  }
}
