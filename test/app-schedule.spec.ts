import { describe, expect, it } from "vitest";

import type { NotifyMessage } from "../src/env";
import { latestRun, nextRun } from "../src/platform/schedule";
import { MAX_FAILURES, runSchedule, sweepSchedules } from "../src/spaces/app/schedules";
import { apiCall, appEnv, appWith, runTool, type TestUser } from "./helpers";

type AppRun = Extract<NotifyMessage, { kind: "app_run" }>;

const CODE = `
export const summary = {
  description: "Daily summary",
  schedule: { daily: "21:00" },
  async run(_, ctx) {
    const n = ((await ctx.state.get("n")) ?? 0) + 1;
    await ctx.state.set("n", n);
    await ctx.state.set("seen", { viewer: ctx.viewer, timezone: ctx.timezone, at: ctx.scheduledFor });
    ctx.notify({ title: "Today", body: "Run " + n });
    return n;
  },
};
export const other = { description: "Not scheduled", run() {} };`;

/** 2030-01-0x 21:00 in Asia/Shanghai: in the future, so that only the test's own clock reaches it. */
const at = (day: number, time = "13:00") => new Date(`2030-01-0${day}T${time}:00Z`);

const rowOf = (spaceId: string, action = "summary") => appEnv.DB.prepare("SELECT * FROM app_schedule WHERE space_id = ? AND action = ?").bind(spaceId, action).first<any>();
const setNext = (spaceId: string, next: Date) => appEnv.DB.prepare("UPDATE app_schedule SET next_run_at = ? WHERE space_id = ?").bind(next.getTime(), spaceId).run();
const reminders = async (spaceId: string) => (await appEnv.DB.prepare("SELECT * FROM reminder WHERE space_id = ? ORDER BY key").bind(spaceId).all<any>()).results;
const values = async (user: TestUser, spaceId: string) => (await runTool(user, spaceId, "get_state")).body.result.values;
const actionsOf = async (user: TestUser, spaceId: string) => (await runTool(user, spaceId, "list_actions")).body.result.actions as { name: string; schedule: any }[];

/** Sweeps at `now` with a queue that only records; returns this space's messages. */
async function sweep(spaceId: string, now: Date) {
  const sent: AppRun[] = [];
  const queue = { send: async (message: AppRun) => void sent.push(message) } as unknown as Queue<NotifyMessage>;
  await sweepSchedules({ ...appEnv, NOTIFY_QUEUE: queue }, now);
  return sent.filter((m) => m.spaceId === spaceId);
}
const message = (spaceId: string, dueAt: Date, schedule: AppRun["schedule"] = { daily: "21:00" }): AppRun => ({ kind: "app_run", spaceId, action: "summary", schedule, dueAt: dueAt.getTime() });

describe("schedule times", () => {
  it("finds the next and the latest daily time in the space's zone, across clock changes", () => {
    const daily = { daily: "21:00" };
    expect(nextRun(daily, "Asia/Shanghai", at(1, "12:59"))).toEqual(at(1));
    expect(nextRun(daily, "Asia/Shanghai", at(1))).toEqual(at(2));
    expect(latestRun(daily, "Asia/Shanghai", at(2, "12:59"))).toEqual(at(1));
    expect(latestRun(daily, "Asia/Shanghai", at(2))).toEqual(at(2));
    // New York: UTC-5 until 2026-03-08, then UTC-4.
    expect(nextRun(daily, "America/New_York", new Date("2026-03-08T02:30:00Z"))).toEqual(new Date("2026-03-09T01:00:00Z"));
    // 02:30 does not exist on that day; it still runs once and moves on.
    const skipped = nextRun({ daily: "02:30" }, "America/New_York", new Date("2026-03-08T05:00:00Z"));
    expect(skipped.getTime()).toBeLessThan(Date.parse("2026-03-08T08:00:00Z"));
    expect(nextRun({ daily: "02:30" }, "America/New_York", skipped)).toEqual(new Date("2026-03-09T06:30:00Z"));
  });

  it("runs intervals on round times", () => {
    expect(nextRun({ everyMinutes: 15 }, "Asia/Shanghai", at(1, "13:00"))).toEqual(at(1, "13:15"));
    expect(latestRun({ everyMinutes: 60 }, "Asia/Shanghai", at(1, "13:59"))).toEqual(at(1, "13:00"));
  });
});

describe("scheduled actions", () => {
  it("queues an action when its time comes and runs it once, with nobody's identity", async () => {
    const { owner, spaceId } = await appWith(CODE);
    await setNext(spaceId, at(1));
    expect(await sweep(spaceId, at(1, "12:55"))).toEqual([]);
    const [queued, ...rest] = await sweep(spaceId, at(1, "13:05"));
    expect(rest).toEqual([]);
    expect(queued).toEqual(message(spaceId, at(1)));
    expect((await rowOf(spaceId)).next_run_at).toBe(at(2).getTime());
    expect(await sweep(spaceId, at(1, "13:10"))).toEqual([]);

    // The queue may deliver twice.
    await runSchedule(appEnv, queued!);
    await runSchedule(appEnv, queued!);
    expect(await values(owner, spaceId)).toEqual({ n: 1, seen: { viewer: null, timezone: "Asia/Shanghai", at: at(1).toISOString() } });
    expect(await reminders(spaceId)).toMatchObject([{ kind: "scheduled", title: "Today", body: "Run 1", url: `/spaces/${spaceId}`, due_at: at(1).getTime() }]);

    const actions = await actionsOf(owner, spaceId);
    expect(actions.find((a) => a.name === "summary")!.schedule).toMatchObject({ daily: "21:00", nextRunAt: "2030-01-02 21:00", lastError: null });
    expect(actions.find((a) => a.name === "other")!.schedule).toBeNull();
    const usage = await appEnv.DB.prepare("SELECT SUM(runs) AS runs, SUM(scheduled_runs) AS scheduled FROM code_usage WHERE space_id = ?").bind(spaceId).first();
    expect(usage).toEqual({ runs: 2, scheduled: 1 });

    // By hand it runs as the caller and pushes nothing.
    await runTool(owner, spaceId, "call_action", { action: "summary" });
    expect((await values(owner, spaceId)).seen).toMatchObject({ viewer: { name: "Owner" }, at: null });
    expect(await reminders(spaceId)).toHaveLength(1);
  });

  it("runs only the latest of several missed times", async () => {
    const { spaceId } = await appWith(CODE);
    await setNext(spaceId, at(1));
    expect(await sweep(spaceId, at(4, "15:00"))).toEqual([message(spaceId, at(4))]);
    expect((await rowOf(spaceId)).next_run_at).toBe(at(5).getTime());
  });

  it("stays due when the queue does not take it", async () => {
    const { spaceId } = await appWith(CODE);
    await setNext(spaceId, at(1));
    const broken = { send: () => Promise.reject(new Error("queue down")) } as unknown as Queue<NotifyMessage>;
    await sweepSchedules({ ...appEnv, NOTIFY_QUEUE: broken }, at(1, "13:05"));
    expect(await sweep(spaceId, at(1, "13:10"))).toEqual([message(spaceId, at(1))]);
  });

  it("follows the code: changed, removed and deleted schedules do not run", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const publish = (content: string) => runTool(owner, spaceId, "write_app_file", { path: "actions.js", content });
    await setNext(spaceId, at(1));
    await publish(`${CODE}\n// unchanged schedule`);
    expect((await rowOf(spaceId)).next_run_at).toBe(at(1).getTime());

    await publish(CODE.replace("21:00", "08:00"));
    expect((await rowOf(spaceId)).next_run_at).not.toBe(at(1).getTime());
    await runSchedule(appEnv, message(spaceId, at(1)));
    expect(await values(owner, spaceId)).toEqual({});

    await publish("export const other = { description: 'x', run() {} };");
    expect(await rowOf(spaceId)).toBeNull();
    await runSchedule(appEnv, message(spaceId, at(1), { daily: "08:00" }));

    await publish(CODE);
    await apiCall(owner, "DELETE", `/spaces/${spaceId}`);
    expect(await rowOf(spaceId)).toBeNull();
    await expect(runSchedule(appEnv, message(spaceId, at(1)))).resolves.toBeUndefined();
  });

  it("moves with the space's time zone", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const hour = async () => new Date((await rowOf(spaceId)).next_run_at).getUTCHours();
    expect(await hour()).toBe(13);
    expect((await apiCall(owner, "PATCH", `/spaces/${spaceId}`, { timezone: "Asia/Tokyo" })).status).toBe(200);
    expect(await hour()).toBe(12);
  });

  it("pauses after repeated failures, says so once, and starts again on publish", async () => {
    const broken = CODE.replace("return n;", 'throw new Error("no data");');
    const { owner, spaceId } = await appWith(broken);
    for (let day = 1; day <= MAX_FAILURES; day++) {
      expect((await rowOf(spaceId)).next_run_at).not.toBeNull();
      await runSchedule(appEnv, message(spaceId, at(day)));
      await runSchedule(appEnv, message(spaceId, at(day)));
      expect((await rowOf(spaceId)).failures).toBe(day);
    }
    expect(await values(owner, spaceId)).toEqual({});
    expect((await actionsOf(owner, spaceId)).find((a) => a.name === "summary")!.schedule).toMatchObject({ nextRunAt: null, lastError: "no data" });
    expect(await reminders(spaceId)).toMatchObject([{ title: "Lunch", body: expect.stringContaining("summary kept failing") }]);
    expect(await sweep(spaceId, at(9))).toEqual([]);

    await runTool(owner, spaceId, "write_app_file", { path: "actions.js", content: CODE });
    expect(await rowOf(spaceId)).toMatchObject({ failures: 0, next_run_at: expect.any(Number) });
  });

  it("refuses schedules it cannot keep and bad notifications", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const publish = (content: string) => runTool(owner, spaceId, "write_app_file", { path: "actions.js", content });
    const one = (schedule: string, extra = "") => `export const a = { description: "x", schedule: ${schedule}, ${extra} run() {} };`;
    for (const code of [
      one("{ daily: '25:00' }"),
      one("{ everyMinutes: 5 }"),
      one("{ everyMinutes: 17 }"),
      one("{ everyMinutes: 2000 }"),
      one("{ daily: '09:00', everyMinutes: 60 }"),
      one("'daily'"),
      one("{ daily: '09:00' }", "input: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] },"),
      Array.from({ length: 6 }, (_, i) => one("{ daily: '09:00' }").replace("const a", `const a${i}`)).join("\n"),
    ]) {
      const refused = await publish(code);
      expect(refused.status, code).toBe(400);
    }
    expect((await publish(one("{ everyMinutes: 5 }"))).body.error.message).toMatch(/schedule\.everyMinutes: .*15/);
    for (const notice of ["{}", "{ title: 'x', body: '' }", "null", "{ title: 'x'.repeat(81), body: 'y' }"]) {
      await publish(`export const a = { description: "x", run(_, ctx) { ctx.notify(${notice}); } };`);
      expect((await runTool(owner, spaceId, "call_action", { action: "a" })).body.error.message, notice).toMatch(/ctx\.notify/);
    }
  });
});
