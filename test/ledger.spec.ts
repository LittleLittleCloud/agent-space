import { describe, expect, it } from "vitest";

import { addMember, apiCall, callTool, connectAgent, createLedgerSpace, listTools, request, signUp, type TestUser } from "./helpers";

type ToolResponse = { status: number; body: { result: any; error?: { code: string; message: string; reason?: string; candidates?: { path: string }[]; differences?: Record<string, string> } } };

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}): Promise<ToolResponse> {
  return apiCall(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

async function balances(user: TestUser, spaceId: string) {
  const res = await tool(user, spaceId, "get_balances");
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const byPath = Object.fromEntries([...res.body.result.accounts, ...res.body.result.categories].map((a: { path: string; balance: string }) => [a.path, a.balance]));
  return { ...res.body.result, byPath };
}

const linesOf = (txn: { lines: { account: { path: string }; amount: string }[] }) => txn.lines.map((l) => [l.account.path, l.amount]);

describe("ledger: accounts and the starter chart", () => {
  it("seeds a starter chart in the space's language", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const listed = await tool(mom, spaceId, "list_accounts");
    const paths = listed.body.result.accounts.map((a: { path: string }) => a.path);
    expect(paths).toEqual(expect.arrayContaining(["资产:现金", "资产:微信", "负债:信用卡", "收入:工资", "支出:餐饮", "支出:日用", "支出:食品", "权益:期初余额"]));
    expect(listed.body.result.baseCurrency).toBe("CNY");

    const en = await createLedgerSpace(mom, { locale: "en", settings: { baseCurrency: "usd" } });
    const enListed = await tool(mom, en, "list_accounts");
    expect(enListed.body.result.baseCurrency).toBe("USD");
    expect(enListed.body.result.accounts.map((a: { path: string }) => a.path)).toContain("Expenses:Groceries");
  });

  it("creates accounts with opening balances, and undo removes them", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const card = await tool(mom, spaceId, "create_account", { name: "招行", parent: "负债:信用卡", openingBalance: "5286.90" });
    expect(card.status, JSON.stringify(card.body)).toBe(200);
    expect(card.body.result.account).toMatchObject({ path: "负债:信用卡:招行", type: "liability", currency: "CNY" });
    const bank = await tool(mom, spaceId, "create_account", { name: "招商银行", type: "asset", openingBalance: "148200" });
    expect(bank.status).toBe(200);
    let b = await balances(mom, spaceId);
    expect(b.byPath["负债:信用卡:招行"]).toBe("5286.90");
    expect(b.byPath["负债:信用卡"]).toBe("5286.90");
    expect(b.byPath["资产:招商银行"]).toBe("148200.00");
    expect(b.totals.netWorth).toBe("142913.10");

    expect((await tool(mom, spaceId, "create_account", { name: "招行", parent: "信用卡" })).status).toBe(409);
    expect((await tool(mom, spaceId, "create_account", { name: "a:b", type: "asset" })).status).toBe(400);
    expect((await tool(mom, spaceId, "create_account", { name: "x", type: "expense", openingBalance: "5" })).status).toBe(400);

    const undone = await tool(mom, spaceId, "undo_last");
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    b = await balances(mom, spaceId);
    expect(b.byPath["资产:招商银行"]).toBeUndefined();
    expect(b.totals.netWorth).toBe("-5286.90");
  });

  it("lets admins rename, move and archive accounts, and keeps archived ones out of new entries", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    expect((await tool(dad, spaceId, "update_account", { account: "餐饮", name: "吃饭" })).status).toBe(403);
    const lunch = await tool(dad, spaceId, "create_account", { name: "午餐", parent: "餐饮" });
    expect(lunch.body.result.account.path).toBe("支出:餐饮:午餐");
    expect((await tool(mom, spaceId, "update_account", { account: "餐饮", parent: "午餐" })).status).toBe(400);
    expect((await tool(mom, spaceId, "update_account", { account: "午餐", parent: "资产:现金" })).status).toBe(400);
    const renamed = await tool(mom, spaceId, "update_account", { account: "支出:餐饮", name: "吃饭" });
    expect(renamed.body.result.account.path).toBe("支出:吃饭");
    expect((await tool(mom, spaceId, "update_account", { account: "娱乐", archived: true })).status).toBe(200);
    const blocked = await tool(mom, spaceId, "add_transaction", { amount: "50", account: "支出:娱乐", fundingAccount: "现金" });
    expect(blocked.body.error?.reason).toBe("archived_account");
    expect((await tool(mom, spaceId, "list_accounts")).body.result.accounts.some((a: { name: string }) => a.name === "娱乐")).toBe(false);
    expect((await tool(mom, spaceId, "undo_last")).status).toBe(200);
    expect((await tool(mom, spaceId, "add_transaction", { amount: "50", account: "支出:娱乐", fundingAccount: "现金" })).status).toBe(200);
  });
});

describe("ledger: recording", () => {
  it("records an expense from the shortcut form with a readable activity line", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const res = await tool(mom, spaceId, "add_transaction", { kind: "expense", amount: "35", account: "餐饮", fundingAccount: "微信", date: "2026-12-05T12:10" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const txn = res.body.result.transaction;
    expect(txn).toMatchObject({ kind: "expense", date: "2026-12-05", time: "12:10", amount: "35.00", currency: "CNY", recordedBy: "妈妈", recordedVia: "Web" });
    expect(linesOf(txn)).toEqual([["支出:餐饮", "35.00"], ["资产:微信", "-35.00"]]);
    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${spaceId}/activity`);
    expect(activity.body.items[0]!.summary).toBe("妈妈 记了一笔支出：餐饮 ¥35.00");
    const b = await balances(mom, spaceId);
    expect(b.byPath["资产:微信"]).toBe("-35.00");
  });

  it("splits a receipt over several categories and checks it adds up", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const items = [
      { account: "支出:日用", amount: "120", memo: "纸巾、洗衣液" },
      { account: "支出:食品", amount: "80" },
    ];
    const res = await tool(mom, spaceId, "add_transaction", { payee: "盒马", amount: "200", fundingAccount: "信用卡", items });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(linesOf(res.body.result.transaction)).toEqual([["支出:日用", "120.00"], ["支出:食品", "80.00"], ["负债:信用卡", "-200.00"]]);
    expect(res.body.result.transaction.lines[0].memo).toBe("纸巾、洗衣液");
    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${spaceId}/activity`);
    expect(activity.body.items[0]!.summary).toBe("妈妈 记了一笔支出：盒马 ¥200.00（日用、食品）");

    const mismatch = await tool(mom, spaceId, "add_transaction", { amount: "199", fundingAccount: "信用卡", items });
    expect(mismatch.body.error).toMatchObject({ reason: "items_mismatch" });
    const discounted = await tool(mom, spaceId, "add_transaction", { amount: "190", fundingAccount: "信用卡", items: [...items, { account: "支出:食品", amount: "-10", memo: "满减" }] });
    expect(discounted.status).toBe(200);
    const b = await balances(mom, spaceId);
    expect(b.byPath["负债:信用卡"]).toBe("390.00");
    expect(b.totals.expenses).toBe("390.00");
  });

  it("records income and transfers, which are not spending", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const pay = await tool(mom, spaceId, "add_transaction", { kind: "income", amount: "20000", account: "工资", fundingAccount: "银行卡" });
    expect(linesOf(pay.body.result.transaction)).toEqual([["资产:银行卡", "20000.00"], ["收入:工资", "-20000.00"]]);
    const move = await tool(mom, spaceId, "add_transaction", { kind: "transfer", amount: "3000", account: "信用卡", fundingAccount: "银行卡" });
    expect(linesOf(move.body.result.transaction)).toEqual([["负债:信用卡", "3000.00"], ["资产:银行卡", "-3000.00"]]);
    const b = await balances(mom, spaceId);
    expect(b.totals).toMatchObject({ income: "20000.00", expenses: "0.00", net: "20000.00", assets: "17000.00", liabilities: "-3000.00", netWorth: "20000.00" });
    expect((await tool(mom, spaceId, "add_transaction", { kind: "income", amount: "5", account: "餐饮", fundingAccount: "现金" })).body.error?.reason).toBe("wrong_account_type");
    expect((await tool(mom, spaceId, "add_transaction", { kind: "transfer", amount: "5", account: "现金", fundingAccount: "现金" })).status).toBe(400);
  });

  it("uses the member's default account when they don't say how they paid", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const missing = await tool(dad, spaceId, "add_transaction", { amount: "12", account: "交通" });
    expect(missing.body.error?.reason).toBe("funding_account_required");
    expect((await tool(dad, spaceId, "set_ledger_settings", { notifyMinAmount: "100" })).status).toBe(403);
    expect((await tool(dad, spaceId, "set_ledger_settings", { defaultAccount: "支付宝", forUserId: mom.id })).status).toBe(403);
    expect((await tool(dad, spaceId, "set_ledger_settings", { defaultAccount: "支付宝" })).status).toBe(200);
    const res = await tool(dad, spaceId, "add_transaction", { amount: "12", account: "交通" });
    expect(linesOf(res.body.result.transaction)).toEqual([["支出:交通", "12.00"], ["资产:支付宝", "-12.00"]]);
    expect((await tool(mom, spaceId, "add_transaction", { amount: "12", account: "交通" })).body.error?.reason).toBe("funding_account_required");
  });

  it("asks which account when a name is ambiguous", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    await tool(mom, spaceId, "create_account", { name: "招行", parent: "信用卡" });
    await tool(mom, spaceId, "create_account", { name: "招行", parent: "银行卡" });
    const res = await tool(mom, spaceId, "add_transaction", { amount: "10", account: "餐饮", fundingAccount: "招行" });
    expect(res.body.error?.reason).toBe("ambiguous_account");
    expect(res.body.error?.candidates?.map((c) => c.path).sort()).toEqual(["负债:信用卡:招行", "资产:银行卡:招行"]);
    expect((await tool(mom, spaceId, "add_transaction", { amount: "10", account: "餐饮", fundingAccount: "信用卡:招行" })).status).toBe(200);
    expect((await tool(mom, spaceId, "add_transaction", { amount: "10", account: "饭", fundingAccount: "现金" })).body.error?.reason).toBe("unknown_account");
  });

  it("takes explicit lines and rejects unbalanced ones and bad amounts", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const lines = [
      { account: "支出:医疗", amount: "300" },
      { account: "资产:现金", amount: "-200" },
      { account: "资产:微信", amount: "-100" },
    ];
    const ok = await tool(mom, spaceId, "add_transaction", { lines, description: "体检" });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.result.transaction.kind).toBe("journal");
    const bad = await tool(mom, spaceId, "add_transaction", { lines: [lines[0], lines[1]] });
    expect(bad.body.error).toMatchObject({ reason: "unbalanced", differences: { CNY: "100.00" } });
    expect((await tool(mom, spaceId, "add_transaction", { amount: "1.234", account: "餐饮", fundingAccount: "现金" })).status).toBe(400);
    expect((await tool(mom, spaceId, "add_transaction", { amount: "-5", account: "餐饮", fundingAccount: "现金" })).status).toBe(400);
    expect((await tool(mom, spaceId, "add_transaction", { amount: 35.5, account: "餐饮", fundingAccount: "现金" })).body.result.transaction.amount).toBe("35.50");
  });

  it("handles foreign currencies with a rate or the base amount", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const card = await tool(mom, spaceId, "create_account", { name: "Visa", type: "liability", currency: "USD" });
    expect(card.body.result.account.currency).toBe("USD");
    const noRate = await tool(mom, spaceId, "add_transaction", { amount: "10", account: "餐饮", fundingAccount: "Visa" });
    expect(noRate.body.error?.reason).toBe("rate_required");
    const res = await tool(mom, spaceId, "add_transaction", { amount: "10", account: "餐饮", fundingAccount: "Visa", baseAmount: "72.50" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result.transaction).toMatchObject({ amount: "10.00", currency: "USD", baseAmount: "72.50" });
    const wrong = await tool(mom, spaceId, "add_transaction", { amount: "10", currency: "EUR", account: "餐饮", fundingAccount: "Visa", rate: 7.8 });
    expect(wrong.body.error?.reason).toBe("currency_mismatch");

    // Buying dollars: two currencies balance in CNY; rate rounding goes to exchange differences.
    const fx = await tool(mom, spaceId, "add_transaction", {
      lines: [
        { account: "Visa", amount: "100", rate: 7.2345 },
        { account: "银行卡", amount: "-723.46" },
      ],
    });
    expect(fx.status, JSON.stringify(fx.body)).toBe(200);
    expect(linesOf(fx.body.result.transaction)).toEqual([["负债:Visa", "100.00"], ["资产:银行卡", "-723.46"], ["支出:汇兑损益", "0.01"]]);
    const b = await balances(mom, spaceId);
    expect(b.accounts.find((a: { path: string }) => a.path === "负债:Visa")).toMatchObject({ balance: "-90.00", currency: "USD" });
    expect((await tool(mom, spaceId, "set_ledger_settings", { baseCurrency: "USD" })).status).toBe(409);
  });
});

describe("ledger: corrections and permissions", () => {
  it("corrects the amount or category of a simple transaction and re-splits a receipt", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const id = (await tool(mom, spaceId, "add_transaction", { amount: "35", account: "餐饮", fundingAccount: "微信" })).body.result.transaction.id;
    const amount = await tool(mom, spaceId, "update_transaction", { transactionId: id, amount: "40" });
    expect(linesOf(amount.body.result.transaction)).toEqual([["支出:餐饮", "40.00"], ["资产:微信", "-40.00"]]);
    const category = await tool(mom, spaceId, "update_transaction", { transactionId: id, account: "食品", payee: "全家", tags: ["#宝宝"] });
    expect(linesOf(category.body.result.transaction)).toEqual([["支出:食品", "40.00"], ["资产:微信", "-40.00"]]);
    expect(category.body.result.transaction).toMatchObject({ payee: "全家", tags: ["宝宝"] });

    const split = (await tool(mom, spaceId, "add_transaction", { fundingAccount: "现金", items: [{ account: "日用", amount: "120" }, { account: "食品", amount: "80" }] })).body.result.transaction.id;
    expect((await tool(mom, spaceId, "update_transaction", { transactionId: split, amount: "210" })).body.error?.reason).toBe("items_required");
    const resplit = await tool(mom, spaceId, "update_transaction", { transactionId: split, items: [{ account: "日用", amount: "100" }, { account: "食品", amount: "100" }] });
    expect(linesOf(resplit.body.result.transaction)).toEqual([["支出:日用", "100.00"], ["支出:食品", "100.00"], ["资产:现金", "-200.00"]]);
    const card = await tool(mom, spaceId, "update_transaction", { transactionId: split, fundingAccount: "信用卡" });
    expect(card.body.result.transaction.lines[2].account.path).toBe("负债:信用卡");

    // undo walks back: funding, items, then the first transaction's category edit.
    await tool(mom, spaceId, "undo_last");
    const back = await tool(mom, spaceId, "undo_last");
    expect(linesOf(back.body.result.transaction)).toEqual([["支出:日用", "120.00"], ["支出:食品", "80.00"], ["资产:现金", "-200.00"]]);
  });

  it("deletes softly; undo restores; others' entries need admin; viewers read only", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const grandma = await addMember(mom, spaceId, "viewer", "外婆");
    const id = (await tool(mom, spaceId, "add_transaction", { amount: "88", account: "娱乐", fundingAccount: "现金" })).body.result.transaction.id;
    expect((await tool(grandma, spaceId, "add_transaction", { amount: "1", account: "娱乐", fundingAccount: "现金" })).status).toBe(403);
    expect((await tool(grandma, spaceId, "list_transactions")).body.result.transactions).toHaveLength(1);
    expect((await tool(dad, spaceId, "update_transaction", { transactionId: id, amount: "1" })).status).toBe(403);
    expect((await tool(dad, spaceId, "delete_transaction", { transactionId: id })).status).toBe(403);
    expect((await tool(mom, spaceId, "delete_transaction", { transactionId: id })).status).toBe(200);
    expect((await tool(mom, spaceId, "list_transactions")).body.result.transactions).toHaveLength(0);
    expect((await balances(mom, spaceId)).totals.expenses).toBe("0.00");
    expect((await tool(mom, spaceId, "undo_last")).status).toBe(200);
    expect((await tool(mom, spaceId, "get_transaction", { transactionId: id })).body.result.transaction.deleted).toBe(false);
    expect((await balances(mom, spaceId)).totals.expenses).toBe("88.00");
    // Undo of a create deletes it.
    await tool(dad, spaceId, "add_transaction", { amount: "9", account: "交通", fundingAccount: "现金" });
    expect((await tool(dad, spaceId, "undo_last")).status).toBe(200);
    expect((await tool(dad, spaceId, "undo_last")).body.error?.code).toBe("nothing_to_undo");
  });
});

describe("ledger: listing", () => {
  it("filters by days, account subtree, tag, words, amount and who recorded it", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    await tool(mom, spaceId, "create_account", { name: "午餐", parent: "餐饮" });
    await tool(mom, spaceId, "add_transaction", { amount: "35", account: "午餐", fundingAccount: "微信", date: "2026-12-01", payee: "沙县小吃" });
    await tool(mom, spaceId, "add_transaction", { amount: "200", fundingAccount: "信用卡", date: "2026-12-03", payee: "盒马", items: [{ account: "日用", amount: "120", memo: "洗衣液" }, { account: "食品", amount: "80" }], tags: ["家用"] });
    await tool(dad, spaceId, "add_transaction", { amount: "28", account: "交通", fundingAccount: "支付宝", date: "2026-12-04" });

    const ids = async (input: Record<string, unknown>) => {
      const res = await tool(mom, spaceId, "list_transactions", input);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.result.transactions.map((x: { payee: string | null; amount: string }) => x.payee ?? x.amount);
    };
    expect(await ids({})).toEqual(["28.00", "盒马", "沙县小吃"]);
    expect(await ids({ account: "支出:餐饮" })).toEqual(["沙县小吃"]);
    expect(await ids({ tag: "家用" })).toEqual(["盒马"]);
    expect(await ids({ query: "洗衣" })).toEqual(["盒马"]);
    expect(await ids({ minAmount: "30", maxAmount: "100" })).toEqual(["沙县小吃"]);
    expect(await ids({ recordedBy: "爸爸" })).toEqual(["28.00"]);
    expect(await ids({ from: "2026-12-02", to: "2026-12-03" })).toEqual(["盒马"]);
    const paged = await tool(mom, spaceId, "list_transactions", { limit: 2 });
    expect(paged.body.result).toMatchObject({ hasMore: true, nextOffset: 2 });
  });
});

describe("ledger: agents", () => {
  it("is served on its own URL, not the root endpoint, and records as the agent", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const token = await connectAgent(mom, "root", "Claude");
    expect((await listTools(token, "/mcp")).map((tool) => tool.name).filter((name) => name.startsWith("ledger_"))).toEqual([]);
    const path = `/mcp/spaces/${spaceId}`;
    const names = (await listTools(token, path)).map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(["add_transaction", "list_accounts", "get_balances", "undo_last"]));
    const res = await callTool(token, path, "add_transaction", { amount: "35", account: "餐饮", fundingAccount: "微信" });
    expect(res.isError, JSON.stringify(res.value)).toBe(false);
    expect(res.value.transaction).toMatchObject({ recordedBy: "妈妈", recordedVia: "Claude" });
    const space = await callTool(token, path, "get_space");
    expect(JSON.stringify(space.value)).toContain("items");
  });
});

describe("ledger: web", () => {
  it("serves its views, module and strings", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    for (const view of ["", "/transactions", "/accounts"]) {
      const page = await request(`/spaces/${spaceId}${view}`, { headers: { cookie: mom.cookie } });
      expect(page.status, view).toBe(200);
      expect(await page.text()).toContain("types.ledger.view.transactions");
    }
    expect((await request(`/spaces/${spaceId}/trends`, { headers: { cookie: mom.cookie } })).status).toBe(404);
    const list = await request("/spaces", { headers: { cookie: mom.cookie } });
    expect(await list.text()).toContain("Household ledger");
  });
});
