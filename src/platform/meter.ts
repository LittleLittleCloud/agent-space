import type { Env } from "../env";

/**
 * Meters recorded in usage_meter, beside what code_usage records for each run.
 * Counts add up over the day; sizes keep the last value set that day.
 */
/**
 * publishes: times actions.js was published, those that failed their check included. For the plan's limit; not billed.
 * code_versions: different versions of an app's code that were loaded that day, a publish that failed its check included.
 * machine_calls: what the site passed on to computers. machine_call_seconds: how long it waited for their answers.
 * desktop_seconds: remote desktop sessions, from the viewer connecting to it closing. machine_do_seconds and
 * machine_do_messages: what a machine's Durable Object itself used (awake time while a desktop session is open,
 * WebSocket messages it received), recorded to check desktop_seconds' price against.
 */
export const COUNT_METERS = ["publishes", "code_versions", "state_writes", "image_transforms", "machine_calls", "machine_call_seconds", "desktop_seconds", "machine_do_seconds", "machine_do_messages"] as const;
export const SIZE_METERS = ["state_bytes"] as const;
export type CountMeter = (typeof COUNT_METERS)[number];
export type SizeMeter = (typeof SIZE_METERS)[number];

export const utcDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);

const ADD = "INSERT INTO usage_meter (space_id, day, meter, quantity) VALUES (?, ?, ?, ?) ON CONFLICT (space_id, day, meter) DO UPDATE SET quantity = quantity + excluded.quantity";
const SET = "INSERT INTO usage_meter (space_id, day, meter, quantity) VALUES (?, ?, ?, ?) ON CONFLICT (space_id, day, meter) DO UPDATE SET quantity = excluded.quantity";

/**
 * Records usage of one space today, in one write. Never throws: losing a count must not
 * fail what already happened.
 */
export async function recordMeters(env: Env, spaceId: string, values: { add?: Partial<Record<CountMeter, number>>; set?: Partial<Record<SizeMeter, number>> }) {
  const day = utcDay();
  const statements = [
    ...Object.entries(values.add ?? {}).filter(([, n]) => n).map(([meter, n]) => env.DB.prepare(ADD).bind(spaceId, day, meter, Math.round(n!))),
    ...Object.entries(values.set ?? {}).filter(([, n]) => n !== undefined).map(([meter, n]) => env.DB.prepare(SET).bind(spaceId, day, meter, Math.round(n!))),
  ];
  if (!statements.length) return;
  try {
    await env.DB.batch(statements);
  } catch (error) {
    console.error("usage not recorded", spaceId, values, error);
  }
}
