import { describe, expect, it } from "vitest";

import { formatSpaceTime } from "../src/lib/time";
import { apiCall, createFeedingSpace, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

const hoursAgo = (h: number) => formatSpaceTime(new Date(Date.now() - h * 3_600_000), "Asia/Shanghai").replace(" ", "T");

describe("bath log", () => {
  it("logs a bath with and without a duration and writes it into the activity line", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);

    const timed = await tool(mom, spaceId, "log_bath", { durationMin: 10, occurredAt: hoursAgo(3) });
    expect(timed.status, JSON.stringify(timed.body)).toBe(200);
    const event = timed.body.result.event;
    expect(event).toMatchObject({ kind: "bath", amount: null, note: null });
    expect(new Date(event.endedAt.replace(" ", "T")).getTime() - new Date(event.occurredAt.replace(" ", "T")).getTime()).toBe(10 * 60_000);

    const plain = await tool(mom, spaceId, "log_bath", { note: "用了新的沐浴露" });
    expect(plain.body.result.event).toMatchObject({ kind: "bath", endedAt: null, note: "用了新的沐浴露" });

    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${spaceId}/activity`);
    const summaries = activity.body.items.map((i) => i.summary);
    expect(summaries.some((s) => /^妈妈 记录洗澡（\d\d:\d\d，10 分钟）$/.test(s)), summaries.join("\n")).toBe(true);
    expect(summaries.some((s) => /^妈妈 记录洗澡（\d\d:\d\d）$/.test(s)), summaries.join("\n")).toBe(true);

    const listed = await tool(mom, spaceId, "list_events", { kind: "bath" });
    expect(listed.body.result.events).toHaveLength(2);
  });

  it("refuses bad durations and amounts, and can be corrected", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    expect((await tool(mom, spaceId, "log_bath", { durationMin: 0 })).status).toBe(400);
    expect((await tool(mom, spaceId, "log_bath", { durationMin: 500 })).status).toBe(400);

    const id = (await tool(mom, spaceId, "log_bath", { occurredAt: hoursAgo(2) })).body.result.event.id;
    expect((await tool(mom, spaceId, "update_event", { eventId: id, amount: 100 })).status).toBe(400);
    const moved = await tool(mom, spaceId, "update_event", { eventId: id, occurredAt: hoursAgo(1), note: "晚上洗的" });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.result.event).toMatchObject({ kind: "bath", note: "晚上洗的" });
  });

  it("summarize reports today's baths and the last one, even from days ago", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    expect((await tool(mom, spaceId, "summarize")).body.result).toMatchObject({ baths: { count: 0 }, lastBath: null });

    await tool(mom, spaceId, "log_bath", { occurredAt: hoursAgo(50) });
    const s = (await tool(mom, spaceId, "summarize")).body.result;
    expect(s.baths.count).toBe(0);
    expect(s.lastBath.minutesAgo).toBeGreaterThanOrEqual(50 * 60 - 1);
  });

  it("imports past baths", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const imported = await tool(mom, spaceId, "import_events", {
      events: [
        { kind: "bath", occurredAt: hoursAgo(30), durationMin: 15 },
        { kind: "bath", occurredAt: hoursAgo(30), durationMin: 15 },
        { kind: "bath", occurredAt: hoursAgo(80) },
      ],
    });
    expect(imported.status, JSON.stringify(imported.body)).toBe(200);
    expect(imported.body.result).toMatchObject({ imported: 2, duplicates: 1 });
  });
});
