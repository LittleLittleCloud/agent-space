import { describe, expect, it } from "vitest";

import { formatSpaceTime } from "../src/lib/time";
import { addMember, apiCall, createFeedingSpace, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

const localMinutesAgo = (minutes: number) =>
  formatSpaceTime(new Date(Date.now() - minutes * 60_000), "Asia/Shanghai").replace(" ", "T");

describe("height log", () => {
  it("logs a height, converts units and writes a readable activity line", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const logged = await tool(mom, spaceId, "log_height", { height: 60.5, headCircumference: 40 });
    expect(logged.status, JSON.stringify(logged.body)).toBe(200);
    expect(logged.body.result.event).toMatchObject({ kind: "height", length: "60.5 cm", headCircumference: "40 cm", weight: null });
    const inches = await tool(mom, spaceId, "log_height", { height: 24, unit: "in" });
    expect(inches.body.result.event.length).toBe("61 cm");

    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${spaceId}/activity`);
    expect(activity.body.items.some((i) => /^妈妈 记录身高：60.5 cm, 头围 40 cm（\d\d:\d\d）$/.test(i.summary))).toBe(true);
    const listed = await tool(mom, spaceId, "list_events", { kind: "height" });
    expect(listed.body.result.events).toHaveLength(2);
  });

  it("rejects implausible values and viewers", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    expect((await tool(mom, spaceId, "log_height", { height: 0.6 })).body.error?.message).toMatch(/check the unit/);
    const viewer = await addMember(mom, spaceId, "viewer", "阿姨");
    expect((await tool(viewer, spaceId, "log_height", { height: 60 })).status).toBe(403);
  });

  it("summarizes the latest height from height entries and weigh-ins, leaving weight alone", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    expect((await tool(mom, spaceId, "summarize")).body.result.growth.latestHeight).toBeNull();
    await tool(mom, spaceId, "log_weight", { weight: 5000, length: 58, occurredAt: localMinutesAgo(120) });
    expect((await tool(mom, spaceId, "summarize")).body.result.growth.latestHeight.height).toBe("58 cm");
    await tool(mom, spaceId, "log_height", { height: 60, occurredAt: localMinutesAgo(60) });
    await tool(mom, spaceId, "log_weight", { weight: 5100 });
    const { growth } = (await tool(mom, spaceId, "summarize")).body.result;
    expect(growth.latestHeight.height).toBe("60 cm");
    expect(growth.latest).toMatchObject({ weight: "5100 g", length: null });
  });

  it("can be corrected, deleted, undone and imported without duplicates", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const id = (await tool(mom, spaceId, "log_height", { height: 60 })).body.result.event.id;
    expect((await tool(mom, spaceId, "update_event", { eventId: id, length: 61 })).body.result.event.length).toBe("61 cm");
    for (const bad of [{ length: null }, { weight: 5000 }, { amount: 5 }, { endedAt: null }]) {
      expect((await tool(mom, spaceId, "update_event", { eventId: id, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await tool(mom, spaceId, "undo_last")).body.result.event.length).toBe("60 cm");
    expect((await tool(mom, spaceId, "delete_event", { eventId: id })).status).toBe(200);
    expect((await tool(mom, spaceId, "summarize")).body.result.growth.latestHeight).toBeNull();

    const occurredAt = localMinutesAgo(300);
    const events = [60, 60.5].map((height) => ({ kind: "height", height, occurredAt }));
    expect((await tool(mom, spaceId, "import_events", { events })).body.result.imported).toBe(2);
    expect((await tool(mom, spaceId, "import_events", { events })).body.result.imported).toBe(0);
  });
});
