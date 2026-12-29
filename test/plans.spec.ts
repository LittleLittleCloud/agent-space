import { createExecutionContext, runInDurableObject, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import worker from "../src/index";
import type { BillingService, Payments, Plan } from "../src/platform/billing-service";
import { utcDay } from "../src/platform/meter";
import { checkDesktop, checkFiles, checkMachineCall, checkNewMachine, checkRun, FREE_FEED_LIMITS, FREE_LIMITS, FREE_MACHINE_LIMITS, keepItems, planView, PRO_LIMITS } from "../src/platform/plans";
import { sharedBills } from "../src/platform/shared-billing";
import { runSchedule } from "../src/spaces/app/schedules";
import { addMember, apiCall, appEnv, appWith, BASE, createAppSpace, createFeedingSpace, runTool, signUp, type TestUser } from "./helpers";

const FREE: Plan = { plan: "free" };
const pro = (available: number, used = 0): Plan => ({ plan: "pro", allowance: 5_000_000, used, available });
const getPlan = vi.fn<BillingService["getPlan"]>();
const getBalance = vi.fn<BillingService["getBalance"]>();
const getUsage = vi.fn<BillingService["getUsage"]>();
const getPayments = vi.fn<BillingService["getPayments"]>();
const checkout = vi.fn<BillingService["checkout"]>();
const openPortal = vi.fn<BillingService["openPortal"]>();
const BILLING: BillingService = { getPlan, getBalance, getUsage, reportDay: async () => {}, getPayments, checkout, openPortal };
const env = { ...appEnv, BILLING };

beforeEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  getPlan.mockResolvedValue(FREE);
  getPayments.mockResolvedValue(null);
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
    await checkFiles(env, { id: spaceId, type: "app" }, 0);
    await checkFiles(env, { id: spaceId, type: "app" }, 10);
    await expect(checkFiles(env, { id: spaceId, type: "app" }, 11)).rejects.toMatchObject({ code: "quota_exceeded" });
    await addFile(spaceId, owner.id, 10);
    await expect(checkFiles(env, { id: spaceId, type: "app" }, 0)).rejects.toMatchObject({ code: "quota_exceeded" });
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
  const keep = (user: TestUser, spaceIds: unknown) => as(user, "PUT", "/api/plan/keep", { ids: spaceIds });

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
    await checkFiles(env, { id: spaceId, type: "app" }, 1);

    getPlan.mockResolvedValue(pro(0, 5_000_000));
    await useBilling(spaceId);
    expect((await run(owner, spaceId)).body.error.code).toBe("credit_exhausted");
    expect((await publish(owner, spaceId)).status).toBe(402);
    await expect(checkFiles(env, { id: spaceId, type: "app" }, 1)).rejects.toMatchObject({ code: "credit_exhausted" });
  });

  it("has more apps", async () => {
    getPlan.mockResolvedValue(pro(1));
    const owner = await signUp("Owner");
    for (let i = 0; i < PRO_LIMITS.apps; i++) await createAppSpace(owner, `App ${i}`);
    expect((await newApp(owner, "One more")).text).toContain("plan has 20 apps");
  });
});

describe("Baby Log", () => {
  it("has 1 GB for the photos and videos of all the owner's logs on Free", async () => {
    const owner = await signUp("Owner");
    const [first, second] = [await createFeedingSpace(owner, "One"), await createFeedingSpace(owner, "Two")];
    const log = { id: first, type: "feeding" };
    await addFile(second, owner.id, FREE_FEED_LIMITS.fileBytes - 10);
    // An app's files are App Space's.
    await addFile(await createAppSpace(owner, "App"), owner.id, 1000);
    await checkFiles(env, log, 10);
    await expect(checkFiles(env, log, 11)).rejects.toMatchObject({ code: "quota_exceeded", message: expect.stringContaining("1 GB") });
    expect(getPlan).toHaveBeenLastCalledWith({ userId: owner.id, service: "feed" });
    expect(await planView(env, owner.id, "feed")).toMatchObject({ itemLimit: null, counts: [{ id: "files", used: FREE_FEED_LIMITS.fileBytes - 10 }] });
    await expect(keepItems(env, owner.id, "feed", [first])).rejects.toMatchObject({ code: "invalid_input" });

    getPlan.mockResolvedValue(pro(1));
    await checkFiles(env, log, 1000);
    getPlan.mockResolvedValue(pro(0, 5_000_000));
    await expect(checkFiles(env, log, 1)).rejects.toMatchObject({ code: "credit_exhausted" });
    getPlan.mockResolvedValue(null);
    await checkFiles(env, log, 1000);
  });

  it("takes text when the files are full, and refuses an upload", async () => {
    const owner = await signUp("Owner");
    const spaceId = await createFeedingSpace(owner);
    await addFile(spaceId, owner.id, FREE_FEED_LIMITS.fileBytes);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(60).fill(0)]);
    const upload = await worker.fetch(
      new Request(`${BASE}/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { cookie: owner.cookie, origin: BASE }, body: jpeg }),
      env,
      createExecutionContext(),
    );
    expect(upload.status).toBe(413);
    expect(await upload.text()).toContain("1 GB");
    expect((await as(owner, "POST", `/api/spaces/${spaceId}/tools/log_bath`, { input: { durationMin: 10 } })).status).toBe(200);
  });
});

describe("Machine Space", () => {
  /** A space with this many computers, oldest first. */
  async function computers(n: number) {
    const owner = await signUp("Owner");
    const created = await apiCall<{ id: string }>(owner, "POST", "/spaces", { type: "machine", name: "Lab", displayName: "Owner", timezone: "Asia/Shanghai", locale: "en" });
    const spaceId = created.body.id;
    const ids = Array.from({ length: n }, () => crypto.randomUUID());
    if (n) {
      await appEnv.DB.batch(
        ids.map((id, i) =>
          appEnv.DB.prepare("INSERT INTO machine (id, space_id, name, settings, paired_at, host_info, created_by, created_via, recorded_at) VALUES (?, ?, ?, '{}', 1, ?, ?, 'Web', ?)").bind(
            id, spaceId, `PC ${i}`, JSON.stringify({ hostname: "pc", desktop: "container", browser: "container" }), owner.id, i,
          ),
        ),
      );
    }
    return { owner, spaceId, ids };
  }
  const tool = (user: TestUser, spaceId: string, name: string, input: unknown) => as(user, "POST", `/api/spaces/${spaceId}/tools/${name}`, { input });
  const paused = (spaceId: string, id: string) => checkMachineCall(env, spaceId, id).then(() => false, (error) => (error.message as string).includes("choose which ones work"));

  it("stops new commands at the month's 2,000 on Free, not looking at the computer", async () => {
    const { owner, spaceId, ids } = await computers(1);
    await addMeter(spaceId, "machine_calls", FREE_MACHINE_LIMITS.calls - 1);
    await checkMachineCall(env, spaceId, ids[0]!);
    // It is offline: not counted.
    expect((await tool(owner, spaceId, "exec", { command: "ls" })).text).toContain("machine_offline");
    await checkMachineCall(env, spaceId, ids[0]!);
    await addMeter(spaceId, "machine_calls", 1);
    const refused = await tool(owner, spaceId, "exec", { command: "ls" });
    expect(refused.status).toBe(402);
    expect(refused.text).toContain("2,000 commands");
    expect((await tool(owner, spaceId, "status", {})).status).toBe(200);
    for (const [name, input] of [["exec_output", { jobId: "job-1" }], ["exec_kill", { jobId: "job-1" }]] as const) {
      expect((await tool(owner, spaceId, name, input)).text).toContain("machine_offline");
    }
    getPlan.mockResolvedValue(pro(1));
    await checkMachineCall(env, spaceId, ids[0]!);
    getPlan.mockResolvedValue(pro(0, 5_000_000));
    await expect(checkMachineCall(env, spaceId, ids[0]!)).rejects.toMatchObject({ code: "credit_exhausted" });
    getPlan.mockResolvedValue(null);
    await checkMachineCall(env, spaceId, ids[0]!);
  });

  it("has five computers on Free and more on Pro", async () => {
    const { owner, spaceId } = await computers(FREE_MACHINE_LIMITS.machines - 1);
    const add = () => as(owner, "POST", `/api/spaces/${spaceId}/machines`, { name: `New ${crypto.randomUUID().slice(0, 6)}` });
    expect((await add()).status).toBe(201);
    const refused = await add();
    expect(refused.status).toBe(402);
    expect(refused.text).toContain("5 computers over all");
    getPlan.mockResolvedValue(pro(1));
    for (let i = FREE_MACHINE_LIMITS.machines; i < PRO_LIMITS.machines; i++) expect((await add()).status).toBe(201);
    expect((await add()).text).toContain(`${PRO_LIMITS.machines} computers`);
    getPlan.mockResolvedValue(null);
    await checkNewMachine(env, spaceId);
  });

  it("lets the owner choose which computers work", async () => {
    const { owner, spaceId, ids } = await computers(7);
    const c = ids[6]!;
    expect(await Promise.all(ids.map((id) => paused(spaceId, id)))).toEqual([false, false, false, false, false, true, true]);
    await expect(keepItems(env, owner.id, "machine", ids.slice(0, 6))).rejects.toMatchObject({ code: "invalid_input" });
    await expect(keepItems(env, owner.id, "machine", [(await computers(1)).ids[0]])).rejects.toMatchObject({ code: "not_found" });
    await keepItems(env, owner.id, "machine", [c]);
    expect(await Promise.all(ids.map((id) => paused(spaceId, id)))).toEqual([false, false, false, false, true, true, false]);
    expect((await planView(env, owner.id, "machine"))!.items[0]).toEqual({ id: c, name: "PC 6 · Lab", runs: true });
    getPlan.mockResolvedValue(pro(1));
    expect(await Promise.all(ids.map((id) => paused(spaceId, id)))).toEqual(ids.map(() => false));
    const heir = await addMember(owner, spaceId, "admin", "Heir");
    await apiCall(owner, "POST", `/spaces/${spaceId}/transfer`, { userId: heir.id });
    expect(await appEnv.DB.prepare("SELECT COUNT(*) AS n FROM machine WHERE space_id = ? AND kept_at IS NOT NULL").bind(spaceId).first("n")).toBe(0);
  });

  it("keeps the remote desktop for Pro", async () => {
    const { owner, spaceId, ids } = await computers(1);
    const open = () => as(owner, "POST", `/api/spaces/${spaceId}/machines/${ids[0]}/desktop`, {});
    for (const refused of [await open(), await tool(owner, spaceId, "desktop", {}), await tool(owner, spaceId, "browser", { action: "handoff" })]) {
      expect(refused.status).toBe(402);
      expect(refused.text).toContain("part of the Pro plan");
    }
    getPlan.mockResolvedValue(pro(1));
    expect((await tool(owner, spaceId, "desktop", {})).status).toBe(200);
    getPlan.mockResolvedValue(pro(0, 5_000_000));
    await expect(checkDesktop(env, spaceId, ids[0]!)).rejects.toMatchObject({ code: "credit_exhausted" });
  });

  it("lists only its own items on the bill", async () => {
    const { owner } = await computers(1);
    const bills = await sharedBills(env, owner.id, [], Date.now(), "machine");
    expect(bills!.bill.lines.map((l) => l.item)).toEqual(["desktop_seconds", "machine_calls", "machine_call_seconds"]);
    expect(getPlan).toHaveBeenLastCalledWith({ userId: owner.id, service: "machine" });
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
    expect(html).toMatch(/data-item="items".*?1 of 3/s);
    expect(html).toMatch(/data-item="files".*?0 [KM]?B of 200 MB/s);
    expect(html).toContain("More than 80% is used");
    expect(html).not.toContain('id="bill"');
    expect(html).not.toContain('id="keep-items"');
    expect(await page(owner, `?space=${spaceId}`)).not.toContain('id="plan"');
    await addRuns(spaceId, 2_000);
    expect(await page(owner)).toContain("your apps are paused until the 1st");
  });

  it("lets the owner of more apps choose", async () => {
    const { owner } = await app();
    for (const name of ["Two", "Three", "Four"]) await createAppSpace(owner, name);
    const html = await page(owner);
    expect(html).toContain('id="keep-items"');
    expect(html.match(/name="item"/g)).toHaveLength(4);
    expect(html.match(/name="item"[^>]* checked/g)).toHaveLength(3);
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

describe("paying", () => {
  const FOR_SALE: Payments = { subscription: null, portal: false, pro: { month: 5_000_000, year: 50_000_000, allowance: 5_000_000 }, topUp: { min: 10_000_000, max: 50_000_000 } };
  const until = Date.parse("2027-01-28T09:00:00Z");
  const subscribed = (more = {}): Payments => ({ ...FOR_SALE, portal: true, subscription: { interval: "month", until, ends: false, pastDue: false, ...more } });
  const page = async (user: TestUser, query = "") => (await as(user, "GET", `/usage${query}`)).text;
  const buy = (user: TestUser, body: unknown) => as(user, "POST", "/api/plan/checkout", body);

  it("offers nothing where billing sells nothing, or cannot be reached", async () => {
    const owner = await signUp("Owner");
    expect(await page(owner)).not.toContain('id="payments"');
    getPayments.mockRejectedValue(new Error("down"));
    expect(await page(owner)).toContain('id="plan"');
    expect((await buy(owner, { kind: "pro", interval: "month" })).status).toBe(400);
    expect(checkout).not.toHaveBeenCalled();
  });

  it("offers Pro on Free, at billing's prices", async () => {
    getPayments.mockResolvedValue(FOR_SALE);
    const owner = await signUp("Owner");
    const html = await page(owner);
    expect(html).toContain("Pro, $5 a month");
    expect(html).toContain("Pro, $50 a year");
    expect(html).not.toContain("Add credit");
    expect(html).not.toContain('data-form="portal"');
    expect(await page(owner, "?paid=pro")).toContain("as soon as Stripe confirms it");
  });

  it("offers credit on Pro, and says when it renews, ends or was not paid", async () => {
    getPlan.mockResolvedValue(pro(1));
    getPayments.mockResolvedValue(subscribed());
    const owner = await signUp("Owner");
    const html = await page(owner, "?paid=pro");
    expect(html).toContain("You pay $5 a month. It renews on January 28, 2027.");
    expect(html).toContain("You are on Pro.");
    expect(html).toContain("Add credit");
    // 100 is over the limit here.
    expect([...html.matchAll(/<option value="(\d+)"/g)].map((m) => m[1])).toEqual(["10", "25", "50"]);
    expect(html).not.toContain("data-interval");
    expect(html).toContain('data-form="portal"');
    getPayments.mockResolvedValue(subscribed({ ends: true }));
    expect(await page(owner)).toContain("Pro ends on January 28, 2027");
    getPayments.mockResolvedValue(subscribed({ pastDue: true }));
    expect(await page(owner)).toContain("could not be paid");
  });

  it("sends the signed-in user to Stripe, and back to the usage page", async () => {
    getPayments.mockResolvedValue(FOR_SALE);
    checkout.mockResolvedValue({ ok: true, url: "https://checkout.stripe.com/x" });
    const owner = await signUp("Owner");
    // Who pays, and where Stripe sends them, is not for the browser to say.
    const bought = await buy(owner, { kind: "pro", interval: "year", userId: "someone", successUrl: "https://evil.example" });
    expect(JSON.parse(bought.text)).toEqual({ url: "https://checkout.stripe.com/x" });
    const common = { userId: owner.id, email: owner.email, service: "agentspace", locale: "en", cancelUrl: `${BASE}/usage` };
    expect(checkout).toHaveBeenLastCalledWith({ ...common, kind: "pro", interval: "year", successUrl: `${BASE}/usage?paid=pro` });
    await buy(owner, { kind: "topup", usd: "25" });
    expect(checkout).toHaveBeenLastCalledWith({ ...common, kind: "topup", amount: 25_000_000, successUrl: `${BASE}/usage?paid=topup` });
  });

  it("refuses other amounts, and says why billing refused", async () => {
    getPayments.mockResolvedValue(FOR_SALE);
    const owner = await signUp("Owner");
    for (const body of [{ kind: "topup", usd: "9" }, { kind: "topup", usd: "51" }, { kind: "topup", usd: "10.5" }, { kind: "pro", interval: "day" }, {}]) expect((await buy(owner, body)).status).toBe(400);
    expect(checkout).not.toHaveBeenCalled();
    checkout.mockResolvedValue({ ok: false, reason: "subscribed" });
    expect((await buy(owner, { kind: "pro", interval: "month" })).text).toContain("already pay");
    expect((await worker.fetch(new Request(`${BASE}/api/plan/checkout`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: "{}" }), env, createExecutionContext())).status).toBe(401);
  });

  it("opens Stripe's page for those who have paid", async () => {
    const owner = await signUp("Owner");
    openPortal.mockResolvedValue(null);
    expect((await as(owner, "POST", "/api/plan/portal", {})).status).toBe(400);
    openPortal.mockResolvedValue({ url: "https://billing.stripe.com/x" });
    expect(JSON.parse((await as(owner, "POST", "/api/plan/portal", {})).text)).toEqual({ url: "https://billing.stripe.com/x" });
    expect(openPortal).toHaveBeenLastCalledWith({ userId: owner.id, returnUrl: `${BASE}/usage` });
  });
});
