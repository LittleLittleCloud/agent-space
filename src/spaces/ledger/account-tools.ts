import * as z from "zod/v4";

import type { Env } from "../../env";
import type { Locale } from "../../i18n";
import { SpaceError } from "../../platform/errors";
import { hasRole } from "../../platform/roles";
import type { ReadContext, ReadTool, SpaceRecord, ToolContext, WritePlan, WriteTool } from "../../platform/space-type";
import { type Account, Chart, normalSign, settingsOf, t, today, TYPE_LABELS } from "./core";
import { buildLines, decimal, insertAccount, insertLines, insertTxn, newTxn, type Entry } from "./entries";
import { convert, displayMoney, formatMinor, parseAmount } from "./money";
import { ACCOUNT_TYPES, type AccountType } from "./schema";
import { currencyCode, ledgerSettings } from "./settings";

export const ACCOUNT_ENTITY = "ledger_account";

// ---------------------------------------------------------------------------
// Starter chart
// ---------------------------------------------------------------------------

const STARTER: Record<Locale, Record<AccountType, string[]>> = {
  "zh-CN": {
    asset: ["现金", "银行卡", "微信", "支付宝"],
    liability: ["信用卡"],
    income: ["工资", "其他收入"],
    expense: ["餐饮", "食品", "日用", "交通", "居住", "娱乐", "医疗", "教育", "其他支出"],
    equity: ["期初余额"],
  },
  en: {
    asset: ["Cash", "Bank account", "WeChat Pay", "Alipay"],
    liability: ["Credit card"],
    income: ["Salary", "Other income"],
    expense: ["Dining", "Groceries", "Household", "Transport", "Housing", "Entertainment", "Medical", "Education", "Other expenses"],
    equity: ["Opening balances"],
  },
};

/** SpaceType.initSpaceData: the starter chart of accounts, in the space's language. */
export function initLedger(env: Env, space: SpaceRecord, createdBy: string): D1PreparedStatement[] {
  const { baseCurrency } = ledgerSettings.parse(space.settings);
  const now = Date.now();
  return ACCOUNT_TYPES.flatMap((type) =>
    STARTER[space.locale][type].map((name, sort) =>
      insertAccount(env, { id: crypto.randomUUID(), spaceId: space.id, parentId: null, type, name, currency: baseCurrency, sort, note: null, archivedAt: null, createdBy, createdAt: now, updatedAt: null }),
    ),
  );
}

// ---------------------------------------------------------------------------
// Balances
// ---------------------------------------------------------------------------

type Sums = Map<string, { amount: number; base: number }>;

/** Per-account sums of live lines, optionally within a day range. */
export async function accountSums(ctx: ReadContext, range: { from?: string; to?: string } = {}): Promise<Sums> {
  const where = ["l.space_id = ?", "t.deleted_at IS NULL"];
  const binds: unknown[] = [ctx.space.id];
  if (range.from) where.push("t.date >= ?") && binds.push(range.from);
  if (range.to) where.push("t.date <= ?") && binds.push(range.to);
  const rows = await ctx.env.DB.prepare(
    `SELECT l.account_id, SUM(l.amount) AS amount, SUM(l.base_amount) AS base FROM ledger_line l JOIN ledger_txn t ON t.id = l.txn_id
     WHERE ${where.join(" AND ")} GROUP BY l.account_id`,
  )
    .bind(...binds)
    .all<{ account_id: string; amount: number; base: number }>();
  return new Map(rows.results.map((r) => [r.account_id, { amount: r.amount, base: r.base }]));
}

/** Depth-first rows of the chart, each with its balance including sub-accounts. */
function presentChart(ctx: ReadContext, chart: Chart, sums: Sums, options: { includeArchived: boolean; types?: readonly AccountType[] }) {
  const base = settingsOf(ctx).baseCurrency;
  const rows: Record<string, unknown>[] = [];
  const visit = (parentId: string | null, type: AccountType, depth: number) => {
    const children = chart.accounts.filter((a) => a.parentId === parentId && a.type === type).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
    for (const account of children) {
      if (account.archivedAt !== null && !options.includeArchived) continue;
      const ids = chart.subtree(account.id);
      let baseTotal = 0;
      let own = 0;
      for (const id of ids) {
        const s = sums.get(id);
        if (!s) continue;
        baseTotal += s.base;
        if (chart.get(id).currency === account.currency) own += s.amount;
      }
      const sign = normalSign(type);
      const holds = type === "asset" || type === "liability";
      rows.push({
        id: account.id,
        path: chart.path(account),
        name: account.name,
        type,
        depth,
        parentId: account.parentId,
        currency: holds ? account.currency : base,
        balance: formatMinor(sign * (holds ? own : baseTotal), holds ? account.currency : base),
        ...(holds && account.currency !== base ? { baseBalance: formatMinor(sign * baseTotal, base) } : {}),
        archived: account.archivedAt !== null,
        note: account.note,
      });
      visit(account.id, type, depth + 1);
    }
  };
  for (const type of options.types ?? ACCOUNT_TYPES) visit(null, type, 0);
  return rows;
}

function typeTotal(chart: Chart, sums: Sums, type: AccountType): number {
  let total = 0;
  for (const a of chart.accounts) if (a.type === type) total += sums.get(a.id)?.base ?? 0;
  return total;
}

export const listAccounts: ReadTool<{ includeArchived: z.ZodDefault<z.ZodBoolean> }> = {
  kind: "read",
  name: "list_accounts",
  title: "List accounts",
  description: "The chart of accounts as a depth-first list (path, type, currency) with current balances, sub-accounts included. Balances are shown the way people expect: assets, debts, income and spending all positive.",
  minRole: "viewer",
  input: { includeArchived: z.boolean().default(false) },
  async run(ctx, input) {
    const chart = await Chart.load(ctx);
    return { baseCurrency: settingsOf(ctx).baseCurrency, accounts: presentChart(ctx, chart, await accountSums(ctx), { includeArchived: input.includeArchived }) };
  },
};

const balancesShape = {
  asOf: z.iso.date().optional().describe("Balances at the end of this day; defaults to today"),
  from: z.iso.date().optional().describe("Start of the period for income and expense totals; defaults to the first of asOf's month"),
};

export const getBalances: ReadTool<typeof balancesShape> = {
  kind: "read",
  name: "get_balances",
  title: "Balances and net worth",
  description: "Asset and liability balances at the end of a day with net worth, plus income and spending per category over a period (default: this month).",
  minRole: "viewer",
  input: balancesShape,
  async run(ctx, input) {
    const asOf = input.asOf ?? today(ctx);
    const from = input.from ?? `${asOf.slice(0, 7)}-01`;
    if (from > asOf) throw new SpaceError("invalid_input", "from must not be after asOf.");
    const chart = await Chart.load(ctx);
    const base = settingsOf(ctx).baseCurrency;
    const stock = await accountSums(ctx, { to: asOf });
    const flow = await accountSums(ctx, { from, to: asOf });
    const assets = typeTotal(chart, stock, "asset");
    const liabilities = -typeTotal(chart, stock, "liability");
    const income = -typeTotal(chart, flow, "income");
    const expenses = typeTotal(chart, flow, "expense");
    return {
      asOf,
      period: { from, to: asOf },
      baseCurrency: base,
      totals: {
        assets: formatMinor(assets, base),
        liabilities: formatMinor(liabilities, base),
        netWorth: formatMinor(assets - liabilities, base),
        income: formatMinor(income, base),
        expenses: formatMinor(expenses, base),
        net: formatMinor(income - expenses, base),
      },
      accounts: presentChart(ctx, chart, stock, { includeArchived: false, types: ["asset", "liability"] }),
      categories: presentChart(ctx, chart, flow, { includeArchived: false, types: ["income", "expense"] }),
    };
  },
};

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

const accountName = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .refine((v) => !/[:：/]/.test(v), "Names can't contain : or /");

function assertUniqueName(chart: Chart, account: Pick<Account, "id" | "type" | "parentId" | "name">) {
  const clash = chart.accounts.find((a) => a.id !== account.id && a.type === account.type && a.parentId === account.parentId && a.name.toLowerCase() === account.name.toLowerCase());
  if (clash) throw new SpaceError("conflict", `${chart.path(clash)} already exists.`, { accountId: clash.id });
}

export function presentAccount(chart: Chart, a: Account) {
  return { id: a.id, path: chart.path(a), name: a.name, type: a.type, currency: a.currency, parentId: a.parentId, archived: a.archivedAt !== null, note: a.note };
}

const createShape = {
  name: accountName.describe("The account's own name, e.g. 招行 (no path separators)"),
  type: z.enum(ACCOUNT_TYPES).optional().describe("asset / liability / income / expense / equity; defaults to the parent's type"),
  parent: z.string().optional().describe("Parent account (id, path or unique name), e.g. 负债:信用卡 for a card under it"),
  currency: currencyCode.optional().describe("Assets and liabilities only; defaults to the base currency"),
  openingBalance: decimal("Assets and liabilities only: what it holds (or owes) today, positive").optional(),
  openingDate: z.iso.date().optional().describe("Day of the opening balance; defaults to today"),
  openingRate: z.number().positive().optional().describe("Foreign currency only: base-currency units per unit, for the opening balance"),
  note: z.string().trim().max(200).optional(),
};

export const createAccount: WriteTool<typeof createShape> = {
  kind: "write",
  name: "create_account",
  title: "Create an account",
  description: "Add an account or category to the chart, optionally under a parent and, for assets and liabilities, with an opening balance (booked against 权益:期初余额).",
  minRole: "member",
  input: createShape,
  async plan(ctx, input) {
    const chart = await Chart.load(ctx);
    const base = settingsOf(ctx).baseCurrency;
    const parent = input.parent ? chart.resolve(input.parent, { field: "parent" }) : null;
    const type = input.type ?? parent?.type;
    if (!type) throw new SpaceError("invalid_input", "Pass type (asset, liability, income, expense or equity) or a parent.");
    if (parent && parent.type !== type) throw new SpaceError("invalid_input", `parent ${chart.path(parent)} is ${parent.type}; a child has its parent's type.`);
    const holds = type === "asset" || type === "liability";
    if (!holds && (input.currency || input.openingBalance)) throw new SpaceError("invalid_input", "Only assets and liabilities have a currency and an opening balance.");
    const account: Account = {
      id: crypto.randomUUID(),
      spaceId: ctx.space.id,
      parentId: parent?.id ?? null,
      type,
      name: input.name,
      currency: holds ? (input.currency ?? parent?.currency ?? base) : base,
      sort: chart.accounts.filter((a) => a.type === type && a.parentId === (parent?.id ?? null)).length,
      note: input.note ?? null,
      archivedAt: null,
      createdBy: ctx.actor.userId,
      createdAt: ctx.now.getTime(),
      updatedAt: null,
    };
    assertUniqueName(chart, account);
    chart.accounts.push(account);
    chart.byId.set(account.id, account);
    const statements = [insertAccount(ctx.env, account)];
    let opening: Entry | null = null;
    let openingMoney: string | null = null;
    if (input.openingBalance !== undefined) {
      const amount = parseAmount(input.openingBalance, account.currency, "openingBalance", { allowZero: true });
      if (amount !== 0) {
        const equityName = STARTER[ctx.space.locale].equity[0]!;
        let equity = chart.accounts.find((a) => a.type === "equity" && a.parentId === null && a.name === equityName && a.archivedAt === null);
        if (!equity) {
          equity = { ...account, id: crypto.randomUUID(), parentId: null, type: "equity", name: equityName, currency: base, note: null, sort: 0 };
          chart.accounts.push(equity);
          chart.byId.set(equity.id, equity);
          statements.push(insertAccount(ctx.env, equity));
        }
        const signed = type === "asset" ? amount : -amount;
        let equityAmount = -signed;
        if (account.currency !== base) {
          if (input.openingRate === undefined) {
            throw new SpaceError("invalid_input", `${account.currency} is not the base currency (${base}): pass openingRate.`, { reason: "rate_required" });
          }
          equityAmount = -convert(signed, account.currency, base, input.openingRate);
        }
        const built = buildLines(ctx, chart, {
          kind: "opening",
          lines: [
            { account, amount: signed, currency: account.currency, memo: null, ...(input.openingRate === undefined ? {} : { rate: input.openingRate }) },
            { account: equity, amount: equityAmount, currency: base, memo: null },
          ],
        });
        openingMoney = displayMoney(amount, account.currency);
        const txn = newTxn(ctx, "opening", { date: input.openingDate ?? today(ctx), description: chart.path(account) });
        opening = { txn, lines: built.lines };
        statements.push(...built.extra, insertTxn(ctx.env, txn), insertLines(ctx.env, ctx.space.id, [{ txnId: txn.id, lines: built.lines }]));
      }
    }
    return {
      statements,
      result: { account: presentAccount(chart, account), ...(opening ? { openingTransactionId: opening.txn.id, openingBalance: input.openingBalance } : {}) },
      activity: {
        entityType: ACCOUNT_ENTITY,
        entityId: account.id,
        action: "create",
        summary: t(ctx).accountCreated(ctx.actor.displayName, chart.path(account)) + (openingMoney ? t(ctx).withOpening(openingMoney) : ""),
        data: { after: { account, openingTxnId: opening?.txn.id ?? null } },
      },
    };
  },
};

const updateShape = {
  account: z.string().describe("The account: id, path or unique name"),
  name: accountName.optional(),
  parent: z.string().nullable().optional().describe("New parent (same type); null moves it to the top"),
  archived: z.boolean().optional().describe("true hides it from pickers (its history stays); false restores it"),
  note: z.string().trim().max(200).nullable().optional(),
  sort: z.number().int().min(0).max(999).optional(),
};

export const updateAccount: WriteTool<typeof updateShape> = {
  kind: "write",
  name: "update_account",
  title: "Rename, move or archive an account",
  description: "Rename an account, move it under another parent of the same type, archive or restore it, or change its note. Admins and the owner only.",
  minRole: "admin",
  input: updateShape,
  async plan(ctx, input) {
    const chart = await Chart.load(ctx);
    const before = chart.resolve(input.account);
    const after: Account = { ...before, updatedAt: ctx.now.getTime() };
    if (input.name !== undefined) after.name = input.name;
    if (input.note !== undefined) after.note = input.note;
    if (input.sort !== undefined) after.sort = input.sort;
    if (input.archived !== undefined) after.archivedAt = input.archived ? (before.archivedAt ?? ctx.now.getTime()) : null;
    if (input.parent !== undefined) {
      const parent = input.parent === null ? null : chart.resolve(input.parent, { field: "parent" });
      if (parent && parent.type !== before.type) throw new SpaceError("invalid_input", `parent ${chart.path(parent)} is ${parent.type}; ${chart.path(before)} is ${before.type}.`);
      if (parent && chart.subtree(before.id).has(parent.id)) throw new SpaceError("invalid_input", "An account can't move under itself.");
      after.parentId = parent?.id ?? null;
    }
    assertUniqueName(chart, after);
    chart.byId.set(after.id, after);
    const tx = t(ctx);
    const say = input.archived === true && before.archivedAt === null ? tx.accountArchived : tx.accountUpdated;
    return {
      statements: [writeAccount(ctx.env, after)],
      result: { account: presentAccount(chart, after) },
      activity: {
        entityType: ACCOUNT_ENTITY,
        entityId: before.id,
        action: "update",
        summary: say(ctx.actor.displayName, chart.path(after)),
        data: { before: { account: before }, after: { account: after } },
      },
    };
  },
};

export function writeAccount(env: Env, a: Account): D1PreparedStatement {
  return env.DB.prepare("UPDATE ledger_account SET parent_id = ?, name = ?, sort = ?, note = ?, archived_at = ?, updated_at = ? WHERE id = ? AND space_id = ?").bind(
    a.parentId,
    a.name,
    a.sort,
    a.note,
    a.archivedAt,
    a.updatedAt,
    a.id,
    a.spaceId,
  );
}

/** undo_last for account changes: a new account goes (or is archived once used), an edit is reverted. */
export async function undoAccountChange(ctx: ToolContext, target: { seq: number; action: string; entityId: string; summary: string; data: string }): Promise<WritePlan> {
  const data = JSON.parse(target.data) as { before?: { account: Account }; after?: { account: Account; openingTxnId?: string | null } };
  const chart = await Chart.load(ctx);
  const current = chart.get(target.entityId);
  const statements: D1PreparedStatement[] = [];
  if (target.action === "create") {
    if (current.createdBy !== ctx.actor.userId && !hasRole(ctx.actor.role, "admin")) throw new SpaceError("forbidden", "Only admins can remove accounts someone else created.");
    const openingTxnId = data.after?.openingTxnId ?? null;
    if (openingTxnId) {
      statements.push(ctx.env.DB.prepare("UPDATE ledger_txn SET deleted_at = ?, updated_at = ? WHERE id = ? AND space_id = ? AND deleted_at IS NULL").bind(ctx.now.getTime(), ctx.now.getTime(), openingTxnId, ctx.space.id));
    }
    const used = await ctx.env.DB.prepare("SELECT 1 FROM ledger_line l JOIN ledger_txn t ON t.id = l.txn_id WHERE l.account_id = ? AND l.space_id = ? AND t.id IS NOT ? LIMIT 1")
      .bind(current.id, ctx.space.id, openingTxnId)
      .first();
    const children = chart.accounts.some((a) => a.parentId === current.id);
    if (used || children) statements.push(writeAccount(ctx.env, { ...current, archivedAt: current.archivedAt ?? ctx.now.getTime(), updatedAt: ctx.now.getTime() }));
    else {
      statements.push(ctx.env.DB.prepare("DELETE FROM ledger_line WHERE account_id = ? AND space_id = ?").bind(current.id, ctx.space.id));
      statements.push(ctx.env.DB.prepare("DELETE FROM ledger_account WHERE id = ? AND space_id = ?").bind(current.id, ctx.space.id));
    }
  } else if (data.before) {
    if (!hasRole(ctx.actor.role, "admin")) throw new SpaceError("forbidden", "Only admins can change accounts.");
    statements.push(writeAccount(ctx.env, { ...data.before.account, updatedAt: ctx.now.getTime() }));
  } else throw new SpaceError("nothing_to_undo", "That change cannot be undone.");
  return {
    statements,
    result: { undid: target.summary },
    activity: {
      entityType: ACCOUNT_ENTITY,
      entityId: current.id,
      action: "undo",
      summary: t(ctx).undone(ctx.actor.displayName, target.summary),
      data: { undoesSeq: target.seq, before: { account: current } },
    },
  };
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

const settingsShape = {
  baseCurrency: currencyCode.optional().describe("Admins only; only while the ledger has no transactions"),
  notifyMinAmount: decimal("Admins only: push each transaction at or above this total (base currency); null turns it off").nullable().optional(),
  dailySummary: z.boolean().optional().describe("Admins only: the evening push with today's spending"),
  dailySummaryTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional().describe("Admins only: HH:MM, space time zone"),
  defaultAccount: z.string().nullable().optional().describe("Default payment account (asset or liability) used when someone doesn't say how they paid; null clears it"),
  forUserId: z.string().optional().describe("Whose default account to set; defaults to you. Someone else's needs admin."),
};

export const setLedgerSettings: WriteTool<typeof settingsShape> = {
  kind: "write",
  name: "set_ledger_settings",
  title: "Ledger settings",
  description: "Change the ledger's settings. Members set their own default payment account; admins also set the base currency, the per-transaction push threshold and the daily summary.",
  minRole: "member",
  input: settingsShape,
  async plan(ctx, input) {
    const before = settingsOf(ctx);
    const adminFields = (["baseCurrency", "notifyMinAmount", "dailySummary", "dailySummaryTime"] as const).filter((k) => input[k] !== undefined);
    const forUser = input.forUserId ?? ctx.actor.userId;
    if ((adminFields.length || forUser !== ctx.actor.userId) && !hasRole(ctx.actor.role, "admin")) {
      throw new SpaceError("forbidden", `Only admins can change ${adminFields.length ? adminFields.join(", ") : "someone else's default account"}.`);
    }
    const next = { ...before, defaultAccounts: { ...before.defaultAccounts } };
    if (input.baseCurrency !== undefined && input.baseCurrency !== before.baseCurrency) {
      const used = await ctx.env.DB.prepare("SELECT 1 FROM ledger_line WHERE space_id = ? LIMIT 1").bind(ctx.space.id).first();
      if (used) throw new SpaceError("conflict", "The base currency can't change once the ledger has transactions.");
      next.baseCurrency = input.baseCurrency;
    }
    if (input.notifyMinAmount !== undefined) {
      if (input.notifyMinAmount === null) delete next.notifyMinAmount;
      else next.notifyMinAmount = formatMinor(parseAmount(input.notifyMinAmount, next.baseCurrency, "notifyMinAmount", { allowZero: true }), next.baseCurrency);
    }
    if (input.dailySummary !== undefined) next.dailySummary = input.dailySummary;
    if (input.dailySummaryTime !== undefined) next.dailySummaryTime = input.dailySummaryTime;
    const statements: D1PreparedStatement[] = [];
    if (input.defaultAccount !== undefined) {
      if (forUser !== ctx.actor.userId) {
        const member = await ctx.env.DB.prepare("SELECT 1 FROM membership WHERE space_id = ? AND user_id = ?").bind(ctx.space.id, forUser).first();
        if (!member) throw new SpaceError("invalid_input", "forUserId is not a member of this space.");
      }
      if (input.defaultAccount === null) delete next.defaultAccounts[forUser];
      else {
        const chart = await Chart.load(ctx);
        next.defaultAccounts[forUser] = chart.resolve(input.defaultAccount, { types: ["asset", "liability"], field: "defaultAccount" }).id;
      }
    }
    const stored = ledgerSettings.parse(next);
    // Keep base-currency starter categories in step while nothing uses them yet.
    if (stored.baseCurrency !== before.baseCurrency) {
      statements.push(ctx.env.DB.prepare("UPDATE ledger_account SET currency = ? WHERE space_id = ?").bind(stored.baseCurrency, ctx.space.id));
    }
    statements.push(ctx.env.DB.prepare("UPDATE space SET settings = ? WHERE id = ?").bind(JSON.stringify(stored), ctx.space.id));
    return {
      statements,
      result: { settings: stored },
      activity: {
        entityType: "ledger_settings",
        entityId: ctx.space.id,
        action: "update",
        summary: t(ctx).settings(ctx.actor.displayName),
        data: { before, after: stored },
      },
    };
  },
};

export { TYPE_LABELS };
