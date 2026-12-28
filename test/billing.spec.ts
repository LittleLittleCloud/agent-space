import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { creditGrants, grantCredit, grantStarterCredit, monthBill, PRICES, rollupUsage, spaceBills, STARTER_CREDIT_USD, usageOn } from "../src/platform/billing";
import { utcDay } from "../src/platform/meter";
import { JPEG_WITH_GPS_BASE64 } from "./fixtures/images";
import { addMember, apiCall, appEnv, appWith, BASE, createFeedingSpace, request, runTool, signUp } from "./helpers";

const NOW = Date.parse("2026-12-15T10:00:00Z");

const addRuns = (spaceId: string, day: string, runs: number, durationMs = 0, fetches = 0) =>
  appEnv.DB.prepare("INSERT INTO code_usage (space_id, day, runs, failures, duration_ms, fetches) VALUES (?, ?, ?, 0, ?, ?)").bind(spaceId, day, runs, durationMs, fetches).run();
const addMeter = (spaceId: string, day: string, meter: string, quantity: number) =>
  appEnv.DB.prepare("INSERT INTO usage_meter (space_id, day, meter, quantity) VALUES (?, ?, ?, ?)").bind(spaceId, day, meter, quantity).run();
const addBlob = (spaceId: string, userId: string, bytes: number) =>
  appEnv.DB.prepare("INSERT INTO blob (id, space_id, kind, mime, bytes, sha256, uploaded_by, uploaded_via, created_at) VALUES (?, ?, 'image', 'image/webp', ?, 'x', ?, 'Web', 0)").bind(crypto.randomUUID(), spaceId, bytes, userId).run();
const meters = async (spaceId: string) =>
  Object.fromEntries((await appEnv.DB.prepare("SELECT meter, quantity FROM usage_meter WHERE space_id = ?").bind(spaceId).all<{ meter: string; quantity: number }>()).results.map((r) => [r.meter, r.quantity]));
const line = (bill: Awaited<ReturnType<typeof monthBill>>, item: string) => bill.lines.find((l) => l.item === item)!;

const CODE = `
export const add = {
  description: "Add a dish",
  input: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  async run({ name }, ctx) { await ctx.state.set("dish:" + name, { name }); },
};
export const look = { description: "Read", minRole: "viewer", input: { type: "object" }, run: (_, ctx) => ctx.state.get("dish:soup") };
`;

describe("usage meters", () => {
  it("records an app's state writes and size, only when an action changed something", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const call = (action: string, args: unknown) => runTool(owner, spaceId, "call_action", { action, args });
    expect((await call("add", { name: "soup" })).status).toBe(200);
    expect((await call("add", { name: "rice" })).status).toBe(200);
    expect((await call("look", {})).status).toBe(200);
    // Written after the reply; wait for it.
    await expect.poll(() => meters(spaceId)).toMatchObject({ state_writes: 2 });
    const size = (await meters(spaceId)).state_bytes;
    expect(size).toBeGreaterThan(0);

    // Setting the same value again changes nothing and records nothing.
    expect((await call("add", { name: "soup" })).status).toBe(200);
    expect((await meters(spaceId)).state_writes).toBe(2);
  });

  it("counts each version of the code once a day, however often it runs or is published", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const publish = (content: string) => runTool(owner, spaceId, "write_app_file", { path: "actions.js", content });
    const versions = async () => (await meters(spaceId)).code_versions;
    await expect.poll(versions).toBe(1);
    await runTool(owner, spaceId, "call_action", { action: "add", args: { name: "soup" } });
    expect((await publish(`${CODE}// 2`)).status).toBe(200);
    await expect.poll(versions).toBe(2);
    // Loaded to be checked, so it was paid for.
    expect((await publish("nonsense(")).status).not.toBe(200);
    await expect.poll(versions).toBe(3);
    // Back to the first one, which today already counts.
    expect((await publish(CODE)).status).toBe(200);
    await runTool(owner, spaceId, "call_action", { action: "add", args: { name: "rice" } });
    expect(await versions()).toBe(3);

    await runInDurableObject(appEnv.APP_SPACE.getByName(spaceId), (_, ctx) => void ctx.storage.sql.exec("UPDATE meta SET value = '2000-01-01' WHERE name = 'day'"));
    await runTool(owner, spaceId, "call_action", { action: "look", args: {} });
    await expect.poll(versions).toBe(4);
  });
});

describe("image meter", () => {
  it("counts the two transformations of an uploaded image, and none for the same file again", async () => {
    const owner = await signUp("Uploader");
    const spaceId = await createFeedingSpace(owner, "Photos");
    const jpeg = Uint8Array.from(atob(JPEG_WITH_GPS_BASE64), (c) => c.charCodeAt(0));
    for (let i = 0; i < 2; i++) {
      const res = await request(`/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { cookie: owner.cookie, origin: BASE }, body: jpeg });
      expect(res.status).toBe(201);
    }
    // The second upload is the same file: kept once, not processed again.
    expect((await meters(spaceId)).image_transforms).toBe(2);
  });
});

describe("billing", () => {
  it("counts each space's usage against its owner, not its members", async () => {
    const mom = await signUp("Mom");
    const app = await createFeedingSpace(mom, "A");
    const dad = await addMember(mom, app, "member", "Dad");
    const own = await createFeedingSpace(dad, "Dad's");
    await addRuns(app, "2026-12-15", 100, 3000, 7);
    await addRuns(own, "2026-12-15", 5);
    await addMeter(app, "2026-12-15", "code_versions", 2);
    await addMeter(app, "2026-12-15", "state_writes", 40);
    await addMeter(app, "2026-12-15", "image_transforms", 2);
    await addMeter(app, "2026-12-15", "machine_calls", 3);
    await addMeter(app, "2026-12-15", "desktop_seconds", 600);
    await addMeter(app, "2026-12-15", "machine_do_seconds", 600);
    await addMeter(app, "2026-12-15", "machine_do_messages", 9000);
    await addMeter(app, "2026-12-10", "state_bytes", 1000);
    await addMeter(app, "2026-12-16", "state_bytes", 9999);
    await addBlob(app, mom.id, 500);

    const day = await usageOn(appEnv, "2026-12-15");
    expect(day.get(mom.id)).toEqual({
      runs: 100, run_ms: 3000, publishes: 0, code_versions: 2, fetches: 7, state_writes: 40, image_transforms: 2, machine_calls: 3, machine_call_seconds: 0,
      desktop_seconds: 600, machine_do_seconds: 600, machine_do_messages: 9000, storage_byte_days: 1500,
    });
    expect(day.get(dad.id)).toMatchObject({ runs: 5, code_versions: 0, storage_byte_days: 0 });
    expect((await usageOn(appEnv, "2026-12-15", dad.id)).has(mom.id)).toBe(false);
  });

  it("prices every unit at full price, and pays all months from the one-time starter credit", async () => {
    const owner = await signUp("Heavy");
    const spaceId = await createFeedingSpace(owner, "Busy");
    // Last month is in the ledger: not on this month's lines, but it used up credit.
    await appEnv.DB.prepare("INSERT INTO owner_usage (owner_id, day, meter, quantity) VALUES (?, '2026-11-30', 'runs', 100000)").bind(owner.id).run();
    for (const day of ["2026-12-01", "2026-12-02"]) await addRuns(spaceId, day, 20_000, 3_000_000);
    await addMeter(spaceId, "2026-12-02", "code_versions", 2);
    await addMeter(spaceId, "2026-12-02", "state_writes", 1_100_000);
    await addMeter(spaceId, "2026-12-02", "image_transforms", 1300);
    await addMeter(spaceId, "2026-12-02", "machine_calls", 50);
    await addBlob(spaceId, owner.id, 31e9);

    const bill = await monthBill(appEnv, owner.id, NOW);
    expect(bill).toMatchObject({ month: "2026-12", through: "2026-12-15", draft: true });
    expect(line(bill, "runs")).toMatchObject({ used: 40_000 });
    expect(line(bill, "runs").amountUsd).toBeCloseTo(0.8);
    expect(line(bill, "run_seconds")).toMatchObject({ used: 6000 });
    expect(line(bill, "run_seconds").amountUsd).toBeCloseTo(0.06);
    expect(line(bill, "code_versions").amountUsd).toBeCloseTo(0.01);
    expect(line(bill, "state_writes").amountUsd).toBeCloseTo(3.3);
    expect(line(bill, "image_transforms").amountUsd).toBeCloseTo(1.95);
    // 31 GB on each of 15 days of a 31-day month: 15 GB-months.
    expect(line(bill, "storage").used).toBeCloseTo(15);
    expect(line(bill, "storage").amountUsd).toBeCloseTo(15 * PRICES.storage!.usd);
    expect(line(bill, "machine_calls")).toEqual({ item: "machine_calls", used: 50, price: null, amountUsd: 0 });
    expect(bill.totalUsd).toBeCloseTo(6.87);
    // November's 100,000 runs ($2) and December's $6.87, less the $2 credit.
    expect(bill.credit).toMatchObject({ grantedUsd: STARTER_CREDIT_USD, usedUsd: STARTER_CREDIT_USD, leftUsd: 0 });
    expect(bill.owedUsd).toBeCloseTo(6.87);

    const light = await signUp("Light");
    await addRuns(await createFeedingSpace(light, "Log"), "2026-12-03", 10_000);
    const small = await monthBill(appEnv, light.id, NOW);
    expect(small.totalUsd).toBeCloseTo(0.2);
    expect(small.credit.leftUsd).toBeCloseTo(STARTER_CREDIT_USD - 0.2);
    expect(small.owedUsd).toBe(0);

    const nobody = await monthBill(appEnv, (await signUp("Nobody")).id, NOW);
    expect([nobody.totalUsd, nobody.credit.leftUsd, nobody.owedUsd]).toEqual([0, STARTER_CREDIT_USD, 0]);
    expect(nobody.lines.every((l) => l.used === 0)).toBe(true);
  });

  it("keeps closed days in the ledger, also after the space is deleted", async () => {
    const owner = await signUp("Leaver");
    const created = await apiCall<{ id: string }>(owner, "POST", "/spaces", { type: "app", name: "Gone", displayName: "Owner", timezone: "UTC", locale: "en" });
    const spaceId = created.body.id;
    const today = utcDay();
    const yesterday = utcDay(Date.now() - 86_400_000);
    const monthStart = `${today.slice(0, 8)}01`;
    await addRuns(spaceId, monthStart, 30);
    await addRuns(spaceId, yesterday, 40);
    await addRuns(spaceId, today, 50);

    await rollupUsage(appEnv);
    const ledger = () => appEnv.DB.prepare("SELECT SUM(quantity) AS n FROM owner_usage WHERE owner_id = ? AND meter = 'runs'").bind(owner.id).first<{ n: number }>();
    const closedRuns = monthStart === today ? 0 : monthStart === yesterday ? 40 : 70;
    expect((await ledger())?.n ?? 0).toBe(closedRuns);
    // Today is not closed yet.
    expect(await appEnv.DB.prepare("SELECT day FROM usage_rollup WHERE day = ?").bind(today).first()).toBeNull();
    // Running it again writes nothing twice.
    await rollupUsage(appEnv);
    expect((await ledger())?.n ?? 0).toBe(closedRuns);

    expect(line(await monthBill(appEnv, owner.id), "runs").used).toBe(closedRuns + 50);
    expect((await apiCall(owner, "DELETE", `/spaces/${spaceId}`)).status).toBe(200);
    // Closed days stay with the owner; today's runs had no owner any more.
    expect(line(await monthBill(appEnv, owner.id), "runs").used).toBe(closedRuns);
  });

  it("shows the bill on the usage page", async () => {
    const user = await signUp("Reader");
    const spaceId = await createFeedingSpace(user, "Log");
    await addRuns(spaceId, utcDay(), 16_234);
    const html = await (await request("/usage", { headers: { cookie: user.cookie, "accept-language": "en" } })).text();
    expect(html).toContain('id="bill"');
    expect(html).toContain("16,234");
    expect(html).toContain("nothing is charged yet");
    expect(html).toContain("Starter credit $2.00, once");
    expect(html).toContain("$1.68 left");
    expect(html).toMatch(/data-item="runs".*?\$0\.02/s);
    const zh = await (await request("/usage", { headers: { cookie: user.cookie, "accept-language": "zh-CN" } })).text();
    expect(zh).toContain("本月账单");
  });

  it("prices each owned space on its own, adding up to the owner's bill", async () => {
    const owner = await signUp("Owner");
    const a = await createFeedingSpace(owner, "A");
    const b = await createFeedingSpace(owner, "B");
    const member = await addMember(owner, b, "member", "Member");
    await addRuns(a, "2027-03-03", 30_000, 10_000);
    await addRuns(b, "2027-03-14", 5_000);
    await addRuns(a, "2027-02-28", 99_999); // last month
    await addMeter(b, "2027-03-14", "image_transforms", 100);
    await addMeter(a, "2027-02-20", "state_bytes", 1e9); // 1 GB all month long
    await addBlob(b, owner.id, 5e8);

    // A month no other test has rolled up.
    const now = Date.parse("2027-03-15T10:00:00Z");
    const bills = await spaceBills(appEnv, owner.id, now);
    const bill = await monthBill(appEnv, owner.id, now);
    const of = (id: string, item: string) => bills.get(id)!.lines.find((l) => l.item === item)!;
    expect(of(a, "runs").used).toBe(30_000);
    expect(of(a, "storage").used).toBeCloseTo(1 * 15 / 31);
    expect(of(b, "runs").used).toBe(5_000);
    expect(of(b, "image_transforms").used).toBe(100);
    expect(of(b, "storage").used).toBeCloseTo(0.5 * 15 / 31);
    expect(bills.get(a)!.totalUsd + bills.get(b)!.totalUsd).toBeCloseTo(bill.totalUsd);
    // A member owns nothing here.
    expect((await spaceBills(appEnv, member.id, now)).size).toBe(0);
  });

  it("shows one space's usage, and its share of the bill, with ?space=", async () => {
    const owner = await signUp("Owner");
    const a = await createFeedingSpace(owner, "Alpha log");
    const b = await createFeedingSpace(owner, "Beta log");
    const member = await addMember(owner, b, "member", "Member");
    await addRuns(a, utcDay(), 1_111);
    await addRuns(b, utcDay(), 2_222);
    const page = async (who: typeof owner, query = "") =>
      (await request(`/usage${query}`, { headers: { cookie: who.cookie, "accept-language": "en" } })).text();

    const all = await page(owner);
    expect(all).toContain('class="usage-filter"');
    expect(all).toContain(`href="/usage?space=${a}"`);
    expect(all).toContain('id="bill-spaces"');
    expect(all).toContain("3,333");

    const one = await page(owner, `?space=${a}`);
    expect(one).toContain("bill · Alpha log ·");
    expect(one).toContain("1,111");
    expect(one).not.toContain("2,222");
    expect(one).not.toContain("3,333");
    expect(one).not.toContain("Starter credit");

    // A member sees the space's usage, but its bill is the owner's.
    const asMember = await page(member, `?space=${b}`);
    expect(asMember).toContain("2,222");
    expect(asMember).toContain("billed to its owner");

    // Not one of the user's spaces: all of them.
    expect(await page(member, `?space=${a}`)).not.toContain("1,111");
  });

  it("gives every new account the starter credit once, as a grant row", async () => {
    const user = await signUp("Newcomer");
    const grants = await creditGrants(appEnv, user.id);
    expect(grants).toMatchObject([{ id: `starter:${user.id}`, reason: "starter", amountUsd: STARTER_CREDIT_USD }]);
    expect(await grantStarterCredit(appEnv, user.id)).toBe(false);
    expect(await creditGrants(appEnv, user.id)).toHaveLength(1);
  });

  it("adds credit granted to a user, and takes it back with a negative grant", async () => {
    const user = await signUp("Tester");
    const spaceId = await createFeedingSpace(user, "Log");
    // A month no other test has rolled up.
    const now = Date.parse("2027-05-15T10:00:00Z");
    await addRuns(spaceId, "2027-05-03", 250_000); // $5
    const before = await monthBill(appEnv, user.id, now);
    expect(before.owedUsd).toBeCloseTo(3);

    expect(await grantCredit(appEnv, { userId: user.id, amountCents: 1000, reason: "beta tester", grantedBy: "ops" }, now)).toBe(true);
    const after = await monthBill(appEnv, user.id, now);
    expect(after.credit.grantedUsd).toBeCloseTo(12);
    expect(after.credit.usedUsd).toBeCloseTo(5);
    expect(after.credit.leftUsd).toBeCloseTo(7);
    expect(after.owedUsd).toBe(0);
    expect(after.credit.grants.map((g) => [g.reason, g.amountUsd])).toEqual([
      ["starter", 2],
      ["beta tester", 10],
    ]);

    await grantCredit(appEnv, { userId: user.id, amountCents: -1000, reason: "granted twice by mistake", grantedBy: "ops" }, now + 1);
    expect((await monthBill(appEnv, user.id, now)).credit.grantedUsd).toBeCloseTo(2);

    await expect(grantCredit(appEnv, { userId: user.id, amountCents: 0, reason: "x", grantedBy: "ops" })).rejects.toThrow();
    await expect(grantCredit(appEnv, { userId: user.id, amountCents: 100, reason: " ", grantedBy: "ops" })).rejects.toThrow();
  });

  it("lists the grants on the usage page when there is more than the starter credit", async () => {
    const user = await signUp("Reader");
    const page = async () => (await request("/usage", { headers: { cookie: user.cookie, "accept-language": "en" } })).text();
    expect(await page()).not.toContain('id="bill-grants"');
    await grantCredit(appEnv, { userId: user.id, amountCents: 1000, reason: "beta tester", grantedBy: "ops" });
    const html = await page();
    expect(html).toContain('id="bill-grants"');
    expect(html).toContain("Credit $12.00");
    expect(html).toContain("Starter credit ·");
    expect(html).toContain("beta tester ·");
    expect(html).toContain("$12.00 left");
  });
});
