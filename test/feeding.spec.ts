import { describe, expect, it } from "vitest";

import { formatSpaceTime } from "../src/lib/time";
import { apiCall, createFeedingSpace, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

function localMinutesAgo(minutes: number) {
  return formatSpaceTime(new Date(Date.now() - minutes * 60_000), "Asia/Shanghai").replace(" ", "T");
}

describe("feeding space type", () => {
  it("interprets local times in the space time zone", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const at = localMinutesAgo(90);
    const logged = await tool(mom, spaceId, "log_feed", { method: "bottle_breastmilk", amount: 80, occurredAt: at });
    expect(logged.status).toBe(200);
    expect(logged.body.result.event.occurredAt).toBe(at.replace("T", " "));
    expect(logged.body.result.event.recordedVia).toBe("Web");

    const offset = await tool(mom, spaceId, "log_diaper", { diaper: "wet", occurredAt: new Date(Date.now() - 3_600_000).toISOString() });
    expect(offset.status).toBe(200);

    const future = await tool(mom, spaceId, "log_diaper", { diaper: "wet", occurredAt: localMinutesAgo(-60) });
    expect(future.status).toBe(400);
    expect((await tool(mom, spaceId, "log_diaper", { diaper: "wet", occurredAt: "yesterday" })).status).toBe(400);
  });

  it("summarizes the last hours with totals and time since last events", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await tool(mom, spaceId, "log_feed", { method: "bottle_formula", amount: 120, occurredAt: localMinutesAgo(240) });
    await tool(mom, spaceId, "log_feed", { method: "bottle_formula", amount: 4, unit: "oz", occurredAt: localMinutesAgo(60) });
    await tool(mom, spaceId, "log_diaper", { diaper: "both", occurredAt: localMinutesAgo(30) });
    await tool(mom, spaceId, "log_diaper", { diaper: "wet", occurredAt: localMinutesAgo(10) });
    const s = (await tool(mom, spaceId, "summarize", { lastHours: 6 })).body.result;
    expect(s.feeds).toEqual({ count: 2, total: "238 ml", byMethod: { bottle_formula: 2 } });
    expect(s.diapers).toEqual({ count: 2, wet: 2, dirty: 1 });
    // Local times are minute-precision, so "ago" can be up to a minute more.
    expect(s.lastFeed.ago).toMatch(/^1 h( 1 min)?$/);
    expect(s.lastDiaper.ago).toMatch(/^1[01] min$/);
  });

  it("records how long a feed took, for bottles too, and corrects it", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const start = localMinutesAgo(90);
    const logged = (await tool(mom, spaceId, "log_feed", { method: "bottle_formula", amount: 90, durationMin: 20, occurredAt: start })).body.result.event;
    expect(logged).toMatchObject({ durationMin: 20, endedAt: localMinutesAgo(70).replace("T", " ") });

    const update = (input: Record<string, unknown>) => tool(mom, spaceId, "update_event", { eventId: logged.id, ...input });
    expect((await update({ durationMin: 25 })).body.result.event.durationMin).toBe(25);
    // Moving the start, even past the old end, keeps the duration.
    const movedTo = localMinutesAgo(40);
    expect((await update({ occurredAt: movedTo })).body.result.event).toMatchObject({ occurredAt: movedTo.replace("T", " "), durationMin: 25 });
    expect((await update({ durationMin: 10, endedAt: localMinutesAgo(5) })).status).toBe(400);
    expect((await update({ durationMin: 0 })).status).toBe(400);
    expect((await update({ durationMin: null })).body.result.event).toMatchObject({ durationMin: null, endedAt: null });

    const diaper = (await tool(mom, spaceId, "log_diaper", { diaper: "wet" })).body.result.event;
    expect(diaper.durationMin).toBeNull();
    expect((await tool(mom, spaceId, "update_event", { eventId: diaper.id, durationMin: 5 })).status).toBe(400);
  });

  it("tracks sleep start/end and refuses overlapping sleeps", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    expect((await tool(mom, spaceId, "log_sleep", { action: "end" })).status).toBe(409);
    expect((await tool(mom, spaceId, "log_sleep", { action: "start", at: localMinutesAgo(95) })).status).toBe(200);
    expect((await tool(mom, spaceId, "log_sleep", { action: "start" })).status).toBe(409);
    expect((await tool(mom, spaceId, "summarize", { lastHours: 3 })).body.result.sleep.sleepingNow).not.toBeNull();
    const woke = await tool(mom, spaceId, "log_sleep", { action: "end", at: localMinutesAgo(5) });
    expect(woke.status).toBe(200);
    expect(woke.body.result.event.endedAt).toBe(localMinutesAgo(5).replace("T", " "));
    const s = (await tool(mom, spaceId, "summarize", { lastHours: 3 })).body.result;
    expect(s.sleep).toEqual({ total: "1 h 30 min", minutes: 90, sleepingNow: null });
  });

  it("shows amounts in the space's unit and writes summaries in its locale", async () => {
    const dad = await signUp("Dad");
    const created = await apiCall<{ id: string }>(dad, "POST", "/spaces", {
      type: "feeding", name: "Baby log", displayName: "Dad", timezone: "America/New_York", settings: { volumeUnit: "oz", locale: "en" },
    });
    const spaceId = created.body.id;
    const logged = await tool(dad, spaceId, "log_feed", { method: "bottle_formula", amount: 4 });
    expect(logged.body.result.event.amount).toBe("4 oz");
    const activity = await apiCall<{ items: { summary: string }[] }>(dad, "GET", `/spaces/${spaceId}/activity`);
    expect(activity.body.items[0]!.summary).toMatch(/^Dad logged a feed: formula bottle 4 oz at \d\d:\d\d$/);
  });

  it("soft-deletes and lists deleted entries only on request", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const id = (await tool(mom, spaceId, "log_diaper", { diaper: "dirty" })).body.result.event.id;
    expect((await tool(mom, spaceId, "delete_event", { eventId: id })).status).toBe(200);
    expect((await tool(mom, spaceId, "delete_event", { eventId: id })).status).toBe(409);
    expect((await tool(mom, spaceId, "list_events")).body.result.events).toHaveLength(0);
    expect((await tool(mom, spaceId, "list_events", { includeDeleted: true })).body.result.events[0].deleted).toBe(true);
  });

  it("validates tool input strictly", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    expect((await tool(mom, spaceId, "log_feed", { method: "juice" })).status).toBe(400);
    expect((await tool(mom, spaceId, "log_feed", { method: "solid", extra: 1 })).status).toBe(400);
    expect((await tool(mom, spaceId, "log_feed", { method: "bottle_formula", amount: -5 })).status).toBe(400);
  });
});
