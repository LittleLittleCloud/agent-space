import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { createDb } from "../src/db/client";
import { space } from "../src/db/schema";
import { toRecord } from "../src/platform/spaces";
import { nextOccurrence, planningReminders } from "../src/spaces/ledger/planning";
import { addMember, apiCall, appEnv, createLedgerSpace, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

async function readContext(spaceId: string, now: Date) {
  const db = createDb(appEnv);
  const row = (await db.select().from(space).where(eq(space.id, spaceId)).get())!;
  return { env: appEnv, db, space: toRecord(row), now };
}

const shanghaiToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });

describe("recurring dates", () => {
  it("keeps the day of the month across short months and leap years", () => {
    expect(nextOccurrence("2026-01-31", "monthly", 31)).toBe("2026-02-28");
    expect(nextOccurrence("2026-02-28", "monthly", 31)).toBe("2026-03-31");
    expect(nextOccurrence("2026-12-15", "monthly", 15)).toBe("2027-01-15");
    expect(nextOccurrence("2026-12-29", "weekly", 29)).toBe("2027-01-05");
    expect(nextOccurrence("2028-02-29", "yearly", 29)).toBe("2029-02-28");
  });
});

describe("ledger budgets", () => {
  it("tracks spending against a category budget, sub-categories included, and alerts at 80% and 100%", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const day = shanghaiToday();
    await tool(mom, spaceId, "create_account", { name: "午餐", parent: "餐饮" });
    expect((await tool(dad, spaceId, "set_budget", { category: "餐饮", amount: "1000" })).status).toBe(403);
    expect((await tool(mom, spaceId, "set_budget", { category: "餐饮", amount: "1000" })).status).toBe(200);
    expect((await tool(mom, spaceId, "set_budget", { category: "微信", amount: "10" })).status).toBe(400);

    await tool(mom, spaceId, "add_transaction", { amount: "500", account: "餐饮", fundingAccount: "现金", date: day });
    await tool(mom, spaceId, "add_transaction", { amount: "350", account: "午餐", fundingAccount: "现金", date: day });
    const status = await tool(dad, spaceId, "get_budgets");
    expect(status.body.result.budgets).toEqual([
      expect.objectContaining({ category: "支出:餐饮", budget: "1000.00", spent: "850.00", remaining: "150.00", percent: 85 }),
    ]);

    const now = new Date();
    const window = { from: new Date(now.getTime() - 5 * 60_000), to: now };
    let due = await planningReminders(await readContext(spaceId, now), window);
    expect(due.map((r) => [r.kind, r.title])).toEqual([["budget", "餐饮本月预算已用 80%"]]);
    expect(due[0]!.key).toBe(`budget:${status.body.result.budgets[0].categoryId}:${day.slice(0, 7)}:80`);
    await tool(mom, spaceId, "add_transaction", { amount: "200", account: "餐饮", fundingAccount: "现金", date: day });
    due = await planningReminders(await readContext(spaceId, now), window);
    expect(due.map((r) => r.title)).toEqual(["餐饮本月已超预算"]);

    // Undo removes the budget again (mom's last change is the transaction, then the budget).
    await tool(mom, spaceId, "set_budget", { category: "餐饮", amount: null });
    expect((await tool(mom, spaceId, "get_budgets")).body.result.budgets).toEqual([]);
    await tool(mom, spaceId, "undo_last");
    expect((await tool(mom, spaceId, "get_budgets")).body.result.budgets).toHaveLength(1);
  });
});

describe("ledger recurring bills", () => {
  it("reminds before the due day, records in one step, moves on, and undoes", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    await tool(mom, spaceId, "create_account", { name: "房租", type: "expense" });
    const added = await tool(mom, spaceId, "add_recurring", { name: "房租", every: "monthly", nextDate: "2027-01-31", amount: "3000", account: "支出:房租", fundingAccount: "银行卡", remindDaysBefore: 1 });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const bill = added.body.result.recurring;
    expect(bill).toMatchObject({ name: "房租", amount: "3000.00", account: "支出:房租", fundingAccount: "资产:银行卡", every: "monthly", nextDate: "2027-01-31" });
    expect((await tool(mom, spaceId, "add_recurring", { name: "x", every: "monthly", nextDate: "2027-01-01", amount: "1", account: "不存在", fundingAccount: "现金" })).status).toBe(400);

    // 09:00 on 2027-01-30 in Shanghai is 01:00 UTC.
    const at = new Date("2027-01-30T01:00:00Z");
    const due = await planningReminders(await readContext(spaceId, at), { from: new Date(at.getTime() - 5 * 60_000), to: at });
    expect(due).toEqual([{ key: `bill:${bill.id}:2027-01-31`, kind: "bill", dueAt: at, title: "明天要交房租 ¥3,000.00", body: expect.any(String), url: `/spaces/${spaceId}?bill=${bill.id}` }]);

    const recorded = await tool(mom, spaceId, "record_recurring", { recurringId: bill.id, date: "2027-01-31", amount: "3100" });
    expect(recorded.status, JSON.stringify(recorded.body)).toBe(200);
    expect(recorded.body.result).toMatchObject({ nextDate: "2027-02-28", transaction: { payee: "房租", amount: "3100.00", date: "2027-01-31" } });
    expect((await tool(mom, spaceId, "list_recurring")).body.result.recurring[0]).toMatchObject({ nextDate: "2027-02-28", lastRecordedDate: "2027-01-31", amount: "3000.00" });

    expect((await tool(mom, spaceId, "undo_last")).status).toBe(200);
    expect((await tool(mom, spaceId, "list_recurring")).body.result.recurring[0].nextDate).toBe("2027-01-31");
    expect((await tool(mom, spaceId, "list_transactions")).body.result.transactions.filter((x: { payee: string }) => x.payee === "房租")).toHaveLength(0);

    const changed = await tool(mom, spaceId, "update_recurring", { recurringId: bill.id, amount: "3200", remindDaysBefore: 3 });
    expect(changed.body.result.recurring).toMatchObject({ amount: "3200.00", remindDaysBefore: 3 });
    expect((await tool(mom, spaceId, "update_recurring", { recurringId: bill.id, delete: true })).status).toBe(200);
    expect((await tool(mom, spaceId, "list_recurring")).body.result.recurring).toEqual([]);
    await tool(mom, spaceId, "undo_last");
    expect((await tool(mom, spaceId, "list_recurring")).body.result.recurring).toHaveLength(1);
  });
});
