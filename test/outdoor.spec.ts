import { describe, expect, it } from "vitest";

import { formatSpaceTime } from "../src/lib/time";
import { addMember, apiCall, createFeedingSpace, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

const minutesAgo = (m: number) => formatSpaceTime(new Date(Date.now() - m * 60_000), "Asia/Shanghai").replace(" ", "T");

describe("time outdoors", () => {
  it("logs time outdoors with its duration and writes it into the activity line", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);

    const logged = await tool(mom, spaceId, "log_outdoor", { durationMin: 40, occurredAt: minutesAgo(90), note: "公园" });
    expect(logged.status, JSON.stringify(logged.body)).toBe(200);
    const event = logged.body.result.event;
    expect(event).toMatchObject({ kind: "outdoor", amount: null, note: "公园" });
    expect(new Date(event.endedAt.replace(" ", "T")).getTime() - new Date(event.occurredAt.replace(" ", "T")).getTime()).toBe(40 * 60_000);

    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${spaceId}/activity`);
    const summaries = activity.body.items.map((i) => i.summary);
    expect(summaries.some((s) => /^妈妈 记录户外活动（\d\d:\d\d，40 分钟）$/.test(s)), summaries.join("\n")).toBe(true);

    const listed = await tool(mom, spaceId, "list_events", { kind: "outdoor" });
    expect(listed.body.result.events).toHaveLength(1);
  });

  it("needs a sensible duration, refuses amounts and keeps an end time when corrected", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    expect((await tool(mom, spaceId, "log_outdoor", {})).status).toBe(400);
    expect((await tool(mom, spaceId, "log_outdoor", { durationMin: 0 })).status).toBe(400);
    expect((await tool(mom, spaceId, "log_outdoor", { durationMin: 721 })).status).toBe(400);

    // Both times are taken at once: a minute that passes between two calls would make it 61.
    const [start, end] = [minutesAgo(120), minutesAgo(60)];
    const id = (await tool(mom, spaceId, "log_outdoor", { durationMin: 30, occurredAt: start })).body.result.event.id;
    expect((await tool(mom, spaceId, "update_event", { eventId: id, amount: 100 })).status).toBe(400);
    expect((await tool(mom, spaceId, "update_event", { eventId: id, endedAt: null })).status).toBe(400);
    const longer = await tool(mom, spaceId, "update_event", { eventId: id, endedAt: end });
    expect(longer.status, JSON.stringify(longer.body)).toBe(200);
    expect((await tool(mom, spaceId, "summarize", { lastHours: 3 })).body.result.outdoor).toMatchObject({ count: 1, minutes: 60 });
  });

  it("summarize totals the minutes outdoors, counting only what has happened so far", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    expect((await tool(mom, spaceId, "summarize", { lastHours: 6 })).body.result.outdoor).toMatchObject({ count: 0, minutes: 0 });

    await tool(mom, spaceId, "log_outdoor", { durationMin: 30, occurredAt: minutesAgo(240) });
    await tool(mom, spaceId, "log_outdoor", { durationMin: 45, occurredAt: minutesAgo(120) });
    // Still out: started 10 minutes ago, planned for an hour; only the 10 minutes so far count.
    await tool(mom, spaceId, "log_outdoor", { durationMin: 60, occurredAt: minutesAgo(10) });
    const s = (await tool(mom, spaceId, "summarize", { lastHours: 6 })).body.result;
    expect(s.outdoor.count).toBe(3);
    expect(s.outdoor.minutes).toBeGreaterThanOrEqual(30 + 45 + 9);
    expect(s.outdoor.minutes).toBeLessThanOrEqual(30 + 45 + 11);
  });

  it("imports past time outdoors", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const imported = await tool(mom, spaceId, "import_events", {
      events: [
        { kind: "outdoor", occurredAt: minutesAgo(30 * 60), durationMin: 60 },
        { kind: "outdoor", occurredAt: minutesAgo(30 * 60), durationMin: 60 },
        { kind: "outdoor", occurredAt: minutesAgo(80 * 60), durationMin: 20 },
      ],
    });
    expect(imported.status, JSON.stringify(imported.body)).toBe(200);
    expect(imported.body.result).toMatchObject({ imported: 2, duplicates: 1 });
    expect((await tool(mom, spaceId, "import_events", { events: [{ kind: "outdoor", occurredAt: minutesAgo(60) }] })).status).toBe(400);
  });

  it("lets admins turn the trends' outdoor time on and off; members cannot", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const space = async () => (await apiCall<{ space: { settings: Record<string, unknown> } }>(mom, "GET", `/spaces/${spaceId}`)).body.space;
    expect((await space()).settings.showOutdoorTime ?? true).toBe(true);

    const off = await tool(mom, spaceId, "set_display_settings", { showOutdoorTime: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.result).toEqual({ showOutdoorTime: false });
    expect((await space()).settings).toMatchObject({ showOutdoorTime: false, babyName: "小满" });

    const dad = await addMember(mom, spaceId, "member", "爸爸");
    expect((await tool(dad, spaceId, "set_display_settings", { showOutdoorTime: true })).status).toBe(403);
    expect((await space()).settings.showOutdoorTime).toBe(false);
  });
});
