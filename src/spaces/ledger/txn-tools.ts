import * as z from "zod/v4";

import { SpaceError } from "../../platform/errors";
import type { ReadTool, ToolContext, WritePlan, WriteTool } from "../../platform/space-type";
import { Chart, settingsOf, t } from "./core";
import {
  assertCanEdit,
  buildLines,
  cleanTags,
  createActivity,
  describe,
  type Entry,
  entryFields,
  insertLines,
  insertTxn,
  loadEntry,
  loadLines,
  memberNames,
  mergeSpec,
  newTxn,
  parseWhen,
  presentEntry,
  replaceLines,
  snapshot,
  specFromInput,
  TXN_COLUMNS,
  TXN_ENTITY,
  txnFromRow,
  writeTxn,
} from "./entries";
import { attachBlobs, releaseBlobs } from "../../platform/space-type";
import { attachmentFields, attachmentsOf, claimAttachments, ref } from "./attachments";
import { parseAmount } from "./money";
import { TXN_KINDS } from "./schema";

const when = {
  date: z.string().optional().describe('Local day "2026-12-05" (space time zone), or "2026-12-05T18:42" to set the time too. Defaults to today.'),
  time: z.string().optional().describe("Local time HH:MM, optional"),
};

const addShape = { ...entryFields, ...when, ...attachmentFields };

export const addTransaction: WriteTool<typeof addShape> = {
  kind: "write",
  name: "add_transaction",
  title: "Record a transaction",
  description: [
    "Record one transaction. Shortcuts: kind=expense (default) + amount + account (category) + fundingAccount (how it was paid);",
    "kind=income + amount + account (source) + fundingAccount (where it arrived); kind=transfer + amount + account (to) + fundingAccount (from).",
    "A receipt with several categories: items [{ account, amount, memo }] plus fundingAccount. Anything else: lines (signed, debit positive) that balance.",
    "A receipt photo goes in receipt (inline) and is attached; the same image twice returns duplicate_receipt.",
    "Amounts are decimal strings. Returns the stored transaction; repeat it back to the user.",
  ].join(" "),
  minRole: "member",
  input: addShape,
  async plan(ctx, input) {
    const chart = await Chart.load(ctx);
    const spec = specFromInput(ctx, chart, input);
    const { lines, extra } = buildLines(ctx, chart, spec);
    const whenParts = parseWhen(input.date, input.time);
    const txn = newTxn(ctx, spec.kind, {
      ...whenParts,
      payee: input.payee ?? null,
      description: input.description ?? null,
      note: input.note ?? null,
      tags: cleanTags(input.tags),
    });
    const entry: Entry = { txn, lines };
    const blobIds = [...(input.receipt ? [input.receipt] : []), ...(input.attachmentBlobIds ?? [])];
    const views = await claimAttachments(ctx, blobIds, { allowDuplicate: input.allowDuplicate });
    const photo = views.find((v) => v.kind === "image");
    return {
      statements: [...extra, insertTxn(ctx.env, txn), insertLines(ctx.env, ctx.space.id, [{ txnId: txn.id, lines }]), ...attachBlobs(ctx, blobIds, ref(txn.id))],
      result: { transaction: presentEntry(ctx, chart, entry, await memberNames(ctx), { attachments: blobIds.map((blobId) => ({ blobId })) }) },
      activity: createActivity(ctx, chart, entry, { ...(photo ? { receiptBlobId: photo.blobId } : {}), hasReceipt: blobIds.length > 0, blobIds }),
    };
  },
};

const nullableText = (max: number, what: string) => z.string().trim().max(max).nullable().optional().describe(`${what}; null clears it`);

const updateShape = {
  transactionId: z.string(),
  ...entryFields,
  payee: nullableText(100, "Merchant or counterparty"),
  description: nullableText(200, "Description"),
  note: nullableText(500, "Note"),
  date: when.date,
  time: z.string().nullable().optional().describe("Local time HH:MM; null clears it"),
};

const MONEY_FIELDS = ["kind", "amount", "currency", "rate", "baseAmount", "account", "fundingAccount", "items", "lines"] as const;

export const updateTransaction: WriteTool<typeof updateShape> = {
  kind: "write",
  name: "update_transaction",
  title: "Correct a transaction",
  description:
    "Change any field of a transaction. Money: amount or account alone changes a single-category transaction; items replaces all categories; lines replaces every line. Your own need member; someone else's need admin.",
  minRole: "member",
  input: updateShape,
  async plan(ctx, input) {
    const before = await loadEntry(ctx, input.transactionId);
    if (before.txn.deletedAt) throw new SpaceError("conflict", "That transaction is deleted; undo_last restores it.");
    assertCanEdit(ctx, before.txn);
    const chart = await Chart.load(ctx);
    const touchesMoney = MONEY_FIELDS.some((field) => input[field] !== undefined);
    let lines = before.lines;
    let kind = before.txn.kind;
    const statements: D1PreparedStatement[] = [];
    if (touchesMoney) {
      const spec = mergeSpec(ctx, chart, before, input);
      const built = buildLines(ctx, chart, spec);
      lines = built.lines;
      statements.push(...built.extra);
      kind = before.txn.kind === "opening" && spec.kind === "journal" ? "opening" : spec.kind;
    }
    const pick = <K extends "payee" | "description" | "note">(key: K) => (input[key] === undefined ? before.txn[key] : input[key] ?? null);
    const after: Entry = {
      txn: {
        ...before.txn,
        ...parseWhen(input.date, input.time),
        kind,
        payee: pick("payee"),
        description: pick("description"),
        note: pick("note"),
        tags: input.tags === undefined ? before.txn.tags : cleanTags(input.tags),
        updatedBy: ctx.actor.userId,
        updatedAt: ctx.now.getTime(),
      },
      lines,
    };
    statements.push(writeTxn(ctx.env, after.txn));
    if (touchesMoney) statements.push(...replaceLines(ctx.env, after));
    return {
      statements,
      result: { transaction: presentEntry(ctx, chart, after, await memberNames(ctx)) },
      activity: {
        entityType: TXN_ENTITY,
        entityId: before.txn.id,
        action: "update",
        summary: t(ctx).updated(ctx.actor.displayName, `${after.txn.date} ${describe(ctx, chart, after)}`),
        data: { before: snapshot(before), after: snapshot(after) },
      },
    };
  },
};

export const deleteTransaction: WriteTool<{ transactionId: z.ZodString }> = {
  kind: "write",
  name: "delete_transaction",
  title: "Delete a transaction",
  description: "Soft-delete a transaction (undo_last restores it). Your own need member; someone else's need admin.",
  minRole: "member",
  destructive: true,
  input: { transactionId: z.string() },
  async plan(ctx, input) {
    const before = await loadEntry(ctx, input.transactionId);
    if (before.txn.deletedAt) throw new SpaceError("conflict", "That transaction is already deleted.");
    assertCanEdit(ctx, before.txn);
    const chart = await Chart.load(ctx);
    const after: Entry = { ...before, txn: { ...before.txn, deletedAt: ctx.now.getTime(), updatedBy: ctx.actor.userId, updatedAt: ctx.now.getTime() } };
    return deletePlan(ctx, chart, before, after, releaseBlobs(ctx, ref(before.txn.id)));
  },
};

/** Shared with undo: soft delete plus the activity line. Attachment release hooks in here. */
export function deletePlan(ctx: ToolContext, chart: Chart, before: Entry, after: Entry, extra: D1PreparedStatement[] = []): WritePlan {
  return {
    statements: [writeTxn(ctx.env, after.txn), ...extra],
    result: { deleted: { id: after.txn.id, date: after.txn.date, summary: describe(ctx, chart, after) } },
    activity: {
      entityType: TXN_ENTITY,
      entityId: after.txn.id,
      action: "delete",
      summary: t(ctx).deleted(ctx.actor.displayName, `${after.txn.date} ${describe(ctx, chart, after)}`),
      data: { before: snapshot(before), after: snapshot(after) },
    },
  };
}

/** Restores a transaction to an earlier snapshot (undo of an update or delete). */
export function restoreStatements(ctx: ToolContext, restored: Entry): D1PreparedStatement[] {
  return [writeTxn(ctx.env, restored.txn), ...replaceLines(ctx.env, restored)];
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

const listShape = {
  from: z.iso.date().optional().describe("First day, YYYY-MM-DD"),
  to: z.iso.date().optional().describe("Last day, YYYY-MM-DD"),
  account: z.string().optional().describe("Only transactions touching this account or its sub-accounts"),
  kind: z.enum(TXN_KINDS).optional(),
  tag: z.string().optional(),
  query: z.string().trim().min(1).max(100).optional().describe("Words in the payee, description, note or a line memo"),
  minAmount: z.string().optional().describe("Total at least this much (base currency)"),
  maxAmount: z.string().optional().describe("Total at most this much (base currency)"),
  recordedBy: z.string().optional().describe("Member's display name or user id"),
  includeDeleted: z.boolean().default(false),
  limit: z.number().int().min(1).max(200).default(30),
  offset: z.number().int().min(0).default(0),
};

export const listTransactions: ReadTool<typeof listShape> = {
  kind: "read",
  name: "list_transactions",
  title: "List transactions",
  description: "Transactions newest first with their lines, filtered by day range, account (sub-accounts included), kind, tag, words, total and who recorded them. Paged by offset.",
  minRole: "viewer",
  input: listShape,
  async run(ctx, input) {
    const chart = await Chart.load(ctx);
    const names = await memberNames(ctx);
    const base = settingsOf(ctx).baseCurrency;
    const where = ["t.space_id = ?"];
    const binds: unknown[] = [ctx.space.id];
    if (!input.includeDeleted) where.push("t.deleted_at IS NULL");
    if (input.from) where.push("t.date >= ?") && binds.push(input.from);
    if (input.to) where.push("t.date <= ?") && binds.push(input.to);
    if (input.kind) where.push("t.kind = ?") && binds.push(input.kind);
    if (input.account) {
      const ids = [...chart.subtree(chart.resolve(input.account).id)];
      where.push("EXISTS (SELECT 1 FROM ledger_line l WHERE l.txn_id = t.id AND l.account_id IN (SELECT value FROM json_each(?)))");
      binds.push(JSON.stringify(ids));
    }
    if (input.tag) where.push("EXISTS (SELECT 1 FROM json_each(t.tags) WHERE value = ?)") && binds.push(input.tag.replace(/^[#＃]/, ""));
    if (input.query) {
      const like = `%${input.query.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      where.push(
        "(t.payee LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\' OR t.note LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM ledger_line l WHERE l.txn_id = t.id AND l.memo LIKE ? ESCAPE '\\'))",
      );
      binds.push(like, like, like, like);
    }
    const total = "(SELECT COALESCE(SUM(CASE WHEN l.base_amount > 0 THEN l.base_amount ELSE 0 END), 0) FROM ledger_line l WHERE l.txn_id = t.id)";
    if (input.minAmount) where.push(`${total} >= ?`) && binds.push(parseAmount(input.minAmount, base, "minAmount", { allowZero: true }));
    if (input.maxAmount) where.push(`${total} <= ?`) && binds.push(parseAmount(input.maxAmount, base, "maxAmount", { allowZero: true }));
    if (input.recordedBy) {
      const wanted = input.recordedBy.trim();
      const userIds = [...names].filter(([id, name]) => id === wanted || name === wanted).map(([id]) => id);
      if (!userIds.length) throw new SpaceError("invalid_input", `No member called "${wanted}" in this space.`);
      where.push("t.created_by IN (SELECT value FROM json_each(?))");
      binds.push(JSON.stringify(userIds));
    }
    const rows = await ctx.env.DB.prepare(
      `SELECT ${TXN_COLUMNS.split(", ").map((c) => `t.${c}`).join(", ")} FROM ledger_txn t WHERE ${where.join(" AND ")}
       ORDER BY t.date DESC, COALESCE(t.time, '') DESC, t.created_at DESC LIMIT ? OFFSET ?`,
    )
      .bind(...binds, input.limit + 1, input.offset)
      .all<Parameters<typeof txnFromRow>[0]>();
    const page = rows.results.slice(0, input.limit).map(txnFromRow);
    const lines = await loadLines(ctx.env, ctx.space.id, page.map((x) => x.id));
    const attachments = await attachmentsOf(ctx.env, ctx.space.id, page.map((x) => x.id));
    return {
      transactions: page.map((txn) => presentEntry(ctx, chart, { txn, lines: lines.get(txn.id) ?? [] }, names, { attachments: attachments.get(txn.id) ?? [] })),
      hasMore: rows.results.length > input.limit,
      nextOffset: rows.results.length > input.limit ? input.offset + input.limit : null,
    };
  },
};

export const getTransaction: ReadTool<{ transactionId: z.ZodString }> = {
  kind: "read",
  name: "get_transaction",
  title: "Get a transaction",
  description: "One transaction with all its lines, who recorded it and how.",
  minRole: "viewer",
  input: { transactionId: z.string() },
  async run(ctx, input) {
    const entry = await loadEntry(ctx, input.transactionId);
    const attachments = (await attachmentsOf(ctx.env, ctx.space.id, [entry.txn.id])).get(entry.txn.id) ?? [];
    return { transaction: presentEntry(ctx, await Chart.load(ctx), entry, await memberNames(ctx), { attachments }) };
  },
};
