import type { Env } from "../env";
import { COUNT_METERS, utcDay } from "./meter";
import type { PlanView } from "./plans";

/**
 * Usage billing, before payments: the ledger of what each owner's spaces used per UTC day
 * (owner_usage, written by the cron for closed days) and this month's bill from it.
 * Usage counts against the space's owner; members and their agents never pay. There is no free
 * allowance each month: each owner gets STARTER_CREDIT_USD once at sign-up,
 * plus any credit_grant rows given to them. Nothing is charged yet.
 * A deployment that binds BILLING shows and spends the shared balance instead (shared-billing.ts);
 * what is recorded here goes on, so that it can go back to this.
 */

/** What the ledger holds per owner and day. */
export const LEDGER_METERS = ["runs", "run_ms", "fetches", ...COUNT_METERS, "storage_byte_days"] as const;
export type LedgerMeter = (typeof LEDGER_METERS)[number];
export type DayUsage = Record<LedgerMeter, number>;

/** The bill's lines, in the order shown. */
export const BILL_ITEMS = ["runs", "run_seconds", "code_versions", "state_writes", "image_transforms", "storage", "desktop_seconds", "fetches", "machine_calls", "machine_call_seconds", "machine_do_seconds", "machine_do_messages"] as const;
export type BillItem = (typeof BILL_ITEMS)[number];

export type Price = { usd: number; per: number } | null;

/** The usage_meter counts, as an SQL list (fixed names, not input). */
const COUNTED = COUNT_METERS.map((m) => `'${m}'`).join(", ");

/**
 * Draft prices in USD (issue #121: about 3–5× what each costs us). Every unit counts: there is no
 * monthly allowance, only credit grants (the starter credit among them). null: recorded and shown, not charged.
 * Set the real ones from production data before charging.
 */
export const PRICES: Record<BillItem, Price> = {
  runs: { usd: 0.02, per: 1000 },
  run_seconds: { usd: 0.01, per: 1000 },
  // Cloudflare bills a Dynamic Worker per version of its code and day, however often it runs.
  code_versions: { usd: 0.005, per: 1 },
  state_writes: { usd: 3, per: 1_000_000 },
  image_transforms: { usd: 1.5, per: 1000 },
  // In GB-months: GB stored each day, over the days of the month.
  storage: { usd: 0.05, per: 1 },
  // A remote desktop session keeps the machine's Durable Object awake and relays every frame: about $0.007 an hour.
  desktop_seconds: { usd: 0.008, per: 1000 },
  fetches: null,
  machine_calls: null,
  machine_call_seconds: null,
  machine_do_seconds: null,
  machine_do_messages: null,
};

/** What every owner gets once, to try things; usage is paid from it until it is gone. */
export const STARTER_CREDIT_USD = 2;

export type CreditGrant = { id: string; reason: string; amountUsd: number; at: number };

/** The credit a user was given, oldest first. */
export async function creditGrants(env: Env, userId: string): Promise<CreditGrant[]> {
  const { results } = await env.DB.prepare("SELECT id, reason, amount_cents, created_at FROM credit_grant WHERE user_id = ? ORDER BY created_at, id")
    .bind(userId)
    .all<{ id: string; reason: string; amount_cents: number; created_at: number }>();
  return results.map((r) => ({ id: r.id, reason: r.reason, amountUsd: r.amount_cents / 100, at: r.created_at }));
}

/**
 * Give a user credit. `id` makes it idempotent: the same id again is ignored (the starter credit
 * uses `starter:<user id>`). A negative amount takes credit back; rows are never changed.
 * Returns whether a row was written.
 */
export async function grantCredit(
  env: Env,
  grant: { userId: string; amountCents: number; reason: string; grantedBy: string; id?: string },
  now = Date.now(),
): Promise<boolean> {
  if (!Number.isInteger(grant.amountCents) || grant.amountCents === 0) throw new Error("amountCents must be a whole, non-zero number of cents");
  if (!grant.reason.trim()) throw new Error("reason is required");
  const result = await env.DB.prepare(
    "INSERT OR IGNORE INTO credit_grant (id, user_id, amount_cents, reason, granted_by, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(grant.id ?? crypto.randomUUID(), grant.userId, grant.amountCents, grant.reason.trim(), grant.grantedBy, now)
    .run();
  return result.meta.changes > 0;
}

/** The sign-up credit; safe to call again. */
export const grantStarterCredit = (env: Env, userId: string, now = Date.now()) =>
  grantCredit(env, { id: `starter:${userId}`, userId, amountCents: Math.round(STARTER_CREDIT_USD * 100), reason: "starter", grantedBy: "system" }, now);

export const PRICES_ARE_DRAFT = true;

const DAY_MS = 86_400_000;
const GB = 1e9;
const MAX_ROLLUP_DAYS = 62;

const empty = (): DayUsage => Object.fromEntries(LEDGER_METERS.map((m) => [m, 0])) as DayUsage;
export const nextDay = (day: string) => utcDay(Date.parse(`${day}T00:00:00Z`) + DAY_MS);
const monthStart = (day: string) => `${day.slice(0, 8)}01`;
export const daysInMonth = (day: string) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).getUTCDate();

/**
 * One UTC day's usage of every space that has an owner, from the raw tables: the owner is whoever owns
 * the space now. Storage is what is stored now, so it is right for the day being closed and for today.
 */
export async function spaceUsageOn(env: Env, day: string, ownerId?: string): Promise<Map<string, { ownerId: string; usage: DayUsage }>> {
  const owned = "JOIN membership m ON m.space_id = u.space_id AND m.role = 'owner'" + (ownerId ? " AND m.user_id = ?" : "");
  const args = (...rest: unknown[]) => (ownerId ? [ownerId, ...rest] : rest);
  const [spaces, code, counts, blobs, state] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(`SELECT space_id, user_id FROM membership WHERE role = 'owner'${ownerId ? " AND user_id = ?" : ""}`).bind(...args()),
    env.DB.prepare(`SELECT u.space_id, u.runs, u.duration_ms AS run_ms, u.fetches FROM code_usage u ${owned} WHERE u.day = ?`).bind(...args(day)),
    env.DB.prepare(`SELECT u.space_id, u.meter, u.quantity AS n FROM usage_meter u ${owned} WHERE u.day = ? AND u.meter IN (${COUNTED})`).bind(...args(day)),
    env.DB.prepare(`SELECT u.space_id, SUM(u.bytes) AS n FROM blob u ${owned} GROUP BY u.space_id`).bind(...args()),
    // An app's state as of its last change on or before the day.
    env.DB.prepare(
      `SELECT u.space_id, u.quantity AS n FROM usage_meter u ${owned}
       WHERE u.meter = 'state_bytes' AND u.day = (SELECT MAX(day) FROM usage_meter WHERE space_id = u.space_id AND meter = 'state_bytes' AND day <= ?)`,
    ).bind(...args(day)),
  ]);
  const bySpace = new Map(spaces!.results.map((r) => [r.space_id as string, { ownerId: r.user_id as string, usage: empty() }]));
  const add = (row: Record<string, unknown>, meter: LedgerMeter, n: unknown) => {
    const space = bySpace.get(row.space_id as string);
    if (space) space.usage[meter] += Number(n ?? 0);
  };
  for (const row of code!.results) for (const meter of ["runs", "run_ms", "fetches"] as const) add(row, meter, row[meter]);
  for (const row of counts!.results) add(row, row.meter as LedgerMeter, row.n);
  for (const row of [...blobs!.results, ...state!.results]) add(row, "storage_byte_days", row.n);
  return bySpace;
}

/** One UTC day's usage per owner: spaceUsageOn added up, without the owners who used nothing. */
export async function usageOn(env: Env, day: string, ownerId?: string): Promise<Map<string, DayUsage>> {
  const byOwner = new Map<string, DayUsage>();
  for (const { ownerId: owner, usage } of (await spaceUsageOn(env, day, ownerId)).values()) {
    if (LEDGER_METERS.every((m) => !usage[m])) continue;
    const total = byOwner.get(owner) ?? empty();
    for (const meter of LEDGER_METERS) total[meter] += usage[meter];
    byOwner.set(owner, total);
  }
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
  price: Price;
  amountUsd: number;
};

export type Bill = {
  /** YYYY-MM, UTC. */
  month: string;
  /** Up to and including this UTC day. */
  through: string;
  /** This month. */
  lines: BillLine[];
  totalUsd: number;
  /** This month's usage of other products, paid from the same credit. */
  otherProductsUsd: number;
  /** From the shared billing service, which hears of new usage about once an hour. */
  shared: boolean;
  /** Set once plans have started; the user's credit is then only what Pro spends after its allowance. */
  plan?: PlanView;
  /** All credit the owner was given (the starter credit and any other grants): everything their spaces used so far, this month included, is paid from it first. */
  credit: { grantedUsd: number; usedUsd: number; leftUsd: number; grants: CreditGrant[] };
  /** Usage beyond the credit, all months together: what a payment would have to cover. */
  owedUsd: number;
  draft: boolean;
};

/** One month's meters as bill lines at PRICES. */
function price(total: DayUsage, month: string): BillLine[] {
  const used: Record<BillItem, number> = {
    runs: total.runs,
    run_seconds: total.run_ms / 1000,
    code_versions: total.code_versions,
    state_writes: total.state_writes,
    image_transforms: total.image_transforms,
    storage: total.storage_byte_days / GB / daysInMonth(month),
    desktop_seconds: total.desktop_seconds,
    fetches: total.fetches,
    machine_calls: total.machine_calls,
    machine_call_seconds: total.machine_call_seconds,
    machine_do_seconds: total.machine_do_seconds,
    machine_do_messages: total.machine_do_messages,
  };
  return BILL_ITEMS.map((item) => {
    const p = PRICES[item];
    return { item, used: used[item], price: p, amountUsd: p ? (used[item] / p.per) * p.usd : 0 };
  });
}

const sumUsd = (lines: BillLine[]) => lines.reduce((sum, l) => sum + l.amountUsd, 0);

/** What the spaces a user owns used this month, those deleted since included. Today counts as it stands. */
export async function monthUsage(env: Env, ownerId: string, now = Date.now()): Promise<DayUsage> {
  const today = utcDay(now);
  const start = monthStart(today);
  const [ledger, rolled] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare("SELECT meter, SUM(quantity) AS n FROM owner_usage WHERE owner_id = ? AND day >= ? AND day < ? GROUP BY meter").bind(ownerId, start, today),
    env.DB.prepare("SELECT day FROM usage_rollup WHERE day >= ? AND day < ?").bind(start, today),
  ]);
  const total = empty();
  for (const row of ledger!.results) if ((row.meter as string) in total) total[row.meter as LedgerMeter] += Number(row.n);
  // Days the cron has not closed yet, today among them.
  const closed = new Set(rolled!.results.map((r) => r.day as string));
  for (let day = start; day <= today; day = nextDay(day)) {
    if (closed.has(day)) continue;
    const usage = (await usageOn(env, day, ownerId)).get(ownerId);
    if (usage) for (const meter of LEDGER_METERS) total[meter] += usage[meter];
  }
  return total;
}

/**
 * This month's usage by the spaces a user owns, what it costs at PRICES, and how much of the
 * starter credit all months so far used up. Today counts as it stands.
 */
export async function monthBill(env: Env, ownerId: string, now = Date.now()): Promise<Bill> {
  const today = utcDay(now);
  const start = monthStart(today);
  const grantsPromise = creditGrants(env, ownerId);
  const [current, earlier] = await Promise.all([
    monthUsage(env, ownerId, now),
    env.DB.prepare("SELECT substr(day, 1, 7) AS month, meter, SUM(quantity) AS n FROM owner_usage WHERE owner_id = ? AND day < ? GROUP BY month, meter").bind(ownerId, start).all<Record<string, unknown>>(),
  ]);
  const months = new Map<string, DayUsage>([[today.slice(0, 7), current]]);
  for (const row of earlier.results) {
    const month = row.month as string;
    if (!months.has(month)) months.set(month, empty());
    if ((row.meter as string) in months.get(month)!) months.get(month)![row.meter as LedgerMeter] += Number(row.n);
  }

  const lines = price(current, start);
  const allTimeUsd = [...months].reduce((sum, [month, total]) => sum + (month === today.slice(0, 7) ? sumUsd(lines) : sumUsd(price(total, `${month}-01`))), 0);
  const grants = await grantsPromise;
  const grantedUsd = Math.max(0, grants.reduce((sum, g) => sum + g.amountUsd, 0));
  const usedUsd = Math.min(grantedUsd, allTimeUsd);
  return {
    month: today.slice(0, 7),
    through: today,
    lines,
    totalUsd: sumUsd(lines),
    otherProductsUsd: 0,
    shared: false,
    credit: { grantedUsd, usedUsd, leftUsd: grantedUsd - usedUsd, grants },
    owedUsd: Math.max(0, allTimeUsd - grantedUsd),
    draft: PRICES_ARE_DRAFT,
  };
}

export type SpaceBill = { spaceId: string; lines: BillLine[]; totalUsd: number };

/**
 * This month's usage of each space the user owns now, priced like monthBill, from the raw
 * per-space tables (the ledger is per owner). Storage counts each day of the month so far at
 * the space's file size now plus its app state as of that day. Spaces deleted this month are
 * not here: their usage stays in the owner's bill only.
 */
export async function spaceBills(env: Env, ownerId: string, now = Date.now()): Promise<Map<string, SpaceBill>> {
  const today = utcDay(now);
  const start = monthStart(today);
  const owned = "JOIN membership m ON m.space_id = u.space_id AND m.role = 'owner' AND m.user_id = ?";
  const [spaces, code, counts, blobs, state] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare("SELECT space_id FROM membership WHERE user_id = ? AND role = 'owner'").bind(ownerId),
    env.DB.prepare(
      `SELECT u.space_id, SUM(u.runs) AS runs, SUM(u.duration_ms) AS run_ms, SUM(u.fetches) AS fetches
       FROM code_usage u ${owned} WHERE u.day >= ? AND u.day <= ? GROUP BY u.space_id`,
    ).bind(ownerId, start, today),
    env.DB.prepare(
      `SELECT u.space_id, u.meter, SUM(u.quantity) AS n FROM usage_meter u ${owned}
       WHERE u.day >= ? AND u.day <= ? AND u.meter IN (${COUNTED}) GROUP BY u.space_id, u.meter`,
    ).bind(ownerId, start, today),
    env.DB.prepare(`SELECT u.space_id, SUM(u.bytes) AS n FROM blob u ${owned} GROUP BY u.space_id`).bind(ownerId),
    // Each change this month, and the last one before it.
    env.DB.prepare(
      `SELECT u.space_id, u.day, u.quantity AS n FROM usage_meter u ${owned}
       WHERE u.meter = 'state_bytes' AND u.day <= ? AND u.day >= COALESCE((SELECT MAX(day) FROM usage_meter WHERE space_id = u.space_id AND meter = 'state_bytes' AND day < ?), ?)
       ORDER BY u.space_id, u.day`,
    ).bind(ownerId, today, start, start),
  ]);
  const totals = new Map(spaces!.results.map((r) => [r.space_id as string, empty()]));
  for (const row of code!.results) {
    const total = totals.get(row.space_id as string);
    if (total) for (const meter of ["runs", "run_ms", "fetches"] as const) total[meter] += Number(row[meter] ?? 0);
  }
  for (const row of counts!.results) {
    const total = totals.get(row.space_id as string);
    if (total) total[row.meter as LedgerMeter] += Number(row.n);
  }
  const days: string[] = [];
  for (let day = start; day <= today; day = nextDay(day)) days.push(day);
  for (const row of blobs!.results) {
    const total = totals.get(row.space_id as string);
    if (total) total.storage_byte_days += Number(row.n ?? 0) * days.length;
  }
  const changes = new Map<string, { day: string; bytes: number }[]>();
  for (const row of state!.results) {
    const id = row.space_id as string;
    if (!changes.has(id)) changes.set(id, []);
    changes.get(id)!.push({ day: row.day as string, bytes: Number(row.n) });
  }
  for (const [id, list] of changes) {
    const total = totals.get(id);
    if (!total) continue;
    let i = -1;
    for (const day of days) {
      while (i + 1 < list.length && list[i + 1]!.day <= day) i++;
      if (i >= 0) total.storage_byte_days += list[i]!.bytes;
    }
  }
  return new Map(
    [...totals].map(([spaceId, total]) => {
      const lines = price(total, start);
      return [spaceId, { spaceId, lines, totalUsd: sumUsd(lines) }];
    }),
  );
}

/**
 * Whether the owner of a space still has credit left, for usage that stops when it is gone.
 * A space without an owner is never stopped, and neither is anyone while billing cannot be reached.
 */
export async function ownerHasCredit(env: Env, spaceId: string, now = Date.now()): Promise<boolean> {
  const owner = await env.DB.prepare("SELECT user_id FROM membership WHERE space_id = ? AND role = 'owner'").bind(spaceId).first<{ user_id: string }>();
  if (!owner) return true;
  if (env.BILLING) {
    try {
      return (await env.BILLING.getBalance(owner.user_id)).available > 0;
    } catch (error) {
      console.error("no balance from billing; letting the app run", error);
      return true;
    }
  }
  return (await monthBill(env, owner.user_id, now)).credit.leftUsd > 0;
}
