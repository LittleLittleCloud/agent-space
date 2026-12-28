import { createExecutionContext, runInDurableObject, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import worker from "../src/index";
import type { BillingService, Plan } from "../src/platform/billing-service";
import { utcDay } from "../src/platform/meter";
import { checkFiles, checkRun, FREE_LIMITS, PRO_LIMITS } from "../src/platform/plans";
import { runSchedule } from "../src/spaces/app/schedules";
import { addMember, apiCall, appEnv, appWith, BASE, createAppSpace, runTool, signUp, type TestUser } from "./helpers";

const FREE: Plan = { plan: "free" };
const pro = (available: number, used = 0): Plan => ({ plan: "pro", allowance: 5_000_000, used, available });
const getPlan = vi.fn<BillingService["getPlan"]>();
const getBalance = vi.fn<BillingService["getBalance"]>();
const getUsage = vi.fn<BillingService["getUsage"]>();
const BILLING: BillingService = { getPlan, getBalance, getUsage, reportDay: async () => {} };
const env = { ...appEnv, BILLING };

beforeEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  getPlan.mockResolvedValue(FREE);
  getBalance.mockResolvedValue({ available: 0, held: 0 });
  getUsage.mockResolvedValue({ month: utcDay().slice(0, 7), total: 0, prices: [], lines: [], credits: [] });
});

const CODE = `export const hi = { description: "Hi", run: () => "hi" };`;
const scheduled = (...schedules: string[]) => schedules.map((s, i) => `export const s${i} = { description: "S", schedule: ${s}, run: () => ${i} };`).join("\n");

/** Has the app's object ask our billing, and check again instead of reusing its last answer. */
const useBilling = (spaceId: string) =>
  runInDurableObject(appEnv.APP_SPACE.getByName(spaceId), (instance) => {
    const app = instance as unknown as { env: object; creditCheckedAt: number };
    app.env = { ...app.env, BILLING };
    app.creditCheckedAt = 0;
  });
async function app(code = CODE) {
  const made = await appWith(code);
  await useBilling(made.spaceId);
  return made;
}
async function anotherApp(owner: TestUser, name: string) {
  const spaceId = await createAppSpace(owner, name);
  await useBilling(spaceId);
  return spaceId;
}
const run = (user: TestUser, spaceId: string) => runTool(user, spaceId, "call_action", { action: "hi", args: {} });
const publish = (user: TestUser, spaceId: string, content = CODE, path = "actions.js") => runTool(user, spaceId, "write_app_file", { path, content });
const addRuns = (spaceId: string, runs: number, day = utcDay()) =>
  appEnv.DB.prepare("INSERT INTO code_usage (space_id, day, runs, failures, duration_ms, fetches) VALUES (?1, ?2, ?3, 0, 0, 0) ON CONFLICT DO UPDATE SET runs = runs + ?3").bind(spaceId, day, runs).run();
const addMeter = (spaceId: string, meter: string, n: number) =>
  appEnv.DB.prepare("INSERT INTO usage_meter (space_id, day, meter, quantity) VALUES (?1, ?2, ?3, ?4) ON CONFLICT DO UPDATE SET quantity = quantity + ?4").bind(spaceId, utcDay(), meter, n).run();
const addFile = (spaceId: string, userId: string, bytes: number) =>
  appEnv.DB.prepare(
    "INSERT INTO blob (id, space_id, kind, mime, bytes, sha256, uploaded_by, uploaded_via, created_at, ready_at) VALUES (?, ?, 'document', 'application/pdf', ?, 'x', ?, 'Web', 0, 0)",
  ).bind(crypto.randomUUID(), spaceId, bytes, userId).run();
const as = async (user: TestUser, method: string, path: string, body?: unknown) => {
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request(`${BASE}${path}`, { method, headers: { cookie: user.cookie, "accept-language": "en", ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return { status: response.status, text: await response.text() };
};
const newApp = (user: TestUser, name: string) => as(user, "POST", "/api/spaces", { type: "app", name, timezone: "Asia/Shanghai" });

describe("the Free plan", () => {
  it("stops all the owner's apps at the month's runs, whatever the balance", async () => {
    const { owner, spaceId } = await app();
    const second = await anotherApp(owner, "Second");
    expect((await run(owner, spaceId)).status).toBe(200);
    await addRuns(second, FREE_LIMITS.runs);
    // The last answer is reused for a few minutes.
    expect((await run(owner, spaceId)).status).toBe(200);
    await useBilling(spaceId);
    const stopped = await run(owner, spaceId);
    expect(stopped.status).toBe(402);
    expect(stopped.body.error).toMatchObject({ code: "plan_limit", message: expect.stringContaining("10,000 runs") });
    expect(getBalance).not.toHaveBeenCalled();
  });

  it("counts the month only, with the runs of deleted apps", async () => {
    const { owner, spaceId } = await app();
    const now = Date.parse("2027-08-10T10:00:00Z");
    const ledger = (day: string, runs: number) =>
      appEnv.DB.batch([
        appEnv.DB.prepare("INSERT INTO owner_usage (owner_id, day, meter, quantity) VALUES (?, ?, 'runs', ?)").bind(owner.id, day, runs),
        appEnv.DB.prepare("INSERT OR IGNORE INTO usage_rollup (day, rolled_at) VALUES (?, 0)").bind(day),
      ]);
    await ledger("2027-07-31", 50_000);
    await ledger("2027-08-02", FREE_LIMITS.runs - 10);
    await addRuns(spaceId, 9, "2027-08-10");
    await checkRun(env, spaceId, now);
    await addRuns(spaceId, 1, "2027-08-10");
    await expect(checkRun(env, spaceId, now)).rejects.toThrow("Free plan");
    await checkRun(env, spaceId, Date.parse("2027-09-01T00:00:00Z"));
  });

  it("limits publishes of the code, failed ones included, and not of the page", async () => {
    const { owner, spaceId } = await app();
    await addMeter(spaceId, "publishes", FREE_LIMITS.publishes - 3);
    // appWith published once.
    expect((await publish(owner, spaceId, "nonsense(")).status).toBe(400);
    expect((await publish(owner, spaceId)).status).toBe(200);
    const refused = await publish(owner, spaceId);
    expect(refused.status).toBe(402);
    expect(refused.body.error.code).toBe("plan_limit");
    expect((await publish(owner, spaceId, "<h1>Hi</h1>", "index.html")).status).toBe(200);
    expect((await run(owner, spaceId)).status).toBe(200);
  });

  it("allows one scheduled action over all apps, at most hourly", async () => {
    const { owner, spaceId } = await app();
    const second = await anotherApp(owner, "Second");
    for (const code of [scheduled("{ everyMinutes: 30 }"), scheduled("{ everyMinutes: 60 }", '{ daily: "09:00" }')]) {
      const refused = await publish(owner, spaceId, code);
      expect(refused.body.error).toMatchObject({ code: "plan_limit", message: expect.stringContaining("at most once an hour") });
    }
    // Refused code is not live.
    expect((await run(owner, spaceId)).status).toBe(200);
    expect((await publish(owner, spaceId, scheduled("{ everyMinutes: 60 }"))).status).toBe(200);
    expect((await publish(owner, spaceId, scheduled('{ daily: "09:00" }'))).status).toBe(200);
    expect((await publish(owner, second, scheduled('{ daily: "09:00" }'))).body.error.message).toContain("Another of their apps");
  });

  it("runs only what it allows of the schedules set up on Pro, and does not count the others as failing", async () => {
    getPlan.mockResolvedValue(pro(1));
    const { owner, spaceId } = await app();
    await publish(owner, spaceId, scheduled("{ everyMinutes: 15 }", '{ daily: "09:00" }', '{ daily: "10:00" }'));
    getPlan.mockResolvedValue(FREE);
    const due = Date.parse("2030-01-01T01:00:00Z");
    const errorOf = async (action: string, schedule: { daily: string } | { everyMinutes: number }) => {
      await runSchedule(env, { kind: "app_run", spaceId, action, schedule, dueAt: due });
      return appEnv.DB.prepare("SELECT last_error, failures FROM app_schedule WHERE space_id = ? AND action = ?").bind(spaceId, action).first<{ last_error: string | null; failures: number }>();
    };
    expect(await errorOf("s0", { everyMinutes: 15 })).toEqual({ last_error: expect.stringContaining("did not run"), failures: 0 });
    expect(await errorOf("s1", { daily: "09:00" })).toEqual({ last_error: null, failures: 0 });
    expect(await errorOf("s2", { daily: "10:00" })).toEqual({ last_error: expect.stringContaining("did not run"), failures: 0 });
  });

  it("shares its file space between the owner's apps", async () => {
    const { owner, spaceId } = await app();
    const second = await createAppSpace(owner, "Second");
    await addFile(second, owner.id, FREE_LIMITS.fileBytes - 10);
    await checkFiles(env, spaceId, 0);
    await checkFiles(env, spaceId, 10);
    await expect(checkFiles(env, spaceId, 11)).rejects.toMatchObject({ code: "quota_exceeded" });
    await addFile(spaceId, owner.id, 10);
    await expect(checkFiles(env, spaceId, 0)).rejects.toMatchObject({ code: "quota_exceeded" });
    const upload = await worker.fetch(
      new Request(`${BASE}/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { cookie: owner.cookie, origin: BASE }, body: "%PDF-1.4 test" }),
      env,
      createExecutionContext(),
    );
    expect(upload.status).toBe(413);
    expect(await upload.text()).toContain("Free plan");
  });

  it("has three apps; apps shared with the user do not count", async () => {
    const theirs = await app();
    const owner = await addMember(theirs.owner, theirs.spaceId, "admin", "Guest");
    for (const name of ["A", "B", "C"]) expect((await newApp(owner, name)).status).toBe(201);
    const refused = await newApp(owner, "D");
    expect(refused.status).toBe(402);
    expect(refused.text).toContain("plan_limit");
  });
});

describe("more apps than the plan runs", () => {
  async function four() {
    const { owner, spaceId } = await app();
    const ids = [spaceId];
    for (const name of ["Two", "Three", "Four"]) ids.push(await anotherApp(owner, name));
    // Created within the same millisecond, perhaps.
    await appEnv.DB.batch(ids.map((id, i) => appEnv.DB.prepare("UPDATE space SET created_at = ? WHERE id = ?").bind(i, id)));
    return { owner, ids: ids as [string, string, string, string] };
  }
  const paused = (spaceId: string) => checkRun(env, spaceId).then(() => false, (error) => (error.message as string).includes("choose which ones run"));
  const keep = (user: TestUser, spaceIds: unknown) => as(user, "PUT", "/api/plan/apps", { spaceIds });

  it("runs the oldest until the owner chooses", async () => {
    const { owner, ids } = await four();
    expect(await Promise.all(ids.map(paused))).toEqual([false, false, false, true]);
    expect((await keep(owner, [ids[3], ids[1]])).status).toBe(200);
    // Two chosen: the oldest of the others fills the third place.
    expect(await Promise.all(ids.map(paused))).toEqual([false, false, true, false]);
    expect((await keep(owner, [ids[3], ids[2], ids[1]])).status).toBe(200);
    expect(await Promise.all(ids.map(paused))).toEqual([true, false, false, false]);
    getPlan.mockResolvedValue(pro(1));
    expect(await Promise.all(ids.map(paused))).toEqual([false, false, false, false]);
  });

  it("refuses too many, none, and other people's apps", async () => {
    const { owner, ids } = await four();
    expect((await keep(owner, ids)).status).toBe(400);
    expect((await keep(owner, [])).status).toBe(400);
    expect((await keep(owner, "x")).status).toBe(400);
    expect((await keep(owner, [(await app()).spaceId])).status).toBe(404);
  });

  it("forgets the choice when an app is handed over", async () => {
    const { owner, ids } = await four();
    await keep(owner, [ids[3]]);
    const heir = await addMember(owner, ids[3], "admin", "Heir");
    expect((await apiCall(owner, "POST", `/spaces/${ids[3]}/transfer`, { userId: heir.id })).status).toBe(200);
    expect(await appEnv.DB.prepare("SELECT COUNT(*) AS n FROM membership WHERE space_id = ? AND kept_at IS NOT NULL").bind(ids[3]).first("n")).toBe(0);
  });
});

describe("the Pro plan", () => {
  it("has no limit on runs, and pauses when there is nothing left to spend", async () => {
    getPlan.mockResolvedValue(pro(1));
    const { owner, spaceId } = await app(scheduled("{ everyMinutes: 15 }", "{ everyMinutes: 15 }") + CODE);
    await addRuns(spaceId, FREE_LIMITS.runs * 2);
    await addMeter(spaceId, "publishes", FREE_LIMITS.publishes * 2);
    await addFile(spaceId, owner.id, FREE_LIMITS.fileBytes * 2);
    expect((await publish(owner, spaceId)).status).toBe(200);
    await checkFiles(env, spaceId, 1);

    getPlan.mockResolvedValue(pro(0, 5_000_000));
    await useBilling(spaceId);
    expect((await run(owner, spaceId)).body.error.code).toBe("credit_exhausted");
    expect((await publish(owner, spaceId)).status).toBe(402);
    await expect(checkFiles(env, spaceId, 1)).rejects.toMatchObject({ code: "credit_exhausted" });
  });

  it("has more apps", async () => {
    getPlan.mockResolvedValue(pro(1));
    const owner = await signUp("Owner");
    for (let i = 0; i < PRO_LIMITS.apps; i++) await createAppSpace(owner, `App ${i}`);
    expect((await newApp(owner, "One more")).text).toContain("plan has 20 apps");
  });
});

describe("without a plan", () => {
  it("only the balance counts before plans start, and nothing while billing is down", async () => {
    const { owner, spaceId } = await app();
    await addRuns(spaceId, FREE_LIMITS.runs);
    getPlan.mockResolvedValue(null);
    getBalance.mockResolvedValue({ available: 1, held: 0 });
    expect((await run(owner, spaceId)).status).toBe(200);
    getBalance.mockResolvedValue({ available: 0, held: 0 });
    await useBilling(spaceId);
    expect((await run(owner, spaceId)).body.error.code).toBe("credit_exhausted");

    vi.spyOn(console, "error").mockImplementation(() => {});
    getPlan.mockRejectedValue(new Error("down"));
    getBalance.mockRejectedValue(new Error("down"));
    expect((await run(owner, spaceId)).status).toBe(200);
    expect((await newApp(owner, "New")).status).toBe(201);
  });
});

describe("the usage page", () => {
  const page = async (user: TestUser, query = "") => (await as(user, "GET", `/usage${query}`)).text;

  it("shows what Free allows and no bill", async () => {
    const { owner, spaceId } = await app();
    await addRuns(spaceId, 8_000);
    const html = await page(owner);
    expect(html).toContain("Free plan ·");
    expect(html).toMatch(/data-item="runs".*?8,\d{3} of 10,000/s);
    expect(html).toMatch(/data-item="apps".*?1 of 3/s);
    expect(html).toMatch(/data-item="files".*?0 [KM]?B of 200 MB/s);
    expect(html).toContain("More than 80% is used");
    expect(html).not.toContain('id="bill"');
    expect(html).not.toContain('id="keep-apps"');
    expect(await page(owner, `?space=${spaceId}`)).not.toContain('id="plan"');
    await addRuns(spaceId, 2_000);
    expect(await page(owner)).toContain("your apps are paused until the 1st");
  });

  it("lets the owner of more apps choose", async () => {
    const { owner } = await app();
    for (const name of ["Two", "Three", "Four"]) await createAppSpace(owner, name);
    const html = await page(owner);
    expect(html).toContain('id="keep-apps"');
    expect(html.match(/name="app"/g)).toHaveLength(4);
    expect(html.match(/name="app"[^>]* checked/g)).toHaveLength(3);
  });

  it("shows Pro's allowance, the credit and the bill", async () => {
    getPlan.mockResolvedValue(pro(11_000_000, 4_000_000));
    const { owner } = await app();
    const html = await page(owner);
    expect(html).toContain("Pro plan ·");
    expect(html).toMatch(/data-item="allowance".*?\$4\.00 of \$5\.00/s);
    expect(html).toMatch(/data-item="credit".*?\$10\.00/s);
    expect(html).toContain('id="bill"');
    expect(html).not.toContain("Starter credit");
    // There is credit to go on with.
    expect(html).not.toContain('id="plan-warning"');
    getPlan.mockResolvedValue(pro(0, 6_000_000));
    expect(await page(owner)).toContain("It is used up");
  });
});
