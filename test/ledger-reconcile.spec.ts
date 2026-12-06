import { describe, expect, it } from "vitest";

import { apiCall, createLedgerSpace, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

describe("ledger reconciliation", () => {
  it("checks a balance against the books and re-checks it after edits", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    await tool(mom, spaceId, "create_account", { name: "招商银行", type: "asset", openingBalance: "1000", openingDate: "2026-11-01" });
    await tool(mom, spaceId, "create_account", { name: "招行", parent: "信用卡" });
    const lunch = await tool(mom, spaceId, "add_transaction", { amount: "35", account: "餐饮", fundingAccount: "招商银行", date: "2026-11-10" });
    await tool(mom, spaceId, "add_transaction", { amount: "200", account: "日用", fundingAccount: "信用卡:招行", date: "2026-11-11" });
    await tool(mom, spaceId, "add_transaction", { amount: "99", account: "娱乐", fundingAccount: "招商银行", date: "2026-11-20" });

    const ok = await tool(mom, spaceId, "assert_balance", { account: "招商银行", balance: "965", date: "2026-11-15" });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.result.assertion).toMatchObject({ account: "资产:招商银行", expected: "965.00", actual: "965.00", difference: "0.00", ok: true });
    // Cards are reconciled as what you owe, positive.
    const card = await tool(mom, spaceId, "assert_balance", { account: "信用卡:招行", balance: "210", date: "2026-11-30" });
    expect(card.body.result.assertion).toMatchObject({ expected: "210.00", actual: "200.00", difference: "-10.00", ok: false });
    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${spaceId}/activity`);
    expect(activity.body.items.at(-1)!.summary).toBe("妈妈 对账：负债:信用卡:招行 在 2026-11-30 差 −¥10.00");
    expect((await tool(mom, spaceId, "assert_balance", { account: "餐饮", balance: "1" })).status).toBe(400);

    // An edit made later breaks the bank check.
    await tool(mom, spaceId, "update_transaction", { transactionId: lunch.body.result.transaction.id, amount: "45" });
    const status = await tool(mom, spaceId, "list_assertions");
    const byAccount = Object.fromEntries(status.body.result.assertions.map((a: { account: string }) => [a.account, a]));
    expect(byAccount["资产:招商银行"]).toMatchObject({ ok: false, difference: "-10.00" });
    expect(byAccount["负债:信用卡:招行"]).toMatchObject({ ok: false });

    // undo_last walks back the edit, then the card check.
    await tool(mom, spaceId, "undo_last");
    await tool(mom, spaceId, "undo_last");
    const after = (await tool(mom, spaceId, "list_assertions")).body.result.assertions;
    expect(after.map((a: { account: string; ok: boolean }) => [a.account, a.ok])).toEqual([["资产:招商银行", true]]);
  });
});

describe("ledger export", () => {
  it("writes CSV rows per line and a Beancount file that balances", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    await tool(mom, spaceId, "create_account", { name: "Visa", type: "liability", currency: "USD" });
    await tool(mom, spaceId, "add_transaction", { payee: "盒马", fundingAccount: "信用卡", date: "2026-12-03T18:42", items: [{ account: "日用", amount: "120", memo: "纸巾, 洗衣液" }, { account: "食品", amount: "80" }], tags: ["家用"] });
    await tool(mom, spaceId, "add_transaction", { lines: [{ account: "Visa", amount: "100", rate: 7.2 }, { account: "银行卡", amount: "-720" }], date: "2026-12-04", description: "Pay card" });
    await tool(mom, spaceId, "add_transaction", { amount: "1", account: "餐饮", fundingAccount: "现金", date: "2025-01-01" });

    const csv = await tool(mom, spaceId, "export_ledger", { format: "csv", from: "2026-12-01", to: "2026-12-31" });
    expect(csv.status, JSON.stringify(csv.body)).toBe(200);
    expect(csv.body.result).toMatchObject({ filename: "ledger-2026-12-01_2026-12-31.csv", mimeType: "text/csv", transactions: 2, truncated: false });
    const rows = csv.body.result.content.replace(/^﻿/, "").trim().split("\r\n");
    expect(rows[0]).toBe("date,time,transaction_id,kind,payee,description,account,amount,currency,base_amount,memo,tags,recorded_by");
    expect(rows).toHaveLength(1 + 3 + 2);
    expect(rows[1]).toMatch(/^2026-12-03,18:42,[^,]+,expense,盒马,,支出:日用,120.00,CNY,120.00,"纸巾, 洗衣液",家用,妈妈$/);

    const bean = await tool(mom, spaceId, "export_ledger", { format: "beancount" });
    const text: string = bean.body.result.content;
    expect(bean.body.result.transactions).toBe(3);
    expect(text).toContain('option "operating_currency" "CNY"');
    expect(text).toContain("2025-01-01 open Liabilities:X信用卡 CNY");
    expect(text).toContain("2025-01-01 open Liabilities:Visa USD");
    expect(text).toContain('2026-12-03 * "盒马" "" #家用');
    expect(text).toContain("  Expenses:X日用  120.00 CNY ; 纸巾, 洗衣液");
    expect(text).toContain("  Liabilities:Visa  100.00 USD @@ 720.00 CNY");
    expect(text).toContain("  Assets:X银行卡  -720.00 CNY");
  });
});
