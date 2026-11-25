import { describe, expect, it } from "vitest";

import { formatSpaceTime } from "../src/lib/time";
import { addDays } from "../src/spaces/feeding/guide/age";
import { AGENDA_BANDS, isoWeek, periodOf, templatesFor } from "../src/spaces/feeding/guide/agenda";
import { SOURCE_IDS } from "../src/spaces/feeding/guide/sources";
import { addMember, apiCall, createFeedingSpace, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

const today = () => formatSpaceTime(new Date(), "Asia/Shanghai").slice(0, 10);
type Item = { key: string; done: boolean; doneByData: boolean; checked: { by: string; note: string | null; happenedOn: string | null } | null; sources: string[] };
const find = (items: Item[], key: string) => items.find((i) => i.key === key)!;

describe("agenda templates", () => {
  it("computes ISO weeks and periods", () => {
    expect(isoWeek("2026-11-24")).toBe("2026-W48");
    expect(isoWeek("2027-01-01")).toBe("2026-W53");
    expect(isoWeek("2026-01-01")).toBe("2026-W01");
    expect(periodOf("daily", "2026-11-24")).toBe("2026-11-24");
    expect(periodOf("weekly", "2026-11-24")).toBe("2026-W48");
    expect(periodOf("once", "2026-11-24")).toBe("once");
  });

  it("has unique once keys, known sources, both languages, and contiguous bands", () => {
    const onceKeys = AGENDA_BANDS.flatMap((b) => b.items.filter((t) => t.cadence === "once").map((t) => t.key));
    expect(new Set(onceKeys).size).toBe(onceKeys.length);
    AGENDA_BANDS.forEach((band, i) => {
      if (i > 0) expect(band.from).toBe(AGENDA_BANDS[i - 1]!.to);
      const keys = band.items.map((t) => t.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const t of band.items) {
        expect(t.sources.length).toBeGreaterThan(0);
        for (const s of t.sources) expect(SOURCE_IDS).toContain(s);
        expect(t.text["zh-CN"] && t.text.en).toBeTruthy();
      }
    });
    // The 18-month check-up only appears from 18 months.
    expect(templatesFor(15).some((t) => t.key === "checkup_18m")).toBe(false);
    expect(templatesFor(18).some((t) => t.key === "checkup_18m")).toBe(true);
  });
});

describe("get_agenda, check_agenda_item and uncheck_agenda_item", () => {
  it("lists today's to-dos, records check-offs with who did it, and enforces roles", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    // Without a birth date only the family's own to-dos show (none yet).
    expect((await tool(mom, spaceId, "get_agenda")).body.result).toMatchObject({ age: null, items: [] });
    await tool(mom, spaceId, "set_birth_info", { birthDate: addDays(today(), -40) });

    const agenda = await tool(mom, spaceId, "get_agenda", { lang: "zh-CN" });
    expect(agenda.status, JSON.stringify(agenda.body)).toBe(200);
    expect(agenda.body.result.age.months).toBe(1);
    const keys = agenda.body.result.items.map((i: Item) => i.key);
    expect(keys).toEqual(expect.arrayContaining(["skin_to_skin", "tummy_time", "tracking_cards", "weigh_in", "first_smile"]));
    expect(find(agenda.body.result.items, "tummy_time")).toMatchObject({ done: false, cadence: "daily", period: today(), sources: ["aap"] });

    const checked = await tool(mom, spaceId, "check_agenda_item", { key: "tummy_time", note: "5 分钟" });
    expect(checked.status, JSON.stringify(checked.body)).toBe(200);
    expect(checked.body.result.checked).toMatchObject({ key: "tummy_time", period: today(), note: "5 分钟" });

    const grandpa = await addMember(mom, spaceId, "viewer", "爷爷");
    const after = await tool(grandpa, spaceId, "get_agenda");
    expect(find(after.body.result.items, "tummy_time")).toMatchObject({ done: true, checked: { by: "妈妈", note: "5 分钟" } });
    expect((await tool(grandpa, spaceId, "check_agenda_item", { key: "skin_to_skin" })).status).toBe(403);

    const activity = await apiCall<{ items: { summary: string }[] }>(mom, "GET", `/spaces/${spaceId}/activity`);
    expect(activity.body.items.map((i) => i.summary)).toContain("妈妈 完成了：趴趴：满 7 周时每天累计 15–30 分钟");

    expect((await tool(mom, spaceId, "check_agenda_item", { key: "crawling" })).status).toBe(400);

    // Members cannot uncheck someone else's check-off; the person who checked it can.
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    expect((await tool(dad, spaceId, "uncheck_agenda_item", { key: "tummy_time" })).status).toBe(403);
    expect((await tool(mom, spaceId, "uncheck_agenda_item", { key: "tummy_time" })).status).toBe(200);
    expect(find((await tool(mom, spaceId, "get_agenda")).body.result.items, "tummy_time").done).toBe(false);
    expect((await tool(mom, spaceId, "uncheck_agenda_item", { key: "tummy_time" })).status).toBe(409);

    // Checking again after unchecking works (upsert).
    expect((await tool(dad, spaceId, "check_agenda_item", { key: "tummy_time" })).status).toBe(200);
    expect(find((await tool(mom, spaceId, "get_agenda")).body.result.items, "tummy_time").checked!.by).toBe("爸爸");
  });

  it("marks items done from the log, keeps first times, and follows the source setting", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await tool(mom, spaceId, "set_birth_info", { birthDate: addDays(today(), -40) });

    await tool(mom, spaceId, "log_weight", { weight: 4.2, unit: "kg" });
    const items = (await tool(mom, spaceId, "get_agenda")).body.result.items;
    expect(find(items, "weigh_in")).toMatchObject({ done: true, doneByData: true, checked: null });

    await tool(mom, spaceId, "check_agenda_item", { key: "first_smile", happenedOn: addDays(today(), -2) });
    const yesterday = (await tool(mom, spaceId, "get_agenda", { date: addDays(today(), -1) })).body.result.items;
    expect(find(yesterday, "first_smile")).toMatchObject({ done: true, period: "once", checked: { happenedOn: addDays(today(), -2) } });
    expect(find(yesterday, "tracking_cards").done).toBe(false);

    await tool(mom, spaceId, "set_guide_settings", { guideSources: ["nhc"] });
    const nhcOnly = (await tool(mom, spaceId, "get_agenda")).body.result.items;
    expect(nhcOnly.map((i: Item) => i.key)).toEqual(["skin_to_skin", "vitamin_d"]);
    expect(find(nhcOnly, "skin_to_skin").sources).toEqual(["nhc"]);
  });
});
