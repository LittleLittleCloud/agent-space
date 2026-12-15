import type { Env } from "../env";
import { BLOB_LIMITS } from "./blobs";

/** Days shown, today included. UTC, like code_usage and the daily limits. */
export const USAGE_DAYS = 30;

export type SpaceUsage = {
  spaceId: string;
  /** Over the last USAGE_DAYS days: user code run, how often it failed, requests it made, activity lines. */
  runs: number;
  /** Of the runs, those an app's schedule started. */
  scheduledRuns: number;
  failures: number;
  fetches: number;
  records: number;
  /** Now. */
  storageBytes: number;
};

export type Usage = {
  spaces: SpaceUsage[];
  /** Code runs of all these spaces, one entry per day, oldest first. */
  days: { day: string; runs: number }[];
  storageQuotaBytes: number;
};

const DAY_MS = 86_400_000;

/** What the spaces a user belongs to have used of the platform, or only `onlySpace` of them. Deleted spaces drop out with their membership. */
export async function usageForUser(env: Env, userId: string, now = Date.now(), onlySpace?: string): Promise<Usage> {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const since = today - (USAGE_DAYS - 1) * DAY_MS;
  const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

  // Joined on membership rather than a list of ids: D1 caps the parameters of one query.
  const [code, records, storage] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare("SELECT u.space_id, u.day, u.runs, u.scheduled_runs, u.failures, u.fetches FROM membership m JOIN code_usage u ON u.space_id = m.space_id WHERE m.user_id = ? AND u.day >= ?").bind(userId, dayOf(since)),
    env.DB.prepare("SELECT a.space_id, COUNT(*) AS n FROM membership m JOIN activity a ON a.space_id = m.space_id WHERE m.user_id = ? AND a.at >= ? GROUP BY a.space_id").bind(userId, since),
    env.DB.prepare("SELECT m.space_id, COALESCE((SELECT SUM(bytes) FROM blob b WHERE b.space_id = m.space_id), 0) AS n FROM membership m WHERE m.user_id = ?").bind(userId),
  ]);

  const spaces = new Map(
    storage!.results.filter((row) => !onlySpace || row.space_id === onlySpace).map((row) => [row.space_id as string, { spaceId: row.space_id as string, runs: 0, scheduledRuns: 0, failures: 0, fetches: 0, records: 0, storageBytes: Number(row.n) }]),
  );
  for (const row of records!.results) {
    const space = spaces.get(row.space_id as string);
    if (space) space.records = Number(row.n);
  }
  const days = new Map(Array.from({ length: USAGE_DAYS }, (_, i) => [dayOf(since + i * DAY_MS), 0]));
  for (const row of code!.results) {
    const day = row.day as string;
    const space = spaces.get(row.space_id as string);
    if (!space || !days.has(day)) continue;
    space.runs += Number(row.runs);
    space.scheduledRuns += Number(row.scheduled_runs);
    space.failures += Number(row.failures);
    space.fetches += Number(row.fetches);
    days.set(day, days.get(day)! + Number(row.runs));
  }
  return { spaces: [...spaces.values()], days: [...days].map(([day, runs]) => ({ day, runs })), storageQuotaBytes: BLOB_LIMITS.spaceQuotaBytes };
}
