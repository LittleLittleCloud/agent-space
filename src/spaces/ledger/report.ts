// Statistics: the report tool (also behind the web charts) and the daily summary reminder.

import * as z from "zod/v4";

import { parseSpaceTime } from "../../lib/time";
import { SpaceError } from "../../platform/errors";
import type { ReadContext, ReadTool, ReminderDue } from "../../platform/space-type";
import { type Account, Chart, memberNames, settingsOf, today } from "./core";
import { displayMoney, formatMinor } from "./money";
import { planningReminders } from "./planning";

type Filter = { tag?: string | undefined; createdBy?: string[] | undefined };

function filterSql(filter: Filter, binds: unknown[]): string {
  const where: string[] = [];
  if (filter.tag) {
    where.push("EXISTS (SELECT 1 FROM json_each(t.tags) WHERE value = ?)");
    binds.push(filter.tag.replace(/^[#＃]/, ""));
  }
  if (filter.createdBy) {
    where.push("t.created_by IN (SELECT value FROM json_each(?))");
    binds.push(JSON.stringify(filter.createdBy));
  }
  return where.length ? ` AND ${where.join(" AND ")}` : "";
}

/** Base-currency sums per account and month (YYYY-MM) for live transactions in a day range. */
async function monthlySums(ctx: ReadContext, from: string, to: string, filter: Filter = {}) {
  const binds: unknown[] = [ctx.space.id, from, to];
  const rows = await ctx.env.DB.prepare(
    `SELECT substr(t.date, 1, 7) AS month, l.account_id, SUM(l.base_amount) AS base FROM ledger_line l JOIN ledger_txn t ON t.id = l.txn_id
     WHERE l.space_id = ? AND t.deleted_at IS NULL AND t.date >= ? AND t.date <= ?${filterSql(filter, binds)}
     GROUP BY month, l.account_id`,
  )
    .bind(...binds)
    .all<{ month: string; account_id: string; base: number }>();
  return rows.results;
}

function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

const lastDay = (month: string) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
};

/** The ancestor of `account` at `depth` (0 = top level), or the account itself if shallower. */
function atDepth(chart: Chart, account: Account, depth: number): Account {
  const chain: Account[] = [];
  let current: Account | undefined = account;
  for (let i = 0; current && i < 20; i++) {
    chain.unshift(current);
    current = current.parentId ? chart.byId.get(current.parentId) : undefined;
  }
  return chain[Math.min(depth, chain.length - 1)]!;
}

const reportShape = {
  from: z.iso.date().optional().describe("First day of the period; defaults to the first of this month"),
  to: z.iso.date().optional().describe("Last day of the period; defaults to today"),
  depth: z.number().int().min(0).max(5).default(0).describe("Category level: 0 = top-level categories (餐饮), 1 = one level down (餐饮:午餐)"),
  months: z.number().int().min(1).max(36).default(12).describe("How many months of trend, ending with the period's last month"),
  tag: z.string().optional().describe("Only transactions with this tag"),
  recordedBy: z.string().optional().describe("Only what this member recorded (display name or user id)"),
};

export const report: ReadTool<typeof reportShape> = {
  kind: "read",
  name: "report",
  title: "Income and spending report",
  description:
    "Income and spending for a period (default: this month) by category with shares, monthly income/spending/net for the last N months, and month-end net worth. The same numbers as the web charts. Base currency; transfers between own accounts are not counted.",
  minRole: "viewer",
  input: reportShape,
  async run(ctx, input) {
    const to = input.to ?? today(ctx);
    const from = input.from ?? `${to.slice(0, 7)}-01`;
    if (from > to) throw new SpaceError("invalid_input", "from must not be after to.");
    const chart = await Chart.load(ctx);
    const base = settingsOf(ctx).baseCurrency;
    let createdBy: string[] | undefined;
    if (input.recordedBy) {
      const names = await memberNames(ctx);
      createdBy = [...names].filter(([id, name]) => id === input.recordedBy || name === input.recordedBy).map(([id]) => id);
      if (!createdBy.length) throw new SpaceError("invalid_input", `No member called "${input.recordedBy}" in this space.`);
    }
    const filter = { tag: input.tag, createdBy };

    // Categories over the period.
    const period = await monthlySums(ctx, from, to, filter);
    const byCategory = new Map<string, { account: Account; base: number }>();
    for (const row of period) {
      const account = chart.byId.get(row.account_id);
      if (!account || (account.type !== "expense" && account.type !== "income")) continue;
      const group = atDepth(chart, account, input.depth);
      const entry = byCategory.get(group.id) ?? { account: group, base: 0 };
      entry.base += row.base;
      byCategory.set(group.id, entry);
    }
    const list = (type: "expense" | "income") => {
      const sign = type === "expense" ? 1 : -1;
      const rows = [...byCategory.values()].filter((e) => e.account.type === type && e.base !== 0).map((e) => ({ ...e, value: sign * e.base }));
      const total = rows.reduce((n, r) => n + r.value, 0);
      return {
        total,
        rows: rows
          .sort((a, b) => b.value - a.value)
          .map((r) => ({ id: r.account.id, path: chart.path(r.account), name: r.account.name, amount: formatMinor(r.value, base), share: total ? Math.round((r.value / total) * 1000) / 10 : 0 })),
      };
    };
    const expenses = list("expense");
    const income = list("income");

    // Monthly trend and month-end net worth.
    const lastMonth = to.slice(0, 7);
    const firstMonth = addMonths(lastMonth, -(input.months - 1));
    const trendRows = await monthlySums(ctx, `${firstMonth}-01`, lastDay(lastMonth), filter);
    const opening = await ctx.env.DB.prepare(
      `SELECT COALESCE(SUM(l.base_amount), 0) AS base FROM ledger_line l JOIN ledger_txn t ON t.id = l.txn_id JOIN ledger_account a ON a.id = l.account_id
       WHERE l.space_id = ? AND t.deleted_at IS NULL AND t.date < ? AND a.type IN ('asset', 'liability')`,
    )
      .bind(ctx.space.id, `${firstMonth}-01`)
      .first<{ base: number }>();
    let worth = opening?.base ?? 0;
    const monthly = [];
    for (let i = 0; i < input.months; i++) {
      const month = addMonths(firstMonth, i);
      let inc = 0;
      let out = 0;
      let delta = 0;
      for (const row of trendRows) {
        if (row.month !== month) continue;
        const type = chart.byId.get(row.account_id)?.type;
        if (type === "income") inc -= row.base;
        else if (type === "expense") out += row.base;
        else if (type === "asset" || type === "liability") delta += row.base;
      }
      worth += delta;
      monthly.push({ month, income: formatMinor(inc, base), expenses: formatMinor(out, base), net: formatMinor(inc - out, base), netWorth: filter.tag || createdBy ? null : formatMinor(worth, base) });
    }

    return {
      period: { from, to },
      baseCurrency: base,
      totals: { income: formatMinor(income.total, base), expenses: formatMinor(expenses.total, base), net: formatMinor(income.total - expenses.total, base) },
      expenses: expenses.rows,
      income: income.rows,
      monthly,
      ...(filter.tag || createdBy ? { note: "netWorth is left out when filtering by tag or member" } : {}),
    };
  },
};

// ---------------------------------------------------------------------------
// Daily summary
// ---------------------------------------------------------------------------

export const LEDGER_REMINDER_KINDS = [
  { id: "daily", label: { "zh-CN": "每日汇总", en: "Daily summary" } },
  { id: "bill", label: { "zh-CN": "定期账单", en: "Recurring bills" } },
  { id: "budget", label: { "zh-CN": "预算提醒", en: "Budget alerts" } },
] as const;

const dailyText = {
  "zh-CN": {
    title: (spent: string) => `今日支出 ${spent}`,
    body: (n: number, top: string, income: string | null) => `今天记了 ${n} 笔${income ? `，收入 ${income}` : ""}${top ? `。最多：${top}` : ""}`,
    sep: "、",
  },
  en: {
    title: (spent: string) => `Spent today: ${spent}`,
    body: (n: number, top: string, income: string | null) => `${n} ${n === 1 ? "transaction" : "transactions"} today${income ? `, income ${income}` : ""}${top ? `. Most: ${top}` : ""}`,
    sep: ", ",
  },
};

/**
 * SpaceType.reminders: the evening push with the day's spending, at the
 * space's dailySummaryTime, only on days with something recorded.
 */
export async function ledgerReminders(ctx: ReadContext, window: { from: Date; to: Date }): Promise<ReminderDue[]> {
  return [...(await dailySummary(ctx, window)), ...(await planningReminders(ctx, window))];
}

async function dailySummary(ctx: ReadContext, window: { from: Date; to: Date }): Promise<ReminderDue[]> {
  const settings = settingsOf(ctx);
  if (!settings.dailySummary) return [];
  const day = today(ctx);
  const dueAt = parseSpaceTime(`${day}T${settings.dailySummaryTime}`, ctx.space.timezone);
  if (!dueAt || dueAt.getTime() <= window.from.getTime() || dueAt.getTime() > window.to.getTime()) return [];
  const rows = await ctx.env.DB.prepare(
    `SELECT l.account_id, SUM(l.base_amount) AS base, COUNT(DISTINCT t.id) AS n FROM ledger_line l JOIN ledger_txn t ON t.id = l.txn_id
     WHERE l.space_id = ? AND t.deleted_at IS NULL AND t.date = ? GROUP BY l.account_id`,
  )
    .bind(ctx.space.id, day)
    .all<{ account_id: string; base: number; n: number }>();
  const count = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM ledger_txn WHERE space_id = ? AND deleted_at IS NULL AND date = ? AND kind IN ('expense', 'income')")
    .bind(ctx.space.id, day)
    .first<{ n: number }>();
  if (!count?.n) return [];
  const chart = await Chart.load(ctx);
  const base = settings.baseCurrency;
  const byTop = new Map<string, number>();
  let spent = 0;
  let income = 0;
  for (const r of rows.results) {
    const account = chart.byId.get(r.account_id);
    if (account?.type === "expense") {
      spent += r.base;
      const top = atDepth(chart, account, 0);
      byTop.set(top.name, (byTop.get(top.name) ?? 0) + r.base);
    } else if (account?.type === "income") income -= r.base;
  }
  const tx = dailyText[ctx.space.locale];
  const top = [...byTop]
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, v]) => `${name} ${displayMoney(v, base)}`)
    .join(tx.sep);
  return [
    {
      key: `daily:${day}`,
      kind: "daily",
      dueAt,
      title: tx.title(displayMoney(spent, base)),
      body: tx.body(count.n, top, income > 0 ? displayMoney(income, base) : null),
      url: `/spaces/${ctx.space.id}/transactions`,
    },
  ];
}
