// Phase 3: balance assertions (对账) and exporting the books as CSV or Beancount.

import * as z from "zod/v4";

import { SpaceError } from "../../platform/errors";
import type { ReadContext, ReadTool, ToolContext, WritePlan, WriteTool } from "../../platform/space-type";
import { type Account, Chart, memberNames, normalSign, settingsOf, t, today } from "./core";
import { decimal, loadLines, txnFromRow, TXN_COLUMNS } from "./entries";
import { displayMoney, formatMinor, parseAmount } from "./money";

export const ASSERTION_ENTITY = "ledger_assertion";

/** An account's balance at the end of `date`, as people read it. */
async function balanceAt(ctx: ReadContext, chart: Chart, account: Account, date: string): Promise<number> {
  const row = await ctx.env.DB.prepare(
    `SELECT COALESCE(SUM(l.amount), 0) AS amount FROM ledger_line l JOIN ledger_txn t ON t.id = l.txn_id
     WHERE l.space_id = ? AND t.deleted_at IS NULL AND t.date <= ? AND l.account_id IN (SELECT value FROM json_each(?))`,
  )
    .bind(ctx.space.id, date, JSON.stringify([...chart.subtree(account.id)].filter((id) => chart.get(id).currency === account.currency)))
    .first<{ amount: number }>();
  return normalSign(account.type) * (row?.amount ?? 0);
}

function check(chart: Chart, account: Account, date: string, expected: number, actual: number) {
  return {
    account: chart.path(account),
    accountId: account.id,
    date,
    expected: formatMinor(expected, account.currency),
    actual: formatMinor(actual, account.currency),
    difference: formatMinor(actual - expected, account.currency),
    currency: account.currency,
    ok: actual === expected,
  };
}

const assertShape = {
  account: z.string().describe("Asset or liability account: id, path or unique name"),
  balance: decimal("What the bank app or statement shows: what you hold, or what you owe on a card"),
  date: z.iso.date().optional().describe("End of which day; defaults to today"),
};

export const assertBalance: WriteTool<typeof assertShape> = {
  kind: "write",
  name: "assert_balance",
  title: "Reconcile an account",
  description: "Record what an account really held at the end of a day (from the bank app or a statement) and compare it with the books: ok, or the difference to look for. The check is kept and re-run on every list_assertions.",
  minRole: "member",
  input: assertShape,
  async plan(ctx, input): Promise<WritePlan> {
    const chart = await Chart.load(ctx);
    const account = chart.resolve(input.account, { types: ["asset", "liability"], field: "account" });
    const date = input.date ?? today(ctx);
    const expected = parseAmount(input.balance, account.currency, "balance", { allowNegative: true, allowZero: true });
    const actual = await balanceAt(ctx, chart, account, date);
    const id = crypto.randomUUID();
    const result = check(chart, account, date, expected, actual);
    const tx = t(ctx);
    return {
      statements: [
        ctx.env.DB.prepare("INSERT INTO ledger_assertion (id, space_id, account_id, date, amount, created_by, created_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)").bind(
          id,
          ctx.space.id,
          account.id,
          date,
          expected,
          ctx.actor.userId,
          ctx.now.getTime(),
        ),
      ],
      result: { assertion: { id, ...result } },
      activity: {
        entityType: ASSERTION_ENTITY,
        entityId: id,
        action: "create",
        summary: result.ok
          ? tx.reconciled(ctx.actor.displayName, chart.path(account), date)
          : tx.reconcileOff(ctx.actor.displayName, chart.path(account), date, displayMoney(actual - expected, account.currency)),
        data: { after: { id, accountId: account.id, date, amount: expected } },
      },
    };
  },
};

export function undoAssertion(ctx: ToolContext, target: { seq: number; entityId: string; summary: string; data: string }): WritePlan {
  return {
    statements: [ctx.env.DB.prepare("UPDATE ledger_assertion SET deleted_at = ? WHERE id = ? AND space_id = ? AND deleted_at IS NULL").bind(ctx.now.getTime(), target.entityId, ctx.space.id)],
    result: { undid: target.summary },
    activity: { entityType: ASSERTION_ENTITY, entityId: target.entityId, action: "undo", summary: t(ctx).undone(ctx.actor.displayName, target.summary), data: { undoesSeq: target.seq } },
  };
}

export const listAssertions: ReadTool<{ account: z.ZodOptional<z.ZodString>; history: z.ZodDefault<z.ZodBoolean> }> = {
  kind: "read",
  name: "list_assertions",
  title: "Reconciliation status",
  description: "The latest balance assertion of each account (or every one with history: true), re-checked against the books now, so edits made since show up as a difference.",
  minRole: "viewer",
  input: { account: z.string().optional(), history: z.boolean().default(false) },
  async run(ctx, input) {
    const chart = await Chart.load(ctx);
    const only = input.account ? chart.resolve(input.account, { types: ["asset", "liability"] }).id : null;
    const rows = await ctx.env.DB.prepare("SELECT id, account_id, date, amount FROM ledger_assertion WHERE space_id = ? AND deleted_at IS NULL ORDER BY date DESC, created_at DESC")
      .bind(ctx.space.id)
      .all<{ id: string; account_id: string; date: string; amount: number }>();
    const seen = new Set<string>();
    const out = [];
    for (const r of rows.results) {
      if ((only && r.account_id !== only) || !chart.byId.has(r.account_id)) continue;
      if (!input.history && seen.has(r.account_id)) continue;
      seen.add(r.account_id);
      const account = chart.get(r.account_id);
      out.push({ id: r.id, ...check(chart, account, r.date, r.amount, await balanceAt(ctx, chart, account, r.date)) });
    }
    return { assertions: out };
  },
};

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

const MAX_EXPORT = 5000;
const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

const BEAN_ROOT: Record<Account["type"], string> = { asset: "Assets", liability: "Liabilities", income: "Income", expense: "Expenses", equity: "Equity" };

/** A Beancount account name: each component must start with a capital letter or digit, so others get an "X" in front. */
function beanAccount(chart: Chart, account: Account): string {
  return [BEAN_ROOT[account.type], ...chart.names(account).map((n) => {
    const clean = n.replace(/[\s:]+/g, "-").replace(/[^\p{L}\p{Nd}-]/gu, "");
    return /^[A-Z0-9]/.test(clean) ? clean : `X${clean}`;
  })].join(":");
}

const beanString = (s: string | null) => `"${(s ?? "").replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

const exportShape = {
  format: z.enum(["csv", "beancount"]).describe("csv: one row per line (opens in Excel / Numbers); beancount: a plain-text ledger for Beancount / Fava"),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
};

export const exportLedger: ReadTool<typeof exportShape> = {
  kind: "read",
  name: "export_ledger",
  title: "Export the ledger",
  description: `The books as a CSV (one row per line) or a Beancount file, for a day range or everything (at most ${MAX_EXPORT} transactions). Returns the file's text, name and type.`,
  minRole: "viewer",
  input: exportShape,
  async run(ctx, input) {
    if (input.from && input.to && input.from > input.to) throw new SpaceError("invalid_input", "from must not be after to.");
    const chart = await Chart.load(ctx);
    const names = await memberNames(ctx);
    const base = settingsOf(ctx).baseCurrency;
    const where = ["space_id = ?", "deleted_at IS NULL"];
    const binds: unknown[] = [ctx.space.id];
    if (input.from) where.push("date >= ?") && binds.push(input.from);
    if (input.to) where.push("date <= ?") && binds.push(input.to);
    const rows = await ctx.env.DB.prepare(`SELECT ${TXN_COLUMNS} FROM ledger_txn WHERE ${where.join(" AND ")} ORDER BY date, COALESCE(time, ''), created_at LIMIT ?`)
      .bind(...binds, MAX_EXPORT + 1)
      .all<Parameters<typeof txnFromRow>[0]>();
    const txns = rows.results.slice(0, MAX_EXPORT).map(txnFromRow);
    const lines: Awaited<ReturnType<typeof loadLines>> = new Map();
    for (let i = 0; i < txns.length; i += 500) {
      for (const [id, l] of await loadLines(ctx.env, ctx.space.id, txns.slice(i, i + 500).map((x) => x.id))) lines.set(id, l);
    }
    const stamp = `${input.from ?? "all"}${input.to ? `_${input.to}` : ""}`;
    let content: string;
    if (input.format === "csv") {
      const out = [["date", "time", "transaction_id", "kind", "payee", "description", "account", "amount", "currency", "base_amount", "memo", "tags", "recorded_by"].join(",")];
      for (const x of txns) {
        for (const l of lines.get(x.id) ?? []) {
          const account = chart.byId.get(l.accountId);
          out.push(
            [x.date, x.time, x.id, x.kind, x.payee, x.description, account ? chart.path(account) : l.accountId, formatMinor(l.amount, l.currency), l.currency, formatMinor(l.baseAmount, base), l.memo, x.tags.join(" "), names.get(x.createdBy) ?? ""]
              .map(csvCell)
              .join(","),
          );
        }
      }
      // A byte-order mark so Excel reads the Chinese text as UTF-8.
      content = `﻿${out.join("\r\n")}\r\n`;
    } else {
      const used = new Set<string>();
      for (const l of lines.values()) for (const line of l) used.add(line.accountId);
      const first = txns[0]?.date ?? today(ctx);
      const out = [`; Exported from Agent Space on ${today(ctx)}. Account names not starting with A-Z or 0-9 are prefixed with "X".`, `option "title" ${beanString(ctx.space.name)}`, `option "operating_currency" "${base}"`, ""];
      for (const account of chart.accounts) {
        if (!used.has(account.id)) continue;
        const holds = account.type === "asset" || account.type === "liability";
        out.push(`${first} open ${beanAccount(chart, account)}${holds ? ` ${account.currency}` : ""}`, `  name: ${beanString(chart.path(account))}`);
      }
      out.push("");
      for (const x of txns) {
        const l = lines.get(x.id) ?? [];
        const mixed = new Set(l.map((line) => line.currency)).size > 1;
        out.push(`${x.date} * ${beanString(x.payee)} ${beanString(x.description ?? x.note ?? "")}${x.tags.map((tag) => ` #${tag.replace(/[^\p{L}\p{Nd}_-]/gu, "-")}`).join("")}`);
        if (x.time) out.push(`  time: "${x.time}"`);
        for (const line of l) {
          const account = chart.byId.get(line.accountId);
          const price = mixed && line.currency !== base ? ` @@ ${formatMinor(Math.abs(line.baseAmount), base)} ${base}` : "";
          out.push(`  ${account ? beanAccount(chart, account) : "Equity:Unknown"}  ${formatMinor(line.amount, line.currency)} ${line.currency}${price}${line.memo ? ` ; ${line.memo.replace(/\n/g, " ")}` : ""}`);
        }
        out.push("");
      }
      content = out.join("\n");
    }
    return {
      filename: `ledger-${stamp}.${input.format === "csv" ? "csv" : "beancount"}`,
      mimeType: input.format === "csv" ? "text/csv" : "text/plain",
      transactions: txns.length,
      truncated: rows.results.length > MAX_EXPORT,
      content,
    };
  },
};
