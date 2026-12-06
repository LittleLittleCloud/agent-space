import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { JPEG_WITH_GPS_BASE64 } from "./fixtures/images";
import { addMember, apiCall, connectAgent, createLedgerSpace, request, rpc, signUp, type TestUser } from "./helpers";

const JPEG = Uint8Array.from(atob(JPEG_WITH_GPS_BASE64), (c) => c.charCodeAt(0));
/** A distinct image each time: the same JPEG with a trailing byte. */
const receiptPhoto = (n: number) => ({ data: btoa(String.fromCharCode(...JPEG, n)), mimeType: "image/jpeg" });

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string; reason?: string; transaction?: { id: string } } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

const receiptPurchase = (photo: { data: string; mimeType: string }) => ({
  payee: "盒马",
  amount: "200",
  fundingAccount: "信用卡",
  items: [
    { account: "日用", amount: "120" },
    { account: "食品", amount: "80" },
  ],
  receipt: photo,
});

describe("ledger receipts", () => {
  it("attaches the receipt, shows it on reads and in the activity line", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const res = await tool(mom, spaceId, "add_transaction", receiptPurchase(receiptPhoto(1)));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const id = res.body.result.transaction.id;
    expect(res.body.result.transaction.attachments).toHaveLength(1);

    const got = await tool(mom, spaceId, "get_transaction", { transactionId: id });
    const [attachment] = got.body.result.transaction.attachments;
    expect(attachment.urls.thumb).toBe(`/api/spaces/${spaceId}/blobs/${attachment.blobId}/thumb`);
    const listed = await tool(mom, spaceId, "list_transactions");
    expect(listed.body.result.transactions[0].attachments).toHaveLength(1);
    const image = await request(attachment.urls.thumb, { headers: { cookie: mom.cookie } });
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/webp");

    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${spaceId}/activity`);
    expect(activity.body.items[0]!.summary).toBe("妈妈 记了一笔支出：盒马 ¥200.00（日用、食品），附小票");
  });

  it("refuses the same receipt twice unless allowDuplicate, and forgets deleted ones", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const first = await tool(mom, spaceId, "add_transaction", receiptPurchase(receiptPhoto(2)));
    const id = first.body.result.transaction.id;

    // Dad sends the same photo from his own agent.
    const again = await tool(dad, spaceId, "add_transaction", receiptPurchase(receiptPhoto(2)));
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({ reason: "duplicate_receipt", transaction: { id } });
    expect((await tool(mom, spaceId, "list_transactions")).body.result.transactions).toHaveLength(1);
    expect((await tool(dad, spaceId, "add_transaction", { ...receiptPurchase(receiptPhoto(2)), allowDuplicate: true })).status).toBe(200);
    await tool(dad, spaceId, "undo_last");

    // Deleting releases the receipt; undo brings it back.
    expect((await tool(mom, spaceId, "delete_transaction", { transactionId: id })).status).toBe(200);
    expect((await tool(mom, spaceId, "get_transaction", { transactionId: id })).body.result.transaction.attachments).toHaveLength(0);
    expect((await tool(mom, spaceId, "undo_last")).status).toBe(200);
    expect((await tool(mom, spaceId, "get_transaction", { transactionId: id })).body.result.transaction.attachments).toHaveLength(1);
  });

  it("adds and removes attachments, with undo", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const id = (await tool(mom, spaceId, "add_transaction", { amount: "86.90", account: "日用", fundingAccount: "信用卡" })).body.result.transaction.id;
    expect((await tool(dad, spaceId, "add_attachment", { transactionId: id, receipt: receiptPhoto(3) })).status).toBe(403);
    const added = await tool(mom, spaceId, "add_attachment", { transactionId: id, receipt: receiptPhoto(3) });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const blobId = added.body.result.transaction.attachments[0].blobId;
    expect((await tool(mom, spaceId, "remove_attachment", { transactionId: id, blobId })).status).toBe(200);
    expect((await tool(mom, spaceId, "get_transaction", { transactionId: id })).body.result.transaction.attachments).toHaveLength(0);
    expect((await tool(mom, spaceId, "undo_last")).status).toBe(200);
    expect((await tool(mom, spaceId, "get_transaction", { transactionId: id })).body.result.transaction.attachments).toHaveLength(1);
    expect((await tool(mom, spaceId, "undo_last")).status).toBe(200);
    expect((await tool(mom, spaceId, "get_transaction", { transactionId: id })).body.result.transaction.attachments).toHaveLength(0);

    const link = await tool(mom, spaceId, "get_upload_page", { transactionId: id });
    expect(link.body.result.url).toBe(`http://localhost:8787/spaces/${spaceId}/transactions?upload=${id}`);
  });

  it("pushes big purchases with the receipt as thumbnail, and shows agents the image", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    expect((await tool(mom, spaceId, "set_ledger_settings", { notifyMinAmount: "100" })).status).toBe(200);
    const small = await tool(mom, spaceId, "add_transaction", { amount: "35", account: "餐饮", fundingAccount: "微信" });
    const big = await tool(mom, spaceId, "add_transaction", receiptPurchase(receiptPhoto(4)));
    const rows = await env.DB.prepare("SELECT entity_id, notify, data FROM activity WHERE space_id = ? AND tool = 'add_transaction'").bind(spaceId).all<{ entity_id: string; notify: number; data: string }>();
    const byId = new Map(rows.results.map((r) => [r.entity_id, r]));
    expect(byId.get(small.body.result.transaction.id)?.notify).toBe(0);
    const pushed = byId.get(big.body.result.transaction.id)!;
    expect(pushed.notify).toBe(1);
    expect(JSON.parse(pushed.data).push).toEqual({ imageBlobId: big.body.result.transaction.attachments[0].blobId, path: `/spaces/${spaceId}/transactions` });

    const token = await connectAgent(mom, spaceId, "Claude");
    const response = await rpc(token, `/mcp/spaces/${spaceId}`, "tools/call", { name: "get_attachment", arguments: { transactionId: big.body.result.transaction.id } });
    const body = await response.json<{ result: { content: { type: string }[] } }>();
    expect(body.result.content.map((c) => c.type)).toEqual(["text", "image"]);
  });
});
