// Phase 2: bulk import (bank / WeChat / Alipay exports converted to rows) and merging accounts.

import * as z from "zod/v4";

import type { Env } from "../../env";
import { SpaceError } from "../../platform/errors";
import type { NoWrite, ToolContext, WritePlan, WriteTool } from "../../platform/space-type";
import { presentAccount, writeAccount } from "./account-tools";
import { type Account, Chart, memberNames, settingsOf, t } from "./core";
import { buildLines, cleanTags, type Entry, entryFields, headline, insertLines, newTxn, parseWhen, presentEntry, specFromInput, type Txn, TXN_COLUMNS } from "./entries";

export const IMPORT_ENTITY = "ledger_import";
export const MERGE_ENTITY = "ledger_merge";
const MAX_IMPORT_ROWS = 1000;

const importRow = z.strictObject({
  ...entryFields,
  date: z.string().describe("Local day YYYY-MM-DD, or YYYY-MM-DDTHH:MM"),
  time: z.string().optional(),
  importKey: z.string().trim().min(1).max(200).optional().describe("A stable id from the source (e.g. wechat:<交易单号>); rows with a key already imported are skipped"),
});
type ImportRow = z.infer<typeof importRow>;

/** Without an importKey, a row is a duplicate of a live transaction with the same day, total and payee. */
function fingerprint(date: string, total: number, payee: string | null) {
  return `${date}|${total}|${(payee ?? "").trim().toLowerCase()}`;
}

/** Inserts many transactions in one statement (D1 counts statements, not rows). */
function insertTxns(env: Env, txns: Txn[]): D1PreparedStatement {
  const cols = TXN_COLUMNS.split(", ");
  const keys = ["id", "spaceId", "kind", "date", "time", "payee", "description", "note", "tags", "importKey", "createdBy", "createdVia", "createdAt", "updatedBy", "updatedAt", "deletedAt"];
  const rows = txns.map((x) => ({ ...x, tags: JSON.stringify(x.tags) }));
  return env.DB.prepare(`INSERT INTO ledger_txn (${cols.join(", ")}) SELECT ${keys.map((k) => `json_extract(value, '$.${k}')`).join(", ")} FROM json_each(?)`).bind(JSON.stringify(rows));
}

type RowResult = { index: number; status: "imported" | "duplicate" | "invalid"; error?: string; transactionId?: string; transaction?: unknown };

const importShape = {
  transactions: z
    .array(importRow)
    .min(1)
    .max(MAX_IMPORT_ROWS)
    .describe("Rows with the same fields as add_transaction plus date (required) and importKey. Map each source row to kind / amount / account / fundingAccount."),
  atomic: z.boolean().default(true).describe("true: any invalid row imports nothing. false: import the valid rows and report the rest."),
  dryRun: z.boolean().default(false).describe("Validate and report what would be imported, writing nothing"),
};

export const importTransactions: WriteTool<typeof importShape> = {
  kind: "write",
  name: "import_transactions",
  title: "Import transactions",
  description: `Bulk-import history (a bank, WeChat Pay or Alipay export converted to rows), up to ${MAX_IMPORT_ROWS} per call. Duplicates are skipped (same importKey, or same day, total and payee), so re-running is safe. dryRun first; undo_last reverts a whole import.`,
  minRole: "member",
  input: importShape,
  async plan(ctx, input): Promise<WritePlan | NoWrite> {
    const chart = await Chart.load(ctx);
    const base = settingsOf(ctx).baseCurrency;
    const extra: D1PreparedStatement[] = [];
    const rows: (RowResult & { entry?: Entry; print?: string })[] = input.transactions.map((row: ImportRow, index) => {
      try {
        const { date, time } = parseWhen(row.date, row.time);
        const spec = specFromInput(ctx, chart, row);
        const built = buildLines(ctx, chart, spec);
        extra.push(...built.extra);
        const txn = newTxn(ctx, spec.kind, {
          date: date!,
          time: time ?? null,
          payee: row.payee ?? null,
          description: row.description ?? null,
          note: row.note ?? null,
          tags: cleanTags(row.tags),
          importKey: row.importKey ?? null,
        });
        const entry = { txn, lines: built.lines };
        const { amount } = headline(entry, base);
        return { index, status: "imported" as const, entry, print: fingerprint(txn.date, amount, txn.payee) };
      } catch (error) {
        if (!(error instanceof SpaceError)) throw error;
        return { index, status: "invalid" as const, error: error.message };
      }
    });
    const invalid = rows.filter((r) => r.status === "invalid");
    if (invalid.length && input.atomic) {
      throw new SpaceError("invalid_input", `Nothing imported: ${invalid.length} of ${rows.length} rows are invalid. Fix them, or pass atomic=false to import the rest.`, {
        invalidRows: invalid.map(({ index, error }) => ({ index, error })),
      });
    }

    // Known keys and fingerprints of live transactions in the date range.
    const valid = rows.filter((r) => r.entry);
    // A row with a source id is a duplicate when that id was imported before, or when someone
    // entered the same purchase by hand (same day, total, payee). Without an id, any transaction
    // with the same day, total and payee counts. Two rows with different ids are never merged.
    const seenKeys = new Set<string>();
    const handPrints = new Set<string>();
    const allPrints = new Set<string>();
    if (valid.length) {
      const dates = valid.map((r) => r.entry!.txn.date).sort();
      const keys = valid.flatMap((r) => (r.entry!.txn.importKey ? [r.entry!.txn.importKey] : []));
      const existing = await ctx.env.DB.prepare(
        `SELECT t.id, t.date, t.payee, t.import_key, (SELECT COALESCE(SUM(CASE WHEN l.amount > 0 THEN l.amount ELSE 0 END), 0) FROM ledger_line l WHERE l.txn_id = t.id) AS total
         FROM ledger_txn t WHERE t.space_id = ? AND t.deleted_at IS NULL AND ((t.date >= ? AND t.date <= ?) OR t.import_key IN (SELECT value FROM json_each(?)))`,
      )
        .bind(ctx.space.id, dates[0], dates[dates.length - 1], JSON.stringify(keys))
        .all<{ id: string; date: string; payee: string | null; import_key: string | null; total: number }>();
      for (const e of existing.results) {
        const print = fingerprint(e.date, e.total, e.payee);
        if (e.import_key) seenKeys.add(e.import_key);
        else handPrints.add(print);
        allPrints.add(print);
      }
    }
    for (const row of valid) {
      const key = row.entry!.txn.importKey;
      const duplicate = key ? seenKeys.has(key) || handPrints.has(row.print!) : allPrints.has(row.print!);
      if (duplicate) row.status = "duplicate";
      if (key) seenKeys.add(key);
      allPrints.add(row.print!);
    }

    const toInsert = rows.filter((r) => r.status === "imported").map((r) => r.entry!);
    const names = await memberNames(ctx);
    const count = (status: RowResult["status"]) => rows.filter((r) => r.status === status).length;
    const result = {
      dryRun: input.dryRun,
      imported: input.dryRun ? 0 : toInsert.length,
      ...(input.dryRun ? { wouldImport: toInsert.length } : {}),
      duplicates: count("duplicate"),
      invalid: count("invalid"),
      rows: rows.map(({ entry, print: _print, ...r }) => ({
        ...r,
        ...(entry && r.status === "imported" ? (input.dryRun ? { transaction: presentEntry(ctx, chart, entry, names) } : { transactionId: entry.txn.id }) : {}),
      })),
    };
    if (input.dryRun || !toInsert.length) return { noWrite: true, result };
    const batchId = crypto.randomUUID();
    return {
      statements: [...extra, insertTxns(ctx.env, toInsert.map((e) => e.txn)), insertLines(ctx.env, ctx.space.id, toInsert.map((e) => ({ txnId: e.txn.id, lines: e.lines })))],
      result: { batchId, ...result },
      activity: {
        entityType: IMPORT_ENTITY,
        entityId: batchId,
        action: "import",
        summary: t(ctx).imported(ctx.actor.displayName, toInsert.length),
        data: { after: { txnIds: toInsert.map((e) => e.txn.id) } },
        notify: false,
      },
    };
  },
};

/** undo_last for an import: soft-deletes what it added (rows deleted since stay as they are). */
export function undoImport(ctx: ToolContext, target: { seq: number; entityId: string; summary: string; data: string }): WritePlan {
  const ids = (JSON.parse(target.data) as { after?: { txnIds?: string[] } }).after?.txnIds ?? [];
  return {
    statements: [
      ctx.env.DB.prepare("UPDATE ledger_txn SET deleted_at = ?, updated_at = ?, updated_by = ? WHERE space_id = ? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))").bind(
        ctx.now.getTime(),
        ctx.now.getTime(),
        ctx.actor.userId,
        ctx.space.id,
        JSON.stringify(ids),
      ),
    ],
    result: { undid: target.summary, removed: ids.length },
    activity: { entityType: IMPORT_ENTITY, entityId: target.entityId, action: "undo", summary: t(ctx).undone(ctx.actor.displayName, target.summary), data: { undoesSeq: target.seq } },
  };
}

// ---------------------------------------------------------------------------
// Merge accounts
// ---------------------------------------------------------------------------

const mergeShape = {
  from: z.string().describe("The account to merge away (id, path or unique name); it is archived"),
  into: z.string().describe("The account that keeps everything"),
};

export const mergeAccounts: WriteTool<typeof mergeShape> = {
  kind: "write",
  name: "merge_accounts",
  title: "Merge two accounts",
  description: "Move every line, sub-account and default-account setting from one account to another of the same type (and currency, for assets and liabilities), then archive the first. Admins and the owner only; undo_last reverts it.",
  minRole: "admin",
  destructive: true,
  input: mergeShape,
  async plan(ctx, input): Promise<WritePlan> {
    const chart = await Chart.load(ctx);
    const from = chart.resolve(input.from, { field: "from" });
    const into = chart.resolve(input.into, { field: "into" });
    if (from.id === into.id) throw new SpaceError("invalid_input", "Pick two different accounts.");
    if (from.type !== into.type) throw new SpaceError("invalid_input", `${chart.path(from)} is ${from.type}; ${chart.path(into)} is ${into.type}.`);
    if ((from.type === "asset" || from.type === "liability") && from.currency !== into.currency) {
      throw new SpaceError("invalid_input", `${chart.path(from)} holds ${from.currency}; ${chart.path(into)} holds ${into.currency}.`);
    }
    if (chart.subtree(from.id).has(into.id)) throw new SpaceError("invalid_input", `${chart.path(into)} is under ${chart.path(from)}; merge into an account outside it.`);
    const lineIds = (await ctx.env.DB.prepare("SELECT id FROM ledger_line WHERE space_id = ? AND account_id = ?").bind(ctx.space.id, from.id).all<{ id: string }>()).results.map((r) => r.id);
    const childIds = chart.accounts.filter((a) => a.parentId === from.id).map((a) => a.id);
    const settings = settingsOf(ctx);
    const defaultsMoved = Object.entries(settings.defaultAccounts).filter(([, id]) => id === from.id).map(([userId]) => userId);
    const nextDefaults = { ...settings.defaultAccounts };
    for (const userId of defaultsMoved) nextDefaults[userId] = into.id;
    const archived: Account = { ...from, archivedAt: from.archivedAt ?? ctx.now.getTime(), updatedAt: ctx.now.getTime() };
    const summary = t(ctx).merged(ctx.actor.displayName, chart.path(from), chart.path(into));
    return {
      statements: [
        ctx.env.DB.prepare("UPDATE ledger_line SET account_id = ? WHERE space_id = ? AND account_id = ?").bind(into.id, ctx.space.id, from.id),
        ctx.env.DB.prepare("UPDATE ledger_account SET parent_id = ?, updated_at = ? WHERE space_id = ? AND parent_id = ?").bind(into.id, ctx.now.getTime(), ctx.space.id, from.id),
        writeAccount(ctx.env, archived),
        ...(defaultsMoved.length ? [ctx.env.DB.prepare("UPDATE space SET settings = ? WHERE id = ?").bind(JSON.stringify({ ...settings, defaultAccounts: nextDefaults }), ctx.space.id)] : []),
      ],
      result: { merged: presentAccount(chart, from), into: presentAccount(chart, into), linesMoved: lineIds.length, subAccountsMoved: childIds.length },
      activity: { entityType: MERGE_ENTITY, entityId: from.id, action: "merge", summary, data: { before: { account: from, lineIds, childIds, defaultsMoved }, after: { into: into.id } } },
    };
  },
};

/** undo_last for a merge: lines and sub-accounts go back, the account is restored. */
export async function undoMerge(ctx: ToolContext, target: { seq: number; entityId: string; summary: string; data: string }): Promise<WritePlan> {
  const data = JSON.parse(target.data) as { before: { account: Account; lineIds: string[]; childIds: string[]; defaultsMoved: string[] }; after: { into: string } };
  const settings = settingsOf(ctx);
  const defaults = { ...settings.defaultAccounts };
  for (const userId of data.before.defaultsMoved) if (defaults[userId] === data.after.into) defaults[userId] = data.before.account.id;
  return {
    statements: [
      ctx.env.DB.prepare("UPDATE ledger_line SET account_id = ? WHERE space_id = ? AND id IN (SELECT value FROM json_each(?))").bind(data.before.account.id, ctx.space.id, JSON.stringify(data.before.lineIds)),
      ctx.env.DB.prepare("UPDATE ledger_account SET parent_id = ? WHERE space_id = ? AND id IN (SELECT value FROM json_each(?))").bind(data.before.account.id, ctx.space.id, JSON.stringify(data.before.childIds)),
      writeAccount(ctx.env, { ...data.before.account, updatedAt: ctx.now.getTime() }),
      ...(data.before.defaultsMoved.length ? [ctx.env.DB.prepare("UPDATE space SET settings = ? WHERE id = ?").bind(JSON.stringify({ ...settings, defaultAccounts: defaults }), ctx.space.id)] : []),
    ],
    result: { undid: target.summary },
    activity: { entityType: MERGE_ENTITY, entityId: target.entityId, action: "undo", summary: t(ctx).undone(ctx.actor.displayName, target.summary), data: { undoesSeq: target.seq } },
  };
}
