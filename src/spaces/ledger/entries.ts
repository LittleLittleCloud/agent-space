// Transactions: the stored shape, the shortcut forms that expand into lines,
// the balance check, and the statements that write them.

import * as z from "zod/v4";

import type { Env } from "../../env";
import { SpaceError } from "../../platform/errors";
import { hasRole } from "../../platform/roles";
import type { ActivityRecord, ToolContext } from "../../platform/space-type";
import { type Account, Chart, memberNames, settingsOf, t, today } from "./core";
import { allocate, convert, decimalsOf, displayMoney, formatMinor, parseAmount } from "./money";
import type { AccountType, TxnKind } from "./schema";
import { currencyCode } from "./settings";

export type Line = { id: string; idx: number; accountId: string; amount: number; currency: string; baseAmount: number; memo: string | null };

export type Txn = {
  id: string;
  spaceId: string;
  kind: TxnKind;
  date: string;
  time: string | null;
  payee: string | null;
  description: string | null;
  note: string | null;
  tags: string[];
  importKey: string | null;
  createdBy: string;
  createdVia: string;
  createdAt: number;
  updatedBy: string | null;
  updatedAt: number | null;
  deletedAt: number | null;
};

/** A transaction with its lines: what activity.data stores, and what undo restores. */
export type Entry = { txn: Txn; lines: Line[] };

export const TXN_ENTITY = "ledger_txn";
export const RECEIPT_REF = "ledger.txn";

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/** Decimal strings; numbers are accepted too and turned into their shortest decimal form. */
export const decimal = (what: string) =>
  z
    .union([z.string(), z.number()])
    .transform((v) => String(v))
    .describe(`${what}, a decimal string such as "35.50" (never a float you computed)`);

const memo = z.string().trim().max(200).optional();

export const itemInput = z.strictObject({
  account: z.string().describe("Category account: id, full path (支出:餐饮) or a unique name"),
  amount: decimal("Amount of this category; may be negative for a discount line"),
  memo: memo.describe("What it was, e.g. the products: 纸巾、洗衣液"),
});

export const lineInput = z.strictObject({
  account: z.string().describe("Account: id, full path or a unique name"),
  amount: decimal("Signed amount: positive = debit (money into an asset, an expense), negative = credit"),
  currency: currencyCode.optional().describe("Defaults to the account's currency"),
  rate: z.number().positive().optional().describe("For a foreign-currency line: base-currency units per unit of this currency"),
  baseAmount: decimal("For a foreign-currency line: the same amount in the base currency (e.g. what the card statement charged)").optional(),
  memo,
});

const tags = z
  .array(z.string().trim().min(1).max(30))
  .max(10)
  .optional()
  .describe('Free tags, e.g. ["家用"] or who it was for ["宝宝"]');

/** Fields shared by add_transaction and update_transaction. */
export const entryFields = {
  kind: z.enum(["expense", "income", "transfer"]).optional().describe("expense (default when items or account is a category) / income / transfer. Leave out when you pass lines."),
  amount: decimal("Total paid, received or moved; positive").optional(),
  currency: currencyCode.optional().describe("Currency of amount; defaults to the funding account's"),
  rate: z.number().positive().optional().describe("Foreign currency only: base-currency units per unit of currency"),
  baseAmount: decimal("Foreign currency only: the total in the base currency (e.g. the card's CNY charge)").optional(),
  account: z.string().optional().describe("expense: the category (支出:餐饮); income: the source (收入:工资); transfer: where the money goes"),
  fundingAccount: z
    .string()
    .optional()
    .describe("expense: how it was paid (资产:微信, 负债:信用卡:招行); income: where it arrived; transfer: where it came from. Defaults to the member's default account."),
  items: z.array(itemInput).min(1).max(50).optional().describe("Several categories in one expense or income (a receipt): each { account, amount, memo }. Their sum is the total."),
  lines: z.array(lineInput).min(2).max(100).optional().describe("Explicit double-entry lines instead of the shortcut fields; they must balance."),
  payee: z.string().trim().max(100).optional().describe("Merchant or counterparty, e.g. 盒马"),
  description: z.string().trim().max(200).optional(),
  note: z.string().trim().max(500).optional(),
  tags,
};

export type EntryInput = {
  kind?: "expense" | "income" | "transfer" | undefined;
  amount?: string | undefined;
  currency?: string | undefined;
  rate?: number | undefined;
  baseAmount?: string | undefined;
  account?: string | undefined;
  fundingAccount?: string | undefined;
  items?: z.infer<typeof itemInput>[] | undefined;
  lines?: z.infer<typeof lineInput>[] | undefined;
};

export function cleanTags(input: readonly string[] | undefined): string[] {
  return [...new Set((input ?? []).map((tag) => tag.trim().replace(/^[#＃]/, "").trim()).filter(Boolean))];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2})?$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** "2026-12-05", "2026-12-05T18:42" (local) → { date, time }. */
export function parseWhen(value: string | undefined, time: string | null | undefined): { date?: string; time?: string | null } {
  const out: { date?: string; time?: string | null } = {};
  if (value !== undefined) {
    const trimmed = value.trim();
    const dt = DATETIME.exec(trimmed);
    if (dt) {
      out.date = dt[1]!;
      out.time = dt[2]!;
    } else if (DATE.test(trimmed)) out.date = trimmed;
    else throw new SpaceError("invalid_input", `date must be YYYY-MM-DD or a local YYYY-MM-DDTHH:MM (got "${value}").`);
    if (Number.isNaN(Date.parse(`${out.date}T00:00:00Z`))) throw new SpaceError("invalid_input", `date ${value} is not a real day.`);
  }
  if (time !== undefined) {
    if (time !== null && !TIME.test(time.trim())) throw new SpaceError("invalid_input", "time must be HH:MM.");
    out.time = time === null ? null : time.trim();
  }
  return out;
}

// ---------------------------------------------------------------------------
// Shortcut forms → lines
// ---------------------------------------------------------------------------

type Item = { account: Account; amount: number; memo: string | null };

/** A transaction described the way people say it, with accounts resolved. */
export type Spec =
  | { kind: "expense" | "income"; funding: Account; items: Item[]; currency: string; rate?: number; baseTotal?: number }
  | { kind: "transfer"; from: Account; to: Account; amount: number; currency: string; rate?: number; baseTotal?: number }
  | { kind: "journal" | "opening"; lines: { account: Account; amount: number; currency: string; rate?: number; baseAmount?: number; memo: string | null }[] };

type JournalSpec = Extract<Spec, { kind: "journal" | "opening" }>;
type CategorySpec = Extract<Spec, { kind: "expense" | "income" }>;
type TransferSpec = Extract<Spec, { kind: "transfer" }>;

const MONEY_HOLDERS: AccountType[] = ["asset", "liability"];

/** The currency an asset or liability holds is fixed; categories take any. */
function holds(account: Account): boolean {
  return MONEY_HOLDERS.includes(account.type);
}

function fundingFor(ctx: ToolContext, chart: Chart, ref: string | undefined, field: string): Account {
  if (ref) return chart.resolve(ref, { types: MONEY_HOLDERS, field });
  const fallback = settingsOf(ctx).defaultAccounts[ctx.actor.userId];
  const account = fallback ? chart.byId.get(fallback) : undefined;
  if (!account || account.archivedAt !== null) {
    throw new SpaceError("invalid_input", `${field} is required: you have no default payment account. Ask how it was paid, or set one with set_ledger_settings.`, {
      reason: "funding_account_required",
    });
  }
  return account;
}

/** Builds a Spec from add_transaction's input (or update's merged input). */
export function specFromInput(ctx: ToolContext, chart: Chart, input: EntryInput): Spec {
  const base = settingsOf(ctx).baseCurrency;
  if (input.lines) {
    if (input.items || input.account || input.fundingAccount || input.amount) {
      throw new SpaceError("invalid_input", "Pass either lines, or the shortcut fields (kind, amount, account, fundingAccount, items), not both.");
    }
    return {
      kind: "journal",
      lines: input.lines.map((l, i) => {
        const account = chart.resolve(l.account, { field: `lines[${i}].account` });
        const currency = l.currency ?? account.currency;
        const amount = parseAmount(l.amount, currency, `lines[${i}].amount`, { allowNegative: true });
        const baseAmount = l.baseAmount === undefined ? undefined : Math.sign(amount) * Math.abs(parseAmount(l.baseAmount, base, `lines[${i}].baseAmount`, { allowNegative: true }));
        return { account, amount, currency, memo: l.memo ?? null, ...(l.rate === undefined ? {} : { rate: l.rate }), ...(baseAmount === undefined ? {} : { baseAmount }) };
      }),
    };
  }

  const kind = input.kind ?? "expense";
  const fx = (currency: string) => ({
    ...(input.rate === undefined ? {} : { rate: input.rate }),
    ...(input.baseAmount === undefined ? {} : { baseTotal: parseAmount(input.baseAmount, base, "baseAmount") }),
    currency,
  });

  if (kind === "transfer") {
    if (input.items) throw new SpaceError("invalid_input", "A transfer has no items; pass amount, account (to) and fundingAccount (from).");
    if (!input.account) throw new SpaceError("invalid_input", "A transfer needs account: where the money goes.");
    if (!input.amount) throw new SpaceError("invalid_input", "A transfer needs amount.");
    const to = chart.resolve(input.account, { types: [...MONEY_HOLDERS, "equity"], field: "account" });
    const from = fundingFor(ctx, chart, input.fundingAccount, "fundingAccount");
    if (to.id === from.id) throw new SpaceError("invalid_input", "A transfer needs two different accounts.");
    const currency = input.currency ?? from.currency;
    return { kind, from, to, amount: parseAmount(input.amount, currency, "amount"), ...fx(currency) };
  }

  const categoryType: AccountType = kind === "expense" ? "expense" : "income";
  const funding = fundingFor(ctx, chart, input.fundingAccount, "fundingAccount");
  const currency = input.currency ?? funding.currency;
  let items: Item[];
  if (input.items) {
    if (input.account) throw new SpaceError("invalid_input", "Pass either account with amount, or items, not both.");
    items = input.items.map((item, i) => ({
      account: chart.resolve(item.account, { types: [categoryType], field: `items[${i}].account` }),
      amount: parseAmount(item.amount, currency, `items[${i}].amount`, { allowNegative: true }),
      memo: item.memo ?? null,
    }));
    const sum = items.reduce((n, item) => n + item.amount, 0);
    if (sum <= 0) throw new SpaceError("invalid_input", "items must add up to more than zero.");
    if (input.amount !== undefined && parseAmount(input.amount, currency, "amount") !== sum) {
      throw new SpaceError(
        "invalid_input",
        `items add up to ${formatMinor(sum, currency)}, but amount is ${input.amount}. Spread discounts over the items or add a negative item so they match what was paid.`,
        { reason: "items_mismatch", itemsTotal: formatMinor(sum, currency) },
      );
    }
  } else {
    if (!input.account) throw new SpaceError("invalid_input", `An ${kind} needs account (the ${kind === "expense" ? "category, e.g. 支出:餐饮" : "source, e.g. 收入:工资"}) or items.`);
    if (!input.amount) throw new SpaceError("invalid_input", `An ${kind} needs amount.`);
    items = [{ account: chart.resolve(input.account, { types: [categoryType], field: "account" }), amount: parseAmount(input.amount, currency, "amount"), memo: null }];
  }
  return { kind, funding, items, ...fx(currency) };
}

type BuiltLines = { lines: Line[]; extra: D1PreparedStatement[] };

function line(idx: number, account: Account, amount: number, currency: string, baseAmount: number, memo: string | null): Line {
  return { id: crypto.randomUUID(), idx, accountId: account.id, amount, currency, baseAmount, memo };
}

function rateRequired(currency: string, base: string): SpaceError {
  return new SpaceError("invalid_input", `${currency} is not the base currency (${base}): pass rate or baseAmount.`, { reason: "rate_required", currency, baseCurrency: base });
}

function checkHolder(account: Account, currency: string, field: string, chart: Chart) {
  if (holds(account) && account.currency !== currency) {
    throw new SpaceError("invalid_input", `${field} ${chart.path(account)} holds ${account.currency}, not ${currency}. Use lines with an amount for each currency.`, {
      reason: "currency_mismatch",
    });
  }
  if (account.archivedAt !== null) throw new SpaceError("invalid_input", `${field} ${chart.path(account)} is archived.`, { reason: "archived_account" });
}

/** Expands a Spec into lines whose base amounts sum to zero, or explains why it can't. */
export function buildLines(ctx: ToolContext, chart: Chart, spec: Spec): BuiltLines {
  const base = settingsOf(ctx).baseCurrency;
  const toBase = (total: number, currency: string, rate: number | undefined, baseTotal: number | undefined) => {
    if (currency === base) return total;
    if (baseTotal !== undefined) return baseTotal;
    if (rate !== undefined) return convert(total, currency, base, rate);
    throw rateRequired(currency, base);
  };

  if (spec.kind === "expense" || spec.kind === "income") {
    checkHolder(spec.funding, spec.currency, "fundingAccount", chart);
    spec.items.forEach((item, i) => checkHolder(item.account, spec.currency, `items[${i}].account`, chart));
    const total = spec.items.reduce((n, item) => n + item.amount, 0);
    const baseTotal = toBase(total, spec.currency, spec.rate, spec.baseTotal);
    const bases = allocate(baseTotal, spec.items.map((item) => item.amount));
    const sign = spec.kind === "expense" ? 1 : -1;
    const lines = spec.items.map((item, i) => line(i, item.account, sign * item.amount, spec.currency, sign * bases[i]!, item.memo));
    const fundingLine = line(lines.length, spec.funding, -sign * total, spec.currency, -sign * baseTotal, null);
    return { lines: spec.kind === "expense" ? [...lines, fundingLine] : [{ ...fundingLine, idx: 0 }, ...lines.map((l) => ({ ...l, idx: l.idx + 1 }))], extra: [] };
  }

  if (spec.kind === "transfer") {
    checkHolder(spec.from, spec.currency, "fundingAccount", chart);
    checkHolder(spec.to, spec.currency, "account", chart);
    const baseTotal = toBase(spec.amount, spec.currency, spec.rate, spec.baseTotal);
    return { lines: [line(0, spec.to, spec.amount, spec.currency, baseTotal, null), line(1, spec.from, -spec.amount, spec.currency, -baseTotal, null)], extra: [] };
  }

  // Explicit lines.
  const lines = (spec as JournalSpec).lines.map((l, i) => {
    checkHolder(l.account, l.currency, `lines[${i}].account`, chart);
    const baseAmount = l.currency === base ? l.amount : l.baseAmount ?? (l.rate !== undefined ? convert(l.amount, l.currency, base, l.rate) : undefined);
    if (baseAmount === undefined) throw rateRequired(l.currency, base);
    return line(i, l.account, l.amount, l.currency, baseAmount, l.memo);
  });
  const currencies = [...new Set(lines.map((l) => l.currency))];
  const sums = Object.fromEntries(currencies.map((c) => [c, lines.filter((l) => l.currency === c).reduce((n, l) => n + l.amount, 0)]));
  if (currencies.length === 1) {
    const currency = currencies[0]!;
    if (sums[currency] !== 0) throw unbalanced(sums);
    // Rounding of converted amounts may leave base cents over: settle them on the largest line.
    const diff = lines.reduce((n, l) => n + l.baseAmount, 0);
    if (diff !== 0) {
      const largest = lines.reduce((a, b) => (Math.abs(b.baseAmount) > Math.abs(a.baseAmount) ? b : a));
      largest.baseAmount -= diff;
    }
    return { lines, extra: [] };
  }
  // Several currencies: they balance in the base currency; cents of rate rounding go to exchange gains/losses.
  const diff = lines.reduce((n, l) => n + l.baseAmount, 0);
  if (diff === 0) return { lines, extra: [] };
  if (Math.abs(diff) > 10 ** decimalsOf(base)) {
    throw unbalanced(sums, { [base]: formatMinor(diff, base) });
  }
  const { account, extra } = fxAccount(ctx, chart);
  lines.push(line(lines.length, account, -diff, base, -diff, null));
  return { lines, extra };
}

function unbalanced(sums: Record<string, number>, baseDifference?: Record<string, string>): SpaceError {
  const differences = Object.fromEntries(Object.entries(sums).filter(([, v]) => v !== 0).map(([c, v]) => [c, formatMinor(v, c)]));
  return new SpaceError(
    "invalid_input",
    `The lines don't balance: ${Object.entries(baseDifference ?? differences).map(([c, v]) => `${v} ${c}`).join(", ")} left over. Debits (positive) must equal credits (negative); add a line for the difference.`,
    { reason: "unbalanced", differences: baseDifference ?? differences },
  );
}

/** 支出:汇兑损益, created on first use. */
function fxAccount(ctx: ToolContext, chart: Chart): { account: Account; extra: D1PreparedStatement[] } {
  const name = ctx.space.locale === "zh-CN" ? "汇兑损益" : "Exchange differences";
  const existing = chart.accounts.find((a) => a.type === "expense" && a.parentId === null && a.name === name);
  if (existing) return { account: existing, extra: [] };
  const account: Account = {
    id: crypto.randomUUID(),
    spaceId: ctx.space.id,
    parentId: null,
    type: "expense",
    name,
    currency: settingsOf(ctx).baseCurrency,
    sort: 999,
    note: null,
    archivedAt: null,
    createdBy: ctx.actor.userId,
    createdAt: ctx.now.getTime(),
    updatedAt: null,
  };
  chart.accounts.push(account);
  chart.byId.set(account.id, account);
  return { account, extra: [insertAccount(ctx.env, account)] };
}

/** The shortcut form of a stored transaction, so update can change just the amount or the category. */
export function specFromEntry(ctx: ToolContext, chart: Chart, entry: Entry): Spec | null {
  const base = settingsOf(ctx).baseCurrency;
  const { txn, lines } = entry;
  const currencies = new Set(lines.map((l) => l.currency));
  if (currencies.size !== 1) return null;
  const currency = lines[0]!.currency;
  if (txn.kind === "expense" || txn.kind === "income") {
    const sign = txn.kind === "expense" ? 1 : -1;
    const funding = lines.filter((l) => Math.sign(l.amount) === -sign);
    if (funding.length !== 1) return null;
    const items = lines.filter((l) => l !== funding[0]).map((l) => ({ account: chart.get(l.accountId), amount: sign * l.amount, memo: l.memo }));
    const total = -sign * funding[0]!.amount;
    return { kind: txn.kind, funding: chart.get(funding[0]!.accountId), items, currency, ...(currency === base ? {} : { rate: impliedRate(total, -sign * funding[0]!.baseAmount, currency, base) }) };
  }
  if (txn.kind === "transfer" && lines.length === 2) {
    const to = lines.find((l) => l.amount > 0);
    const from = lines.find((l) => l.amount < 0);
    if (!to || !from) return null;
    return { kind: "transfer", from: chart.get(from.accountId), to: chart.get(to.accountId), amount: to.amount, currency, ...(currency === base ? {} : { rate: impliedRate(to.amount, to.baseAmount, currency, base) }) };
  }
  return null;
}

function impliedRate(amount: number, baseAmount: number, currency: string, base: string): number {
  return baseAmount / 10 ** decimalsOf(base) / (amount / 10 ** decimalsOf(currency));
}

/**
 * Applies update_transaction's money fields to the stored transaction. Simple
 * corrections ("make it 40", "it was groceries") change one field; anything the
 * shortcut can't express needs items or lines.
 */
export function mergeSpec(ctx: ToolContext, chart: Chart, entry: Entry, input: EntryInput): Spec {
  if (input.lines) return specFromInput(ctx, chart, input);
  const stored = specFromEntry(ctx, chart, entry);
  const storedKind = stored && stored.kind !== "journal" && stored.kind !== "opening" ? stored.kind : undefined;
  if (!stored || !storedKind || (input.kind && input.kind !== storedKind)) {
    // Rebuild from scratch: the input must say everything.
    const kind = input.kind ?? storedKind;
    return specFromInput(ctx, chart, { ...input, ...(kind ? { kind } : {}) });
  }
  const current = stored as CategorySpec | TransferSpec;
  const base = settingsOf(ctx).baseCurrency;
  const currency = input.currency ?? current.currency;
  const fx: { rate?: number; baseTotal?: number } =
    input.baseAmount !== undefined
      ? { baseTotal: parseAmount(input.baseAmount, base, "baseAmount") }
      : input.rate !== undefined
        ? { rate: input.rate }
        : currency === current.currency && current.rate !== undefined
          ? { rate: current.rate }
          : {};

  if (current.kind === "transfer") {
    if (input.items) throw new SpaceError("invalid_input", "A transfer has no items.");
    return {
      kind: "transfer",
      to: input.account ? chart.resolve(input.account, { types: [...MONEY_HOLDERS, "equity"], field: "account" }) : current.to,
      from: input.fundingAccount ? chart.resolve(input.fundingAccount, { types: MONEY_HOLDERS, field: "fundingAccount" }) : current.from,
      amount: input.amount ? parseAmount(input.amount, currency, "amount") : current.amount,
      currency,
      ...fx,
    };
  }

  const categoryType: AccountType = current.kind === "expense" ? "expense" : "income";
  let items = current.items;
  if (input.items) {
    // Same checks as a new transaction (types, sum, amount match), against the current funding account.
    const rebuilt = specFromInput(ctx, chart, { kind: current.kind, items: input.items, fundingAccount: current.funding.id, currency, ...(input.amount ? { amount: input.amount } : {}) });
    if (rebuilt.kind === "expense" || rebuilt.kind === "income") items = rebuilt.items;
  } else if (input.amount !== undefined || input.account !== undefined) {
    if (items.length !== 1) {
      throw new SpaceError("invalid_input", `This transaction is split over ${items.length} categories; pass items with the new amounts.`, { reason: "items_required" });
    }
    items = [
      {
        account: input.account ? chart.resolve(input.account, { types: [categoryType], field: "account" }) : items[0]!.account,
        amount: input.amount ? parseAmount(input.amount, currency, "amount") : items[0]!.amount,
        memo: items[0]!.memo,
      },
    ];
  }
  return {
    kind: current.kind,
    funding: input.fundingAccount ? chart.resolve(input.fundingAccount, { types: MONEY_HOLDERS, field: "fundingAccount" }) : current.funding,
    items,
    currency,
    ...fx,
  };
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

type TxnRow = {
  id: string;
  space_id: string;
  kind: TxnKind;
  date: string;
  time: string | null;
  payee: string | null;
  description: string | null;
  note: string | null;
  tags: string;
  import_key: string | null;
  created_by: string;
  created_via: string;
  created_at: number;
  updated_by: string | null;
  updated_at: number | null;
  deleted_at: number | null;
};

export function txnFromRow(r: TxnRow): Txn {
  return {
    id: r.id,
    spaceId: r.space_id,
    kind: r.kind,
    date: r.date,
    time: r.time,
    payee: r.payee,
    description: r.description,
    note: r.note,
    tags: JSON.parse(r.tags) as string[],
    importKey: r.import_key,
    createdBy: r.created_by,
    createdVia: r.created_via,
    createdAt: r.created_at,
    updatedBy: r.updated_by,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at,
  };
}

type LineRow = { id: string; txn_id: string; idx: number; account_id: string; amount: number; currency: string; base_amount: number; memo: string | null };

const lineFromRow = (r: LineRow): Line => ({ id: r.id, idx: r.idx, accountId: r.account_id, amount: r.amount, currency: r.currency, baseAmount: r.base_amount, memo: r.memo });

/** Lines of many transactions, grouped by transaction id. */
export async function loadLines(env: Env, spaceId: string, txnIds: string[]): Promise<Map<string, Line[]>> {
  const grouped = new Map<string, Line[]>(txnIds.map((id) => [id, []]));
  if (!txnIds.length) return grouped;
  const rows = await env.DB.prepare("SELECT * FROM ledger_line WHERE space_id = ? AND txn_id IN (SELECT value FROM json_each(?)) ORDER BY txn_id, idx")
    .bind(spaceId, JSON.stringify(txnIds))
    .all<LineRow>();
  for (const r of rows.results) grouped.get(r.txn_id)?.push(lineFromRow(r));
  return grouped;
}

export async function loadEntry(ctx: ToolContext, id: string): Promise<Entry> {
  const row = await ctx.env.DB.prepare("SELECT * FROM ledger_txn WHERE id = ? AND space_id = ?").bind(id, ctx.space.id).first<TxnRow>();
  if (!row) throw new SpaceError("not_found", "Transaction not found in this space.");
  const lines = (await loadLines(ctx.env, ctx.space.id, [id])).get(id) ?? [];
  return { txn: txnFromRow(row), lines };
}

export const TXN_COLUMNS = "id, space_id, kind, date, time, payee, description, note, tags, import_key, created_by, created_via, created_at, updated_by, updated_at, deleted_at";
const LINE_KEYS = ["id", "spaceId", "txnId", "idx", "accountId", "amount", "currency", "baseAmount", "memo"] as const;

function txnValues(x: Txn) {
  return [x.id, x.spaceId, x.kind, x.date, x.time, x.payee, x.description, x.note, JSON.stringify(x.tags), x.importKey, x.createdBy, x.createdVia, x.createdAt, x.updatedBy, x.updatedAt, x.deletedAt];
}

export function insertTxn(env: Env, x: Txn): D1PreparedStatement {
  return env.DB.prepare(`INSERT INTO ledger_txn (${TXN_COLUMNS}) VALUES (${TXN_COLUMNS.split(", ").map(() => "?").join(", ")})`).bind(...txnValues(x));
}

/** Overwrites every mutable column of a transaction, scoped to its space. */
export function writeTxn(env: Env, x: Txn): D1PreparedStatement {
  return env.DB.prepare(
    "UPDATE ledger_txn SET kind = ?, date = ?, time = ?, payee = ?, description = ?, note = ?, tags = ?, updated_by = ?, updated_at = ?, deleted_at = ? WHERE id = ? AND space_id = ?",
  ).bind(x.kind, x.date, x.time, x.payee, x.description, x.note, JSON.stringify(x.tags), x.updatedBy, x.updatedAt, x.deletedAt, x.id, x.spaceId);
}

/** Inserts lines of any number of transactions in one statement (D1 counts statements, not rows). */
export function insertLines(env: Env, spaceId: string, rows: { txnId: string; lines: Line[] }[]): D1PreparedStatement {
  const flat = rows.flatMap(({ txnId, lines }) => lines.map((l) => ({ ...l, spaceId, txnId })));
  return env.DB.prepare(
    `INSERT INTO ledger_line (id, space_id, txn_id, idx, account_id, amount, currency, base_amount, memo) SELECT ${LINE_KEYS.map((k) => `json_extract(value, '$.${k}')`).join(", ")} FROM json_each(?)`,
  ).bind(JSON.stringify(flat));
}

export function replaceLines(env: Env, entry: Entry): D1PreparedStatement[] {
  return [env.DB.prepare("DELETE FROM ledger_line WHERE txn_id = ? AND space_id = ?").bind(entry.txn.id, entry.txn.spaceId), insertLines(env, entry.txn.spaceId, [{ txnId: entry.txn.id, lines: entry.lines }])];
}

export function insertAccount(env: Env, a: Account): D1PreparedStatement {
  return env.DB.prepare(
    "INSERT INTO ledger_account (id, space_id, parent_id, type, name, currency, sort, note, archived_at, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(a.id, a.spaceId, a.parentId, a.type, a.name, a.currency, a.sort, a.note, a.archivedAt, a.createdBy, a.createdAt, a.updatedAt);
}

export function newTxn(ctx: ToolContext, kind: TxnKind, fields: Partial<Txn> = {}): Txn {
  return {
    id: crypto.randomUUID(),
    spaceId: ctx.space.id,
    kind,
    date: today(ctx),
    time: null,
    payee: null,
    description: null,
    note: null,
    tags: [],
    importKey: null,
    createdBy: ctx.actor.userId,
    createdVia: ctx.actor.via,
    createdAt: ctx.now.getTime(),
    updatedBy: null,
    updatedAt: null,
    deletedAt: null,
    ...fields,
  };
}

export function assertCanEdit(ctx: ToolContext, txn: Txn) {
  if (txn.createdBy !== ctx.actor.userId && !hasRole(ctx.actor.role, "admin")) {
    throw new SpaceError("forbidden", "Only admins and the owner can change transactions someone else recorded.");
  }
}

// ---------------------------------------------------------------------------
// Presenting
// ---------------------------------------------------------------------------

/** Total of a transaction in the base currency: the sum of its debits. */
export function baseTotal(lines: Line[]): number {
  return lines.reduce((n, l) => n + Math.max(0, l.baseAmount), 0);
}

/** What was paid, received or moved, in the transaction's own currency when it has one. */
export function headline(entry: Entry, base: string): { amount: number; currency: string } {
  const currencies = new Set(entry.lines.map((l) => l.currency));
  if (currencies.size === 1) return { amount: entry.lines.reduce((n, l) => n + Math.max(0, l.amount), 0), currency: entry.lines[0]!.currency };
  return { amount: baseTotal(entry.lines), currency: base };
}

/** "盒马 ¥200.00（日用、食品）" — the human description used in activity lines. */
export function describe(ctx: ToolContext, chart: Chart, entry: Entry): string {
  const { txn, lines } = entry;
  const tx = t(ctx);
  const { amount, currency } = headline(entry, settingsOf(ctx).baseCurrency);
  const money = displayMoney(amount, currency);
  if (txn.kind === "transfer") {
    const to = lines.find((l) => l.amount > 0);
    const from = lines.find((l) => l.amount < 0);
    const name = (l: Line | undefined) => (l ? chart.names(chart.get(l.accountId)).join(":") : "?");
    return `${name(from)} → ${name(to)} ${money}`;
  }
  const label = txn.payee ?? txn.description;
  if (txn.kind === "expense" || txn.kind === "income") {
    const categoryType = txn.kind;
    const cats = [...new Set(lines.map((l) => chart.byId.get(l.accountId)).filter((a): a is Account => a?.type === categoryType).map((a) => a.name))];
    const list = cats.join(tx.listSep);
    if (!label) return `${list} ${money}`;
    if (!cats.length) return `${label} ${money}`;
    return ctx.space.locale === "zh-CN" ? `${label} ${money}（${list}）` : `${label} ${money} (${list})`;
  }
  return `${label ?? txn.date} ${money}`;
}

export function presentEntry(ctx: ToolContext, chart: Chart, entry: Entry, names: Map<string, string>, extra: Record<string, unknown> = {}) {
  const base = settingsOf(ctx).baseCurrency;
  const { txn, lines } = entry;
  const { amount, currency } = headline(entry, base);
  return {
    id: txn.id,
    kind: txn.kind,
    date: txn.date,
    time: txn.time,
    payee: txn.payee,
    description: txn.description,
    note: txn.note,
    tags: txn.tags,
    amount: formatMinor(amount, currency),
    currency,
    baseAmount: formatMinor(baseTotal(lines), base),
    lines: lines.map((l) => {
      const account = chart.byId.get(l.accountId);
      return {
        account: account ? { id: account.id, path: chart.path(account), type: account.type } : { id: l.accountId, path: "?", type: null },
        amount: formatMinor(l.amount, l.currency),
        currency: l.currency,
        ...(l.currency === base ? {} : { baseAmount: formatMinor(l.baseAmount, base) }),
        memo: l.memo,
      };
    }),
    recordedBy: names.get(txn.createdBy) ?? null,
    recordedById: txn.createdBy,
    recordedVia: txn.createdVia,
    deleted: txn.deletedAt !== null,
    ...extra,
  };
}

export type Presented = ReturnType<typeof presentEntry>;

/** JSON-safe copy for activity.data. */
export const snapshot = (entry: Entry): Entry => JSON.parse(JSON.stringify(entry)) as Entry;

/** Whether a new transaction is worth a push: notifyMinAmount set and reached (expenses and income only). */
export function shouldNotify(ctx: ToolContext, entry: Entry): boolean {
  const { notifyMinAmount, baseCurrency } = settingsOf(ctx);
  if (!notifyMinAmount || (entry.txn.kind !== "expense" && entry.txn.kind !== "income")) return false;
  return baseTotal(entry.lines) >= parseAmount(notifyMinAmount, baseCurrency, "notifyMinAmount", { allowZero: true });
}

export function createActivity(ctx: ToolContext, chart: Chart, entry: Entry, options: { receiptBlobId?: string; hasReceipt?: boolean; blobIds?: string[] } = {}): ActivityRecord {
  const tx = t(ctx);
  const say = { expense: tx.expense, income: tx.income, transfer: tx.transfer, journal: tx.journal, opening: tx.opening }[entry.txn.kind];
  const notify = shouldNotify(ctx, entry);
  return {
    entityType: TXN_ENTITY,
    entityId: entry.txn.id,
    action: "create",
    summary: say(ctx.actor.displayName, describe(ctx, chart, entry)) + (options.hasReceipt ? tx.withReceipt : ""),
    data: {
      after: snapshot(entry),
      ...(options.blobIds?.length ? { blobIds: options.blobIds } : {}),
      ...(notify ? { push: { ...(options.receiptBlobId ? { imageBlobId: options.receiptBlobId } : {}), path: `/spaces/${ctx.space.id}/transactions` } } : {}),
    } as NonNullable<ActivityRecord["data"]>,
    notify,
  };
}

export { memberNames };
