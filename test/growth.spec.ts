import { describe, expect, it } from "vitest";

import { formatSpaceTime } from "../src/lib/time";
import { formatWeight, toGrams } from "../src/spaces/feeding";
import { addMember, apiCall, createFeedingSpace, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

const localMinutesAgo = (minutes: number) =>
  formatSpaceTime(new Date(Date.now() - minutes * 60_000), "Asia/Shanghai").replace(" ", "T");

const daysAgoDate = (days: number) => formatSpaceTime(new Date(Date.now() - days * 86_400_000), "Asia/Shanghai").slice(0, 10);

describe("weight formatting", () => {
  it("formats every unit, including lb + oz with carry-over", () => {
    expect(formatWeight(3450, "g")).toBe("3450 g");
    expect(formatWeight(3450, "kg")).toBe("3.45 kg");
    expect(formatWeight(3450, "oz")).toBe("121.7 oz");
    expect(formatWeight(toGrams(7.5, "lb"), "lb")).toBe("7 lb 8 oz");
    expect(formatWeight(toGrams(8, "lb") - 0.5, "lb")).toBe("8 lb 0 oz");
    expect(formatWeight(-150, "g")).toBe("-150 g");
  });
});

describe("growth tracking", () => {
  it("logs weight, length and head circumference and shows them in the space's units", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const logged = await tool(mom, spaceId, "log_weight", { weight: 3.6, unit: "kg", length: 52, headCircumference: 35.5, occurredAt: localMinutesAgo(30) });
    expect(logged.status, JSON.stringify(logged.body)).toBe(200);
    expect(logged.body.result.event).toMatchObject({ kind: "weight", weight: "3600 g", length: "52 cm", headCircumference: "35.5 cm", amount: null });

    const pounds = await tool(mom, spaceId, "log_weight", { weight: 8, unit: "lb", length: 21, lengthUnit: "in" });
    expect(pounds.body.result.event).toMatchObject({ weight: "3629 g", length: "53.3 cm" });

    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${spaceId}/activity`);
    const summaries = activity.body.items.map((i) => i.summary);
    expect(summaries.some((s) => /^妈妈 记录体重：3629 g, 身长 53.3 cm（\d\d:\d\d）$/.test(s)), summaries.join("\n")).toBe(true);
    expect(summaries.some((s) => /^妈妈 记录体重：3600 g, 身长 52 cm, 头围 35.5 cm（\d\d:\d\d）$/.test(s))).toBe(true);

    await tool(mom, spaceId, "log_diaper", { diaper: "wet" });
    const weights = await tool(mom, spaceId, "list_events", { kind: "weight" });
    expect(weights.body.result.events.map((e: { weight: string }) => e.weight)).toEqual(["3629 g", "3600 g"]);
  });

  it("rejects implausible values that point to a unit mix-up", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const wrongUnit = await tool(mom, spaceId, "log_weight", { weight: 3.4 });
    expect(wrongUnit.status).toBe(400);
    expect(wrongUnit.body.error?.message).toMatch(/3.4 g .*check the unit/);
    expect((await tool(mom, spaceId, "log_weight", { weight: 3400, headCircumference: 350 })).status).toBe(400);
    expect((await tool(mom, spaceId, "log_weight", { weight: 3400, unit: "stone" })).status).toBe(400);
  });

  it("reports change since birth weight once birth details are set (admins only)", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const grandma = await addMember(mom, spaceId, "member", "外婆");

    const denied = await tool(grandma, spaceId, "set_birth_info", { birthWeight: 3400 });
    expect(denied.status).toBe(403);

    const set = await tool(mom, spaceId, "set_birth_info", { birthDate: daysAgoDate(10), birthTime: "06:30", birthWeight: 3.4, unit: "kg" });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.result.birth).toEqual({ birthDate: daysAgoDate(10), birthTime: "06:30", birthWeight: "3400 g", dueDate: null });
    expect((await tool(mom, spaceId, "set_birth_info", { birthDate: daysAgoDate(-3) })).status).toBe(400);

    let growth = (await tool(mom, spaceId, "summarize")).body.result.growth;
    expect(growth).toMatchObject({ latest: null, birthWeight: "3400 g", sinceBirth: null });
    expect(growth.ageDays).toBeGreaterThanOrEqual(9);

    await tool(grandma, spaceId, "log_weight", { weight: 3230, occurredAt: localMinutesAgo(60 * 24 * 7) });
    growth = (await tool(mom, spaceId, "summarize")).body.result.growth;
    expect(growth.latest.weight).toBe("3230 g");
    expect(growth.sinceBirth).toEqual({ change: "-170 g", percent: -5, backToBirthWeight: false });

    await tool(grandma, spaceId, "log_weight", { weight: 3450 });
    growth = (await tool(mom, spaceId, "summarize")).body.result.growth;
    expect(growth.sinceBirth).toEqual({ change: "+50 g", percent: 1.5, backToBirthWeight: true });

    // The settings change is visible to every agent through get_space.
    const space = await apiCall<{ space: { settings: Record<string, unknown> } }>(mom, "GET", `/spaces/${spaceId}`);
    expect(space.body.space.settings).toMatchObject({ birthWeightG: 3400, birthTime: "06:30", babyName: "小满" });
  });

  it("corrects growth entries with update_event and undoes them with undo_last", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const id = (await tool(mom, spaceId, "log_weight", { weight: 3500, length: 50 })).body.result.event.id;

    const fixed = await tool(mom, spaceId, "update_event", { eventId: id, weight: 3.55, weightUnit: "kg", length: null, headCircumference: 34 });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    expect(fixed.body.result.event).toMatchObject({ weight: "3550 g", length: null, headCircumference: "34 cm" });

    const feedId = (await tool(mom, spaceId, "log_feed", { method: "bottle_formula", amount: 90 })).body.result.event.id;
    expect((await tool(mom, spaceId, "update_event", { eventId: feedId, weight: 3500 })).status).toBe(400);
    expect((await tool(mom, spaceId, "update_event", { eventId: id, amount: 50 })).status).toBe(400);

    expect((await tool(mom, spaceId, "undo_last")).status).toBe(200); // the feed
    const undone = await tool(mom, spaceId, "undo_last"); // the correction
    expect(undone.body.result.event).toMatchObject({ weight: "3500 g", length: "50 cm", headCircumference: null });
  });
});
