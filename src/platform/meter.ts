import type { Env } from "../env";

/**
 * Meters recorded in usage_meter, beside what code_usage records for each run.
 * Counts add up over the day; sizes keep the last value set that day.
 */
export const COUNT_METERS = ["state_writes", "image_transforms", "machine_calls"] as const;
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
