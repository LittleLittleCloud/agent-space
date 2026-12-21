import { describe, expect, it } from "vitest";

import { formatSpaceTime } from "../src/lib/time";
import { addMember, apiCall, createFeedingSpace, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

const localMinutesAgo = (minutes: number) =>
  formatSpaceTime(new Date(Date.now() - minutes * 60_000), "Asia/Shanghai").replace(" ", "T");

describe("head circumference log", () => {
  it("logs in cm by default, converts inches and writes a readable activity line", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const logged = await tool(mom, spaceId, "log_head", { headCircumference: 38.5 });
    expect(logged.status, JSON.stringify(logged.body)).toBe(200);
    expect(logged.body.result.event).toMatchObject({ kind: "head", headCircumference: "38.5 cm", length: null, weight: null });
    const inches = await tool(mom, spaceId, "log_head", { headCircumference: 15, unit: "in" });
    expect(inches.body.result.event.headCircumference).toBe("38.1 cm");

    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${spaceId}/activity`);
    expect(activity.body.items.some((i) => /^妈妈 记录头围：38.5 cm（\d\d:\d\d）$/.test(i.summary))).toBe(true);
    expect((await tool(mom, spaceId, "list_events", { kind: "head" })).body.result.events).toHaveLength(2);
  });

  it("rejects implausible values and viewers", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    expect((await tool(mom, spaceId, "log_head", { headCircumference: 385 })).body.error?.message).toMatch(/check the unit/);
    const viewer = await addMember(mom, spaceId, "viewer", "阿姨");
    expect((await tool(viewer, spaceId, "log_head", { headCircumference: 38 })).status).toBe(403);
  });

  it("summarizes the latest head circumference from every growth entry", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const latest = async () => (await tool(mom, spaceId, "summarize")).body.result.growth.latestHead;
    expect(await latest()).toBeNull();
    await tool(mom, spaceId, "log_weight", { weight: 5000, headCircumference: 36, occurredAt: localMinutesAgo(180) });
    expect((await latest()).headCircumference).toBe("36 cm");
    await tool(mom, spaceId, "log_height", { height: 58, headCircumference: 37, occurredAt: localMinutesAgo(120) });
    expect((await latest()).headCircumference).toBe("37 cm");
    await tool(mom, spaceId, "log_head", { headCircumference: 38, occurredAt: localMinutesAgo(60) });
    await tool(mom, spaceId, "log_weight", { weight: 5100 });
    expect((await latest()).headCircumference).toBe("38 cm");
    const { growth } = (await tool(mom, spaceId, "summarize")).body.result;
    expect(growth.latestHeight.height).toBe("58 cm");
  });

  it("can be corrected, deleted, undone and imported without duplicates", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const id = (await tool(mom, spaceId, "log_head", { headCircumference: 38 })).body.result.event.id;
    expect((await tool(mom, spaceId, "update_event", { eventId: id, headCircumference: 38.4 })).body.result.event.headCircumference).toBe("38.4 cm");
    for (const bad of [{ headCircumference: null }, { length: 60 }, { length: null }, { weight: 5000 }, { amount: 5 }, { endedAt: null }]) {
      expect((await tool(mom, spaceId, "update_event", { eventId: id, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await tool(mom, spaceId, "undo_last")).body.result.event.headCircumference).toBe("38 cm");
    expect((await tool(mom, spaceId, "delete_event", { eventId: id })).status).toBe(200);
    expect((await tool(mom, spaceId, "summarize")).body.result.growth.latestHead).toBeNull();

    const occurredAt = localMinutesAgo(300);
    const events = [38, 38.5].map((headCircumference) => ({ kind: "head", headCircumference, occurredAt }));
    expect((await tool(mom, spaceId, "import_events", { events })).body.result.imported).toBe(2);
    expect((await tool(mom, spaceId, "import_events", { events })).body.result.imported).toBe(0);
  });
});
