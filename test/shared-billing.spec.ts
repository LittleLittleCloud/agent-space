import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import worker from "../src/index";
import { ownerHasCredit } from "../src/platform/billing";
import type { BillingService, SharedBill } from "../src/platform/billing-service";
import { utcDay } from "../src/platform/meter";
import { reportUsage, sharedBills } from "../src/platform/shared-billing";
import { addMember, appEnv, BASE, createFeedingSpace, signUp } from "./helpers";

const getBalance = vi.fn<BillingService["getBalance"]>();
const reportDay = vi.fn<BillingService["reportDay"]>();
const getUsage = vi.fn<BillingService["getUsage"]>();
/** Plans have not started: null. test/plans.spec.ts has the rest. */
const getPlan = async () => null;
const notHere = async () => { throw new Error("not used without plans"); };
const env = { ...appEnv, BILLING: { getBalance, reportDay, getUsage, getPlan, getPayments: notHere, checkout: notHere, openPortal: notHere } };
const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

beforeEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

const at = (time: string) => Date.parse(time);
const addRuns = (spaceId: string, day: string, runs: number) =>
  appEnv.DB.prepare("INSERT OR REPLACE INTO code_usage (space_id, day, runs, failures, duration_ms, fetches) VALUES (?, ?, ?, 0, 40, 0)").bind(spaceId, day, runs).run();

describe("reporting to billing", () => {
  beforeEach(async () => void (await appEnv.DB.exec("DELETE FROM usage_report")));
  const days = () => reportDay.mock.calls.map(([input]) => input.day);
  const reported = (spaceId: string) => reportDay.mock.lastCall![0].spaces.find((s) => s.spaceId === spaceId);

  it("reports the day so far about once an hour, for every space and its owner", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createFeedingSpace(owner, "Busy");
    const idle = await createFeedingSpace(owner, "Idle");
    await addRuns(spaceId, "2027-08-10", 5);
    await appEnv.DB.prepare("INSERT INTO usage_meter (space_id, day, meter, quantity) VALUES (?1, '2027-08-10', 'code_versions', 2), (?1, '2027-08-10', 'publishes', 3)").bind(spaceId).run();

    await reportUsage(env, at("2027-08-10T10:00:00Z"));
    expect(reportDay.mock.lastCall![0]).toMatchObject({ service: "agentspace", day: "2027-08-10" });
    const { usage, ...who } = reported(spaceId)!;
    expect(who).toEqual({ spaceId, ownerUserId: owner.id });
    expect(Object.fromEntries(usage.map((u) => [u.meter, u.quantity]))).toEqual({ runs: 5, run_ms: 40, code_versions: 2 });
    // It may have used something before.
    expect(reported(idle)).toEqual({ spaceId: idle, ownerUserId: owner.id, usage: [] });

    await reportUsage(env, at("2027-08-10T10:55:00Z"));
    expect(reportDay).toHaveBeenCalledTimes(1);
    await addRuns(spaceId, "2027-08-10", 9);
    await reportUsage(env, at("2027-08-10T11:00:00Z"));
    expect(reported(spaceId)!.usage).toContainEqual({ meter: "runs", quantity: 9 });
  });

  it("reports a day once more after it ended, and the days it missed", async () => {
    await createFeedingSpace(await signUp("Owner"), "Log");
    await reportUsage(env, at("2027-08-10T23:30:00Z"));
    // The last counts of the day may still be on their way.
    await reportUsage(env, at("2027-08-11T00:00:00Z"));
    expect(days()).toEqual(["2027-08-10"]);
    await reportUsage(env, at("2027-08-11T00:05:00Z"));
    await reportUsage(env, at("2027-08-13T09:00:00Z"));
    expect(days()).toEqual(["2027-08-10", "2027-08-10", "2027-08-11", "2027-08-11", "2027-08-12", "2027-08-13"]);
  });

  it("tries again at the next run after a failure", async () => {
    await createFeedingSpace(await signUp("Owner"), "Log");
    const log = quiet();
    reportDay.mockRejectedValueOnce(new Error("down"));
    await reportUsage(env, at("2027-08-10T10:00:00Z"));
    expect(log).toHaveBeenCalled();
    await reportUsage(env, at("2027-08-10T10:05:00Z"));
    expect(days()).toEqual(["2027-08-10", "2027-08-10"]);
  });

  it("does nothing without the binding", async () => {
    await reportUsage(appEnv, at("2027-08-10T10:00:00Z"));
    expect(await appEnv.DB.prepare("SELECT * FROM usage_report").first()).toBeNull();
  });
});

describe("the shared balance", () => {
  it("decides whether apps run, and lets them run when billing is down", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createFeedingSpace(owner, "App");
    getBalance.mockResolvedValueOnce({ available: 1, held: 0 }).mockResolvedValueOnce({ available: 0, held: 5 });
    expect(await ownerHasCredit(env, spaceId)).toBe(true);
    expect(await ownerHasCredit(env, spaceId)).toBe(false);
    expect(getBalance).toHaveBeenCalledWith(owner.id);
    quiet();
    getBalance.mockRejectedValueOnce(new Error("down"));
    expect(await ownerHasCredit(env, spaceId)).toBe(true);
  });
});

describe("the usage page", () => {
  const month = utcDay().slice(0, 7);
  const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const billOf = (spaceId: string): SharedBill => ({
    month,
    total: 700_000,
    prices: [
      { meter: "runs", micros: 20_000, per: 1000 },
      { meter: "run_ms", micros: 10_000, per: 1_000_000 },
      { meter: "code_versions", micros: 5_000, per: 1 },
      { meter: "storage_byte_days", micros: 50_000, per: "gb_month" },
      { meter: "fetches", micros: 0, per: 1 },
      { meter: "llm_input_tokens", model: "*", micros: 0, per: 1 },
    ],
    lines: [
      {
        service: "agentspace",
        spaceId,
        amount: 400_000,
        usage: [
          { meter: "code_versions", quantity: 77, amount: 385_000 },
          { meter: "run_ms", quantity: 1_500_000, amount: 15_000 },
          { meter: "storage_byte_days", quantity: days * 1e9, amount: 50_000 },
        ],
      },
      { service: "agentspace", spaceId: "deleted", amount: 100_000, usage: [{ meter: "runs", quantity: 5_000, amount: 100_000 }] },
      { service: "feed", spaceId: "f", amount: 200_000, usage: [{ meter: "runs", quantity: 10_000, amount: 200_000 }] },
    ],
    credits: [
      { kind: "grant", amount: 2_000_000, note: "starter", at: 0 },
      { kind: "grant", amount: 1_000_000, note: "beta tester", at: 1 },
    ],
  });
  const page = async (cookie: string, query = "") => {
    const ctx = createExecutionContext();
    const response = await worker.fetch(new Request(`${BASE}/usage${query}`, { headers: { cookie, "accept-language": "en" } }), env, ctx);
    await waitOnExecutionContext(ctx);
    return response.text();
  };

  it("converts billing's units and prices", async () => {
    getUsage.mockResolvedValue(billOf("s1"));
    getBalance.mockResolvedValue({ available: -250_000, held: 0 });
    const { bill, spaceBills } = (await sharedBills(env, "u1", ["s1", "s2"]))!;
    const line = (item: string) => bill.lines.find((l) => l.item === item);
    expect(line("run_seconds")).toEqual({ item: "run_seconds", price: { usd: 0.01, per: 1000 }, used: 1500, amountUsd: 0.015 });
    expect(line("storage")).toEqual({ item: "storage", price: { usd: 0.05, per: 1 }, used: 1, amountUsd: 0.05 });
    expect(line("fetches")).toEqual({ item: "fetches", price: null, used: 0, amountUsd: 0 });
    // Baby Log's runs are not App Space's.
    expect(line("runs")!.used).toBe(5_000);
    expect(bill.totalUsd).toBeCloseTo(0.5);
    expect(bill.otherProductsUsd).toBeCloseTo(0.2);
    expect(bill.credit).toMatchObject({ grantedUsd: 3, usedUsd: 3, leftUsd: 0 });
    expect(bill.owedUsd).toBe(0.25);
    expect(spaceBills.get("s1")!.totalUsd).toBe(0.4);
    expect(spaceBills.get("s2")!.totalUsd).toBe(0);
  });

  it("shows the shared balance, one space's share, and nothing of the owner's to members", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createFeedingSpace(owner, "Alpha");
    const member = await addMember(owner, spaceId, "member", "Member");
    getUsage.mockResolvedValue(billOf(spaceId));
    getBalance.mockResolvedValue({ available: 2_300_000, held: 0 });

    const all = await page(owner.cookie);
    expect(getUsage).toHaveBeenLastCalledWith({ userId: owner.id, month });
    expect(all).toMatch(/data-item="code_versions".*?<td>77<\/td>.*?\$0\.005.*?\$0\.39/s);
    expect(all).toContain("$2.30 left");
    expect(all).toContain("beta tester ·");
    expect(all).toContain("Updated about once an hour.");
    expect(all).toMatch(/Spaces deleted this month.*?\$0\.10/s);
    expect(all).toMatch(/id="bill-other".*?\$0\.20/s);

    const one = await page(owner.cookie, `?space=${spaceId}`);
    expect(one).toContain("bill · Alpha ·");
    expect(one).toContain("$0.40");
    expect(one).not.toContain('id="bill-other"');
    expect(await page(member.cookie, `?space=${spaceId}`)).toContain("billed to its owner");
  });

  it("still shows the rest when billing is down", async () => {
    const owner = await signUp("Owner");
    await createFeedingSpace(owner, "Alpha");
    quiet();
    getUsage.mockRejectedValue(new Error("down"));
    getBalance.mockResolvedValue({ available: 1, held: 0 });
    const html = await page(owner.cookie);
    expect(html).toContain("The bill can&#39;t be loaded right now");
    expect(html).toContain("Code runs per day");
  });
});
