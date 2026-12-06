import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { createDb } from "../src/db/client";
import { space } from "../src/db/schema";
import { toRecord } from "../src/platform/spaces";
import { ledgerReminders } from "../src/spaces/ledger/report";
import { addMember, apiCall, appEnv, createLedgerSpace, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

async function readContext(spaceId: string, now: Date) {
  const db = createDb(appEnv);
  const row = (await db.select().from(space).where(eq(space.id, spaceId)).get())!;
  return { env: appEnv, db, space: toRecord(row), now };
}

describe("ledger report", () => {
  it("adds up a period by category with shares, a monthly trend and net worth", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    await tool(mom, spaceId, "create_account", { name: "午餐", parent: "餐饮" });
    await tool(mom, spaceId, "create_account", { name: "招商银行", type: "asset", openingBalance: "10000", openingDate: "2026-10-01" });
    await tool(mom, spaceId, "add_transaction", { kind: "income", amount: "20000", account: "工资", fundingAccount: "招商银行", date: "2026-11-01" });
    await tool(mom, spaceId, "add_transaction", { amount: "300", account: "餐饮", fundingAccount: "招商银行", date: "2026-11-10" });
    await tool(mom, spaceId, "add_transaction", { amount: "35", account: "午餐", fundingAccount: "微信", date: "2026-12-02", tags: ["宝宝"] });
    await tool(mom, spaceId, "add_transaction", { fundingAccount: "信用卡", date: "2026-12-03", items: [{ account: "日用", amount: "120" }, { account: "食品", amount: "80" }] });
    await tool(dad, spaceId, "add_transaction", { amount: "65", account: "交通", fundingAccount: "支付宝", date: "2026-12-04" });
    await tool(mom, spaceId, "add_transaction", { kind: "transfer", amount: "1000", account: "微信", fundingAccount: "招商银行", date: "2026-12-04" });

    const res = await tool(mom, spaceId, "report", { from: "2026-12-01", to: "2026-12-05", months: 3 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const r = res.body.result;
    expect(r.totals).toEqual({ income: "0.00", expenses: "300.00", net: "-300.00" });
    expect(r.expenses.map((c: { name: string; amount: string; share: number }) => [c.name, c.amount, c.share])).toEqual([
      ["日用", "120.00", 40],
      ["食品", "80.00", 26.7],
      ["交通", "65.00", 21.7],
      ["餐饮", "35.00", 11.7],
    ]);
    expect(r.monthly).toEqual([
      { month: "2026-10", income: "0.00", expenses: "0.00", net: "0.00", netWorth: "10000.00" },
      { month: "2026-11", income: "20000.00", expenses: "300.00", net: "19700.00", netWorth: "29700.00" },
      { month: "2026-12", income: "0.00", expenses: "300.00", net: "-300.00", netWorth: "29400.00" },
    ]);

    const deep = await tool(mom, spaceId, "report", { from: "2026-12-01", to: "2026-12-05", depth: 1 });
    expect(deep.body.result.expenses.find((c: { path: string }) => c.path === "支出:餐饮:午餐")).toBeTruthy();
    const tagged = await tool(mom, spaceId, "report", { from: "2026-12-01", to: "2026-12-05", tag: "宝宝" });
    expect(tagged.body.result.totals.expenses).toBe("35.00");
    expect(tagged.body.result.monthly.at(-1).netWorth).toBeNull();
    const byDad = await tool(mom, spaceId, "report", { from: "2026-12-01", to: "2026-12-05", recordedBy: "爸爸" });
    expect(byDad.body.result.expenses.map((c: { name: string }) => c.name)).toEqual(["交通"]);
  });
});

describe("ledger daily summary", () => {
  // 21:00 in Asia/Shanghai is 13:00 UTC.
  const window = (day: string) => ({ from: new Date(`${day}T12:55:00Z`), to: new Date(`${day}T13:05:00Z`) });

  it("pushes the day's spending at the summary time, only on days with entries", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createLedgerSpace(mom);
    const quiet = await ledgerReminders(await readContext(spaceId, new Date("2026-12-05T13:00:00Z")), window("2026-12-05"));
    expect(quiet).toEqual([]);

    await tool(mom, spaceId, "add_transaction", { amount: "35", account: "餐饮", fundingAccount: "微信", date: "2026-12-05" });
    await tool(mom, spaceId, "add_transaction", { payee: "盒马", fundingAccount: "信用卡", date: "2026-12-05", items: [{ account: "日用", amount: "120" }, { account: "食品", amount: "80" }] });
    await tool(mom, spaceId, "add_transaction", { kind: "income", amount: "500", account: "其他收入", fundingAccount: "微信", date: "2026-12-05" });
    const due = await ledgerReminders(await readContext(spaceId, new Date("2026-12-05T13:00:00Z")), window("2026-12-05"));
    expect(due).toEqual([
      {
        key: "daily:2026-12-05",
        kind: "daily",
        dueAt: new Date("2026-12-05T13:00:00Z"),
        title: "今日支出 ¥235.00",
        body: "今天记了 3 笔，收入 ¥500.00。最多：日用 ¥120.00、食品 ¥80.00、餐饮 ¥35.00",
        url: `/spaces/${spaceId}/transactions`,
      },
    ]);
    // Outside the window, or turned off: nothing.
    expect(await ledgerReminders(await readContext(spaceId, new Date("2026-12-05T12:00:00Z")), { from: new Date("2026-12-05T11:55:00Z"), to: new Date("2026-12-05T12:00:00Z") })).toEqual([]);
    await tool(mom, spaceId, "set_ledger_settings", { dailySummary: false });
    expect(await ledgerReminders(await readContext(spaceId, new Date("2026-12-05T13:00:00Z")), window("2026-12-05"))).toEqual([]);
  });
});
