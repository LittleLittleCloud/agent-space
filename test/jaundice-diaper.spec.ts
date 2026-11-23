import { describe, expect, it } from "vitest";

import { formatSpaceTime } from "../src/lib/time";
import { formatBilirubin } from "../src/spaces/feeding";
import { apiCall, createFeedingSpace, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

const hoursAgo = (h: number) => formatSpaceTime(new Date(Date.now() - h * 3_600_000), "Asia/Shanghai").replace(" ", "T");

describe("diaper amounts", () => {
  it("records how much of each part and writes it into the summary line", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const logged = await tool(mom, spaceId, "log_diaper", { diaper: "both", wetAmount: "normal", dirtyAmount: "small" });
    expect(logged.status, JSON.stringify(logged.body)).toBe(200);
    expect(logged.body.result.event).toMatchObject({ diaper: "both", wetAmount: "normal", dirtyAmount: "small" });

    const plain = await tool(mom, spaceId, "log_diaper", { diaper: "wet" });
    expect(plain.body.result.event).toMatchObject({ wetAmount: null, dirtyAmount: null });

    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${spaceId}/activity`);
    const summaries = activity.body.items.map((i) => i.summary);
    expect(summaries.some((s) => /^妈妈 记录换尿布：尿（正常） \+ 便（少量）（\d\d:\d\d）$/.test(s)), summaries.join("\n")).toBe(true);
    expect(summaries.some((s) => /^妈妈 记录换尿布：尿（\d\d:\d\d）$/.test(s))).toBe(true);
  });

  it("refuses an amount for a part the diaper doesn't have, and fixes amounts with update_event", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    expect((await tool(mom, spaceId, "log_diaper", { diaper: "wet", dirtyAmount: "large" })).status).toBe(400);
    expect((await tool(mom, spaceId, "log_diaper", { diaper: "both", wetAmount: "lots" })).status).toBe(400);

    const id = (await tool(mom, spaceId, "log_diaper", { diaper: "both", wetAmount: "large", dirtyAmount: "normal" })).body.result.event.id;
    const fixed = await tool(mom, spaceId, "update_event", { eventId: id, dirtyAmount: null, wetAmount: "small" });
    expect(fixed.body.result.event).toMatchObject({ wetAmount: "small", dirtyAmount: null });

    // Changing the diaper to wet-only drops the poop amount instead of leaving it dangling.
    await tool(mom, spaceId, "update_event", { eventId: id, dirtyAmount: "normal" });
    const wetOnly = await tool(mom, spaceId, "update_event", { eventId: id, diaper: "wet" });
    expect(wetOnly.body.result.event).toMatchObject({ diaper: "wet", wetAmount: "small", dirtyAmount: null });
    expect((await tool(mom, spaceId, "update_event", { eventId: id, dirtyAmount: "small" })).status).toBe(400);

    const feedId = (await tool(mom, spaceId, "log_feed", { method: "solid" })).body.result.event.id;
    expect((await tool(mom, spaceId, "update_event", { eventId: feedId, wetAmount: "small" })).status).toBe(400);
  });
});

describe("jaundice tracking", () => {
  it("converts between mg/dL and μmol/L", () => {
    expect(formatBilirubin(12.5, "mg/dL")).toBe("12.5 mg/dL");
    expect(formatBilirubin(12.5, "umol/L")).toBe("214 μmol/L");
  });

  it("logs readings in either unit, shows the trend and age in hours", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await tool(mom, spaceId, "set_birth_info", { birthDate: hoursAgo(80).slice(0, 10), birthTime: hoursAgo(80).slice(11, 16) });

    expect((await tool(mom, spaceId, "summarize")).body.result.jaundice).toBeNull();

    const first = await tool(mom, spaceId, "log_jaundice", { value: 205, unit: "umol/L", occurredAt: hoursAgo(26) });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.result.event).toMatchObject({ kind: "jaundice", bilirubin: "12 mg/dL", bilirubinMethod: "transcutaneous" });

    await tool(mom, spaceId, "log_jaundice", { value: 13.4, method: "serum", occurredAt: hoursAgo(2) });
    const j = (await tool(mom, spaceId, "summarize")).body.result.jaundice;
    expect(j.latest).toMatchObject({ value: "13.4 mg/dL", method: "serum", ageHours: 78 });
    expect(j.previous).toMatchObject({ value: "12 mg/dL", ageHours: 54 });
    expect(j.change).toMatchObject({ change: "+1.4 mg/dL", trend: "rising" });

    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${spaceId}/activity`);
    expect(activity.body.items.map((i) => i.summary).some((s) => /^妈妈 记录黄疸值：13.4 mg\/dL 血清（\d\d:\d\d）$/.test(s))).toBe(true);

    const listed = await tool(mom, spaceId, "list_events", { kind: "jaundice" });
    expect(listed.body.result.events).toHaveLength(2);
  });

  it("rejects implausible values and corrects readings with update_event", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const wrong = await tool(mom, spaceId, "log_jaundice", { value: 210 });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error?.message).toMatch(/210 mg\/dL .*check the unit/);

    const id = (await tool(mom, spaceId, "log_jaundice", { value: 11 })).body.result.event.id;
    const fixed = await tool(mom, spaceId, "update_event", { eventId: id, bilirubin: 188, bilirubinUnit: "umol/L", bilirubinMethod: "serum" });
    expect(fixed.body.result.event).toMatchObject({ bilirubin: "11 mg/dL", bilirubinMethod: "serum" });
    expect((await tool(mom, spaceId, "update_event", { eventId: id, amount: 10 })).status).toBe(400);
  });

  it("imports jaundice readings and diaper amounts in bulk", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const res = await tool(mom, spaceId, "import_events", {
      events: [
        { kind: "jaundice", value: 9.8, occurredAt: hoursAgo(50) },
        { kind: "jaundice", value: 9.8, occurredAt: hoursAgo(50) },
        { kind: "diaper", diaper: "dirty", dirtyAmount: "large", occurredAt: hoursAgo(49) },
      ],
    });
    expect(res.body.result).toMatchObject({ imported: 2, duplicates: 1 });
    const events = (await tool(mom, spaceId, "list_events")).body.result.events;
    expect(events[0]).toMatchObject({ kind: "diaper", dirtyAmount: "large" });
    expect(events[1]).toMatchObject({ kind: "jaundice", bilirubin: "9.8 mg/dL" });
  });
});
