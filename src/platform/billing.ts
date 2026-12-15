import type { Env } from "../env";
import { utcDay } from "./meter";

/**
 * Usage billing, before payments: the ledger of what each owner's spaces used per UTC day
 * (owner_usage, written by the cron for closed days) and this month's bill from it.
 * Usage counts against the space's owner; members and their agents never pay. Nothing is charged yet.
 */

/** What the ledger holds per owner and day. */
export const LEDGER_METERS = ["runs", "run_ms", "app_days", "fetches", "state_writes", "image_transforms", "machine_calls", "storage_byte_days"] as const;
export type LedgerMeter = (typeof LEDGER_METERS)[number];
export type DayUsage = Record<LedgerMeter, number>;

/** The bill's lines, in the order shown. */
export const BILL_ITEMS = ["runs", "run_seconds", "app_days", "state_writes", "image_transforms", "storage", "fetches", "machine_calls"] as const;
export type BillItem = (typeof BILL_ITEMS)[number];

type Price = { free: number; usd: number; per: number } | null;

/**
 * Draft prices in USD (issue #121: about 3–5× what each costs us), with the free allowance per month.
 * null: recorded and shown, not charged. Set the real ones from production data before charging.
 */
export const PRICES: Record<BillItem, Price> = {
  runs: { free: 15_000, usd: 0.02, per: 1000 },
  run_seconds: { free: 5_000, usd: 0.01, per: 1000 },
  // Cloudflare bills a Dynamic Worker per id and day it runs, however often.
  app_days: { free: 31, usd: 0.005, per: 1 },
  state_writes: { free: 100_000, usd: 3, per: 1_000_000 },
  image_transforms: { free: 300, usd: 1.5, per: 1000 },
  // In GB-months: GB stored each day, over the days of the month.
  storage: { free: 1, usd: 0.05, per: 1 },
  fetches: null,
  machine_calls: null,
};

export const PRICES_ARE_DRAFT = true;

const DAY_MS = 86_400_000;
const GB = 1e9;
const MAX_ROLLUP_DAYS = 62;

const empty = (): DayUsage => Object.fromEntries(LEDGER_METERS.map((m) => [m, 0])) as DayUsage;
const nextDay = (day: string) => utcDay(Date.parse(`${day}T00:00:00Z`) + DAY_MS);
const monthStart = (day: string) => `${day.slice(0, 8)}01`;
const daysInMonth = (day: string) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).getUTCDate();

/**
 * One UTC day's usage per owner, from the raw tables: the owner is whoever owns the space now.
 * Storage is what is stored now, so it is right for the day being closed and for today.
 */
export async function usageOn(env: Env, day: string, ownerId?: string): Promise<Map<string, DayUsage>> {
  const owner = "JOIN membership m ON m.space_id = u.space_id AND m.role = 'owner'" + (ownerId ? " AND m.user_id = ?" : "");
  const args = (...rest: unknown[]) => (ownerId ? [ownerId, ...rest] : rest);
  const [code, counts, blobs, state] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(
      `SELECT m.user_id AS owner, SUM(u.runs) AS runs, SUM(u.duration_ms) AS run_ms, SUM(u.fetches) AS fetches, SUM(u.runs > 0) AS app_days
       FROM code_usage u ${owner} WHERE u.day = ? GROUP BY m.user_id`,
    ).bind(...args(day)),
    env.DB.prepare(
      `SELECT m.user_id AS owner, u.meter, SUM(u.quantity) AS n FROM usage_meter u ${owner}
       WHERE u.day = ? AND u.meter IN ('state_writes', 'image_transforms', 'machine_calls') GROUP BY m.user_id, u.meter`,
    ).bind(...args(day)),
    env.DB.prepare(`SELECT m.user_id AS owner, SUM(u.bytes) AS n FROM blob u ${owner} GROUP BY m.user_id`).bind(...args()),
    // An app's state as of its last change on or before the day.
    env.DB.prepare(
      `SELECT m.user_id AS owner, SUM(u.quantity) AS n FROM usage_meter u ${owner}
       WHERE u.meter = 'state_bytes' AND u.day = (SELECT MAX(day) FROM usage_meter WHERE space_id = u.space_id AND meter = 'state_bytes' AND day <= ?)
       GROUP BY m.user_id`,
    ).bind(...args(day)),
  ]);
  const byOwner = new Map<string, DayUsage>();
  const of = (id: unknown) => {
    const key = id as string;
    if (!byOwner.has(key)) byOwner.set(key, empty());
    return byOwner.get(key)!;
  };
  for (const row of code!.results) {
    const usage = of(row.owner);
    for (const meter of ["runs", "run_ms", "fetches", "app_days"] as const) usage[meter] += Number(row[meter] ?? 0);
  }
  for (const row of counts!.results) of(row.owner)[row.meter as LedgerMeter] += Number(row.n);
  for (const row of [...blobs!.results, ...state!.results]) of(row.owner).storage_byte_days += Number(row.n ?? 0);
  for (const [id, usage] of byOwner) if (LEDGER_METERS.every((m) => !usage[m])) byOwner.delete(id);
  return byOwner;
}

/**
 * Cron: writes every closed day not yet in the ledger, from the start of this month on the
 * first run. Safe to run again: a day is replaced whole, then marked done.
 */
export async function rollupUsage(env: Env, now = Date.now()) {
  const today = utcDay(now);
  const last = (await env.DB.prepare("SELECT MAX(day) AS day FROM usage_rollup").first<{ day: string | null }>())?.day;
  let day = last ? nextDay(last) : monthStart(today);
  for (let done = 0; day < today && done < MAX_ROLLUP_DAYS; done++, day = nextDay(day)) {
    const usage = await usageOn(env, day);
    const statements = [env.DB.prepare("DELETE FROM owner_usage WHERE day = ?").bind(day)];
    for (const [ownerId, meters] of usage) {
      const rows = LEDGER_METERS.filter((m) => meters[m]);
      statements.push(
        env.DB.prepare(`INSERT INTO owner_usage (owner_id, day, meter, quantity) VALUES ${rows.map(() => "(?, ?, ?, ?)").join(", ")}`).bind(...rows.flatMap((m) => [ownerId, day, m, meters[m]])),
      );
    }
    statements.push(env.DB.prepare("INSERT OR REPLACE INTO usage_rollup (day, rolled_at) VALUES (?, ?)").bind(day, now));
    await env.DB.batch(statements);
  }
}

export type BillLine = {
  item: BillItem;
  used: number;
  /** null: not charged. */
  free: number | null;
  billable: number;
  amountUsd: number;
};

export type Bill = {
  /** YYYY-MM, UTC. */
  month: string;
  /** Up to and including this UTC day. */
  through: string;
  lines: BillLine[];
  totalUsd: number;
  draft: boolean;
};

/** This month's usage by the spaces a user owns, and what it would cost at PRICES. Today counts as it stands. */
export async function monthBill(env: Env, ownerId: string, now = Date.now()): Promise<Bill> {
  const today = utcDay(now);
  const start = monthStart(today);
  const [ledger, rolled] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare("SELECT meter, SUM(quantity) AS n FROM owner_usage WHERE owner_id = ? AND day >= ? AND day < ? GROUP BY meter").bind(ownerId, start, today),
    env.DB.prepare("SELECT day FROM usage_rollup WHERE day >= ? AND day < ?").bind(start, today),
  ]);
  const total = empty();
  for (const row of ledger!.results) if (row.meter as LedgerMeter in total) total[row.meter as LedgerMeter] += Number(row.n);
  // Days the cron has not closed yet, today among them.
  const closed = new Set(rolled!.results.map((r) => r.day as string));
  for (let day = start; day <= today; day = nextDay(day)) {
    if (closed.has(day)) continue;
    const usage = (await usageOn(env, day, ownerId)).get(ownerId);
    if (usage) for (const meter of LEDGER_METERS) total[meter] += usage[meter];
  }

  const used: Record<BillItem, number> = {
    runs: total.runs,
    run_seconds: total.run_ms / 1000,
    app_days: total.app_days,
    state_writes: total.state_writes,
    image_transforms: total.image_transforms,
    storage: total.storage_byte_days / GB / daysInMonth(today),
    fetches: total.fetches,
    machine_calls: total.machine_calls,
  };
  const lines = BILL_ITEMS.map((item): BillLine => {
    const price = PRICES[item];
    if (!price) return { item, used: used[item], free: null, billable: 0, amountUsd: 0 };
    const billable = Math.max(0, used[item] - price.free);
    return { item, used: used[item], free: price.free, billable, amountUsd: (billable / price.per) * price.usd };
  });
  return { month: today.slice(0, 7), through: today, lines, totalUsd: lines.reduce((sum, l) => sum + l.amountUsd, 0), draft: PRICES_ARE_DRAFT };
}
