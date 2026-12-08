import { describe, expect, it } from "vitest";

// @ts-expect-error: a browser module without type declarations.
import { parseCsv, toImportRows } from "../public/types/ledger-csv.js";
import { addMember, apiCall, BASE, connectAgent, createLedgerSpace, request, rpc, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string; reason?: string; invalidRows?: unknown[] } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

const PDF = new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n") as Uint8Array<ArrayBuffer>;

describe("ledger import", () => {
  const rows = [
    { date: "2026-11-02T08:15", amount: "18", account: "交通", fundingAccount: "微信", payee: "地铁", importKey: "wechat:1001" },
    { date: "2026-11-02", amount: "236.5", account: "食品", fundingAccount: "微信", payee: "山姆", importKey: "wechat:1002" },
    { date: "2026-11-03", kind: "income", amount: "88", account: "其他收入", fundingAccount: "微信", payee: "红包", importKey: "wechat:1003" },
  ];

  it("dry-runs, imports, skips duplicates on a re-run, and undoes as one", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    // Already entered by hand: same day, total and payee.
    await tool(mom, spaceId, "add_transaction", { date: "2026-11-02", amount: "236.50", account: "食品", fundingAccount: "微信", payee: "山姆" });

    const dry = await tool(mom, spaceId, "import_transactions", { transactions: rows, dryRun: true });
    expect(dry.status, JSON.stringify(dry.body)).toBe(200);
    expect(dry.body.result).toMatchObject({ dryRun: true, imported: 0, wouldImport: 2, duplicates: 1, invalid: 0 });
    expect(dry.body.result.rows[0].transaction).toMatchObject({ date: "2026-11-02", time: "08:15", payee: "地铁" });

    const real = await tool(mom, spaceId, "import_transactions", { transactions: rows });
    expect(real.body.result).toMatchObject({ imported: 2, duplicates: 1 });
    expect((await tool(mom, spaceId, "import_transactions", { transactions: rows })).body.result).toMatchObject({ imported: 0, duplicates: 3 });
    expect((await tool(mom, spaceId, "list_transactions")).body.result.transactions).toHaveLength(3);
    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${spaceId}/activity`);
    expect(activity.body.items.some((i) => i.summary === "妈妈 导入了 2 笔历史账目")).toBe(true);

    expect((await tool(mom, spaceId, "undo_last")).body.result.removed).toBe(2);
    expect((await tool(mom, spaceId, "list_transactions")).body.result.transactions).toHaveLength(1);
  });

  it("keeps two same-day rides with different source ids", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const ride = (id: string) => ({ date: "2026-11-02", amount: "3", account: "交通", fundingAccount: "微信", payee: "地铁", importKey: `wechat:${id}` });
    expect((await tool(mom, spaceId, "import_transactions", { transactions: [ride("a"), ride("b")] })).body.result).toMatchObject({ imported: 2, duplicates: 0 });
    expect((await tool(mom, spaceId, "import_transactions", { transactions: [ride("a"), ride("c")] })).body.result).toMatchObject({ imported: 1, duplicates: 1 });
  });

  it("is atomic unless told otherwise", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const bad = [...rows, { date: "2026-11-04", amount: "5", account: "不存在的分类", fundingAccount: "微信" }];
    const atomic = await tool(mom, spaceId, "import_transactions", { transactions: bad });
    expect(atomic.status).toBe(400);
    expect(atomic.body.error?.invalidRows).toHaveLength(1);
    const partial = await tool(mom, spaceId, "import_transactions", { transactions: bad, atomic: false });
    expect(partial.body.result).toMatchObject({ imported: 3, invalid: 1 });
  });

  it("turns WeChat Pay and Alipay statements into rows", () => {
    const wechat = [
      "微信支付账单明细,,,,,,,,,,",
      "----------------------微信支付账单明细列表--------------------,,,,,,,,,,",
      "交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注",
      '2026-11-02 08:15:22,商户消费,地铁,"乘车,单程",支出,¥18.00,零钱,支付成功,1001,M1,/',
      "2026-11-03 12:00:00,微信红包,张三,/,收入,¥88.00,/,已存入零钱,1003,/,/",
      "2026-11-03 13:00:00,零钱提现,/,/,/,¥100.00,/,提现已到账,1004,/,/",
    ].join("\n");
    const options = { funding: "微信", expenseCategory: "其他支出", incomeCategory: "其他收入" };
    const w = toImportRows(wechat, options);
    expect(w.source).toBe("wechat");
    expect(w.rows).toEqual([
      { kind: "expense", amount: "18.00", date: "2026-11-02", time: "08:15", account: "其他支出", fundingAccount: "微信", payee: "地铁", description: "乘车,单程", importKey: "wechat:1001" },
      { kind: "income", amount: "88.00", date: "2026-11-03", time: "12:00", account: "其他收入", fundingAccount: "微信", payee: "张三", importKey: "wechat:1003" },
    ]);

    const alipay = ["交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注", "2026/11/05 19:30:01,餐饮美食,肯德基,k***,套餐,支出,45.50,花呗,交易成功,A9,B9,", "2026/11/06 10:00:00,日用百货,超市,s***,退货,支出,30.00,余额,交易关闭,A10,B10,"].join("\r\n");
    const a = toImportRows(alipay, { ...options, funding: "支付宝" });
    expect(a.source).toBe("alipay");
    expect(a.rows).toEqual([{ kind: "expense", amount: "45.50", date: "2026-11-05", time: "19:30", account: "其他支出", fundingAccount: "支付宝", payee: "肯德基", description: "套餐", importKey: "alipay:A9" }]);

    expect(parseCsv('a,"b ""c""",d\r\n1,2,3')).toEqual([["a", 'b "c"', "d"], ["1", "2", "3"]]);
    const plain = toImportRows("date,amount,payee,category\n2026-11-07,-12.5,Coffee,餐饮\n2026-11-08,300,Refund,", options);
    expect(plain.rows.map((r: { kind: string; amount: string; account: string }) => [r.kind, r.amount, r.account])).toEqual([["expense", "12.5", "餐饮"], ["income", "300", "其他收入"]]);
  });
});

describe("ledger merge accounts", () => {
  it("moves lines, sub-accounts and defaults, archives the old account, and undoes", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    await tool(mom, spaceId, "create_account", { name: "招行", parent: "信用卡" });
    await tool(mom, spaceId, "create_account", { name: "招商信用卡", type: "liability" });
    await tool(mom, spaceId, "create_account", { name: "附属卡", parent: "招商信用卡" });
    await tool(mom, spaceId, "add_transaction", { amount: "100", account: "餐饮", fundingAccount: "负债:信用卡:招行" });
    await tool(mom, spaceId, "add_transaction", { amount: "50", account: "日用", fundingAccount: "负债:招商信用卡" });
    await tool(dad, spaceId, "set_ledger_settings", { defaultAccount: "负债:招商信用卡" });

    expect((await tool(dad, spaceId, "merge_accounts", { from: "负债:招商信用卡", into: "负债:信用卡:招行" })).status).toBe(403);
    expect((await tool(mom, spaceId, "merge_accounts", { from: "负债:招商信用卡", into: "餐饮" })).status).toBe(400);
    const merged = await tool(mom, spaceId, "merge_accounts", { from: "负债:招商信用卡", into: "负债:信用卡:招行" });
    expect(merged.status, JSON.stringify(merged.body)).toBe(200);
    expect(merged.body.result).toMatchObject({ linesMoved: 1, subAccountsMoved: 1 });

    const accounts = (await tool(mom, spaceId, "list_accounts", { includeArchived: true })).body.result.accounts;
    const byPath = Object.fromEntries(accounts.map((a: { path: string; balance: string; archived: boolean }) => [a.path, a]));
    expect(byPath["负债:信用卡:招行"].balance).toBe("150.00");
    expect(byPath["负债:信用卡:招行:附属卡"]).toBeTruthy();
    expect(byPath["负债:招商信用卡"].archived).toBe(true);
    // Dad's default followed the merge.
    expect((await tool(dad, spaceId, "add_transaction", { amount: "9", account: "交通" })).body.result.transaction.lines[1].account.path).toBe("负债:信用卡:招行");

    await tool(dad, spaceId, "undo_last");
    expect((await tool(mom, spaceId, "undo_last")).status).toBe(200);
    const after = Object.fromEntries((await tool(mom, spaceId, "list_accounts")).body.result.accounts.map((a: { path: string; balance: string }) => [a.path, a.balance]));
    expect(after["负债:招商信用卡"]).toBe("50.00");
    expect(after["负债:信用卡:招行"]).toBe("100.00");
    expect(after["负债:招商信用卡:附属卡"]).toBe("0.00");
  });
});

describe("ledger PDF invoices", () => {
  it("attaches a PDF uploaded in the web app and lists it without image content", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const uploaded = await request(`/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { cookie: mom.cookie, origin: BASE, "content-type": "application/pdf" }, body: PDF });
    expect(uploaded.status, await uploaded.clone().text()).toBe(201);
    const { blobId } = await uploaded.json<{ blobId: string }>();
    const res = await tool(mom, spaceId, "add_transaction", { amount: "1999", account: "日用", fundingAccount: "信用卡", payee: "京东", attachmentBlobIds: [blobId] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const got = await tool(mom, spaceId, "get_transaction", { transactionId: res.body.result.transaction.id });
    expect(got.body.result.transaction.attachments).toEqual([{ blobId, kind: "document", urls: { orig: `/api/spaces/${spaceId}/blobs/${blobId}/orig` } }]);

    const token = await connectAgent(mom, spaceId, "Claude");
    const response = await rpc(token, `/mcp/spaces/${spaceId}`, "tools/call", { name: "get_attachment", arguments: { transactionId: res.body.result.transaction.id } });
    const body = await response.json<{ result: { content: { type: string; text?: string }[] } }>();
    expect(body.result.content.map((c) => c.type)).toEqual(["text"]);
    expect(JSON.parse(body.result.content[0]!.text!).note).toMatch(/PDF/);
  });
});
