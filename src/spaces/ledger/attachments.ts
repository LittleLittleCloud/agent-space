// Receipts and other attachments: platform blobs referenced as { type: "ledger.txn", id: txnId }.

import * as z from "zod/v4";

import type { Env } from "../../env";
import { blobUrl, MAX_RESULT_IMAGES } from "../../platform/blobs";
import { SpaceError } from "../../platform/errors";
import { attachBlobs, blobInput, type BlobView, claimBlobs, type ReadTool, type ToolContext, type WritePlan, type WriteTool, withImages } from "../../platform/space-type";
import { Chart, memberNames, t } from "./core";
import { assertCanEdit, describe, type Entry, loadEntry, presentEntry, RECEIPT_REF, TXN_ENTITY } from "./entries";

export const MAX_ATTACHMENTS = 10;
export const ATTACHMENT_KINDS = ["image", "document"] as const;

export const attachmentFields = {
  receipt: blobInput({ kinds: ATTACHMENT_KINDS })
    .optional()
    .describe("The receipt photo or invoice PDF, inline as base64 (≤ 5 MB). It is attached to the transaction; larger files go through get_upload_page."),
  attachmentBlobIds: z.array(z.string()).max(MAX_ATTACHMENTS).optional().describe("Files the user already uploaded in the web app (blob ids)"),
  allowDuplicate: z.boolean().default(false).describe("Record it even though the same receipt image is already on another transaction (duplicate_receipt)"),
};

export type Attachment = { blobId: string; kind: "image" | "document"; urls: { thumb?: string; display?: string; orig?: string } };

function attachmentView(spaceId: string, blobId: string, kind: string): Attachment {
  return kind === "image"
    ? { blobId, kind: "image", urls: { thumb: blobUrl(spaceId, blobId, "thumb"), display: blobUrl(spaceId, blobId, "display") } }
    : { blobId, kind: "document", urls: { orig: blobUrl(spaceId, blobId, "orig") } };
}

/** Live attachments of many transactions, oldest first. */
export async function attachmentsOf(env: Env, spaceId: string, txnIds: string[]): Promise<Map<string, Attachment[]>> {
  const grouped = new Map<string, Attachment[]>(txnIds.map((id) => [id, []]));
  if (!txnIds.length) return grouped;
  const rows = await env.DB.prepare(
    `SELECT r.ref_id, r.blob_id, b.kind FROM blob_ref r JOIN blob b ON b.id = r.blob_id
     WHERE r.space_id = ? AND r.ref_type = ? AND r.released_at IS NULL AND b.ready_at IS NOT NULL AND r.ref_id IN (SELECT value FROM json_each(?))
     ORDER BY r.attached_at, b.created_at`,
  )
    .bind(spaceId, RECEIPT_REF, JSON.stringify(txnIds))
    .all<{ ref_id: string; blob_id: string; kind: string }>();
  for (const r of rows.results) grouped.get(r.ref_id)?.push(attachmentView(spaceId, r.blob_id, r.kind));
  return grouped;
}

/**
 * Checks the files a write wants to attach: uploaded by the caller, images,
 * unused, and (unless allowDuplicate) not a receipt already on a live
 * transaction. Re-sending a receipt stores a new blob with the same sha256,
 * which is how a repeat shows up.
 */
export async function claimAttachments(ctx: ToolContext, blobIds: string[], options: { allowDuplicate: boolean; existing?: number }): Promise<BlobView[]> {
  if (!blobIds.length) return [];
  if ((options.existing ?? 0) + blobIds.length > MAX_ATTACHMENTS) throw new SpaceError("invalid_input", `A transaction holds at most ${MAX_ATTACHMENTS} attachments.`);
  const views = await claimBlobs(ctx, blobIds, { kinds: ATTACHMENT_KINDS, max: MAX_ATTACHMENTS });
  if (options.allowDuplicate) return views;
  const dup = await ctx.env.DB.prepare(
    `SELECT r.ref_id FROM blob b JOIN blob_ref r ON r.blob_id = b.id JOIN ledger_txn t ON t.id = r.ref_id
     WHERE b.space_id = ? AND r.ref_type = ? AND r.released_at IS NULL AND t.deleted_at IS NULL
       AND b.sha256 IN (SELECT sha256 FROM blob WHERE space_id = ? AND id IN (SELECT value FROM json_each(?)))
     ORDER BY t.created_at DESC LIMIT 1`,
  )
    .bind(ctx.space.id, RECEIPT_REF, ctx.space.id, JSON.stringify(blobIds))
    .first<{ ref_id: string }>();
  if (!dup) return views;
  const entry = await loadEntry(ctx, dup.ref_id);
  const chart = await Chart.load(ctx);
  throw new SpaceError(
    "conflict",
    `This receipt is already recorded: ${entry.txn.date} ${describe(ctx, chart, entry)}. If it really is another purchase, retry with allowDuplicate: true.`,
    { reason: "duplicate_receipt", transaction: presentEntry(ctx, chart, entry, await memberNames(ctx)) },
  );
}

export const ref = (txnId: string) => ({ type: RECEIPT_REF, id: txnId });

/** Release or restore specific attachments (one file, not the whole record). */
function setReleased(ctx: ToolContext, txnId: string, blobIds: string[], released: boolean): D1PreparedStatement {
  return ctx.env.DB.prepare(
    `UPDATE blob_ref SET released_at = ? WHERE space_id = ? AND ref_type = ? AND ref_id = ? AND blob_id IN (SELECT value FROM json_each(?))
     ${released ? "AND released_at IS NULL" : "AND blob_id IN (SELECT id FROM blob WHERE ready_at IS NOT NULL)"}`,
  ).bind(released ? ctx.now.getTime() : null, ctx.space.id, RECEIPT_REF, txnId, JSON.stringify(blobIds));
}

async function presentWithAttachments(ctx: ToolContext, entry: Entry, pendingBlobIds: string[] = []) {
  const chart = await Chart.load(ctx);
  const existing = (await attachmentsOf(ctx.env, ctx.space.id, [entry.txn.id])).get(entry.txn.id) ?? [];
  const kinds = pendingBlobIds.length
    ? new Map(
        (await ctx.env.DB.prepare("SELECT id, kind FROM blob WHERE space_id = ? AND id IN (SELECT value FROM json_each(?))").bind(ctx.space.id, JSON.stringify(pendingBlobIds)).all<{ id: string; kind: string }>()).results.map((r) => [r.id, r.kind]),
      )
    : new Map<string, string>();
  const pending = pendingBlobIds.map((blobId) => attachmentView(ctx.space.id, blobId, kinds.get(blobId) ?? "image"));
  const attachments = [...existing, ...pending];
  return { ...presentEntry(ctx, chart, entry, await memberNames(ctx)), attachments };
}

const addShape = {
  transactionId: z.string(),
  receipt: attachmentFields.receipt,
  attachmentBlobIds: attachmentFields.attachmentBlobIds,
  allowDuplicate: attachmentFields.allowDuplicate,
};

export const addAttachment: WriteTool<typeof addShape> = {
  kind: "write",
  name: "add_attachment",
  title: "Attach a receipt",
  description: "Attach a receipt photo or invoice PDF to an existing transaction: receipt inline (≤ 5 MB), or attachmentBlobIds the user uploaded. Up to 10 per transaction.",
  minRole: "member",
  input: addShape,
  async plan(ctx, input): Promise<WritePlan> {
    const entry = await loadEntry(ctx, input.transactionId);
    if (entry.txn.deletedAt) throw new SpaceError("conflict", "That transaction is deleted.");
    assertCanEdit(ctx, entry.txn);
    const blobIds = [...(input.receipt ? [input.receipt] : []), ...(input.attachmentBlobIds ?? [])];
    if (!blobIds.length) throw new SpaceError("invalid_input", "Pass receipt or attachmentBlobIds.");
    const existing = (await attachmentsOf(ctx.env, ctx.space.id, [entry.txn.id])).get(entry.txn.id)?.length ?? 0;
    await claimAttachments(ctx, blobIds, { allowDuplicate: input.allowDuplicate, existing });
    const chart = await Chart.load(ctx);
    return {
      statements: attachBlobs(ctx, blobIds, ref(entry.txn.id)),
      result: { transaction: await presentWithAttachments(ctx, entry, blobIds) },
      activity: {
        entityType: TXN_ENTITY,
        entityId: entry.txn.id,
        action: "attach",
        summary: t(ctx).attached(ctx.actor.displayName, `${entry.txn.date} ${describe(ctx, chart, entry)}`),
        data: { after: { blobIds } },
      },
    };
  },
};

export const removeAttachment: WriteTool<{ transactionId: z.ZodString; blobId: z.ZodString }> = {
  kind: "write",
  name: "remove_attachment",
  title: "Remove an attachment",
  description: "Take one attachment off a transaction (undo_last puts it back within 30 days).",
  minRole: "member",
  destructive: true,
  input: { transactionId: z.string(), blobId: z.string() },
  async plan(ctx, input): Promise<WritePlan> {
    const entry = await loadEntry(ctx, input.transactionId);
    assertCanEdit(ctx, entry.txn);
    const current = (await attachmentsOf(ctx.env, ctx.space.id, [entry.txn.id])).get(entry.txn.id) ?? [];
    if (!current.some((a) => a.blobId === input.blobId)) throw new SpaceError("not_found", "That file is not attached to this transaction.");
    const chart = await Chart.load(ctx);
    return {
      statements: [setReleased(ctx, entry.txn.id, [input.blobId], true)],
      result: { removed: input.blobId, remaining: current.length - 1 },
      activity: {
        entityType: TXN_ENTITY,
        entityId: entry.txn.id,
        action: "detach",
        summary: t(ctx).detached(ctx.actor.displayName, `${entry.txn.date} ${describe(ctx, chart, entry)}`),
        data: { before: { blobIds: [input.blobId] } },
      },
    };
  },
};

/** undo_last for attach / detach. */
export function undoAttachmentChange(ctx: ToolContext, target: { seq: number; action: string; entityId: string; summary: string; data: string }): WritePlan {
  const data = JSON.parse(target.data) as { before?: { blobIds: string[] }; after?: { blobIds: string[] } };
  const statement =
    target.action === "attach"
      ? ctx.env.DB.prepare(`DELETE FROM blob_ref WHERE space_id = ? AND ref_type = ? AND ref_id = ? AND blob_id IN (SELECT value FROM json_each(?))`).bind(
          ctx.space.id,
          RECEIPT_REF,
          target.entityId,
          JSON.stringify(data.after?.blobIds ?? []),
        )
      : setReleased(ctx, target.entityId, data.before?.blobIds ?? [], false);
  return {
    statements: [statement],
    result: { undid: target.summary },
    activity: {
      entityType: TXN_ENTITY,
      entityId: target.entityId,
      action: "undo",
      summary: t(ctx).undone(ctx.actor.displayName, target.summary),
      data: { undoesSeq: target.seq },
    },
  };
}

export const getAttachment: ReadTool<{ transactionId: z.ZodString }> = {
  kind: "read",
  name: "get_attachment",
  title: "See a transaction's receipts",
  description: `The receipt images of a transaction (up to ${MAX_RESULT_IMAGES}, display size) with the transaction itself, e.g. to check what was bought.`,
  minRole: "viewer",
  input: { transactionId: z.string() },
  async run(ctx, input) {
    const entry = await loadEntry(ctx, input.transactionId);
    const transaction = await presentWithAttachments(ctx, entry);
    const images = transaction.attachments.filter((a) => a.kind === "image");
    return withImages(
      { transaction, shown: Math.min(images.length, MAX_RESULT_IMAGES), total: transaction.attachments.length, ...(images.length < transaction.attachments.length ? { note: "PDF attachments are listed with their urls but not shown as images." } : {}) },
      images.slice(0, MAX_RESULT_IMAGES).map((a) => ({ blobId: a.blobId, variant: "display" as const })),
    );
  },
};

export const getUploadPage: ReadTool<{ transactionId: z.ZodOptional<z.ZodString> }> = {
  kind: "read",
  name: "get_upload_page",
  title: "Link to upload a receipt",
  description:
    "A link for the user to upload receipt photos from their phone or computer: to an existing transaction (transactionId), or to start a new one. Use it when an image is too large to pass inline or the user's client can't send it to you.",
  minRole: "member",
  input: { transactionId: z.string().optional() },
  async run(ctx, input) {
    if (input.transactionId) await loadEntry(ctx, input.transactionId);
    const path = input.transactionId ? `/spaces/${ctx.space.id}/transactions?upload=${encodeURIComponent(input.transactionId)}` : `/spaces/${ctx.space.id}?add=1`;
    return { url: new URL(path, ctx.env.APP_URL).toString(), maxAttachments: MAX_ATTACHMENTS };
  },
};

export { setReleased };
