import { describe, expect, it } from "vitest";

import { formatSpaceTime } from "../src/lib/time";
import { addDays, babyAge, monthAnniversary, monthsOld } from "../src/spaces/feeding/guide/age";
import { AGE_BANDS, bandFor } from "../src/spaces/feeding/guide/catalog";
import { SOURCE_IDS } from "../src/spaces/feeding/guide/sources";
import { addMember, apiCall, createFeedingSpace, request, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) {
  return apiCall<{ result: any; error?: { code: string; message: string } }>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });
}

const today = () => formatSpaceTime(new Date(), "Asia/Shanghai").slice(0, 10);

describe("age math", () => {
  it("counts completed months and clamps month-end birthdays", () => {
    expect(monthsOld("2026-01-31", "2026-02-27")).toBe(0);
    expect(monthsOld("2026-01-31", "2026-02-28")).toBe(1);
    expect(monthsOld("2026-01-31", "2026-03-30")).toBe(1);
    expect(monthsOld("2026-01-31", "2026-03-31")).toBe(2);
    expect(monthsOld("2025-11-24", "2026-11-24")).toBe(12);
    expect(monthAnniversary("2026-01-31", 1)).toBe("2026-02-28");
    expect(monthAnniversary("2024-01-31", 1)).toBe("2024-02-29");
    expect(monthAnniversary("2025-11-15", 3)).toBe("2026-02-15");
  });

  it("uses corrected age for babies born 3+ weeks early", () => {
    const now = new Date("2026-11-24T04:00:00Z");
    expect(babyAge({ birthDate: "2026-08-24" }, now, "Asia/Shanghai")).toMatchObject({ months: 3, corrected: false });
    // Born 4 weeks early: counted from the due date.
    expect(babyAge({ birthDate: "2026-08-24", dueDate: "2026-09-21" }, now, "Asia/Shanghai")).toMatchObject({ months: 2, corrected: true, from: "2026-09-21" });
    // Two weeks early is not corrected.
    expect(babyAge({ birthDate: "2026-08-24", dueDate: "2026-09-07" }, now, "Asia/Shanghai")).toMatchObject({ corrected: false });
    // Before the due date: newborn band.
    expect(babyAge({ birthDate: "2026-11-01", dueDate: "2026-12-20" }, now, "Asia/Shanghai")).toMatchObject({ months: 0, corrected: true });
    expect(babyAge({}, now, "Asia/Shanghai")).toBeNull();
  });
});

describe("guide catalog", () => {
  it("covers every month without gaps and every item has a known source and both languages", () => {
    for (let m = 0; m <= 36; m++) expect(bandFor(m).from).toBeLessThanOrEqual(m);
    AGE_BANDS.forEach((band, i) => {
      if (i > 0) expect(band.from).toBe(AGE_BANDS[i - 1]!.to);
      const items = [...band.milestones, ...band.activities, ...band.notes, ...band.warnings];
      const ids = items.map((x) => x.id);
      expect(new Set(ids).size, `${band.id} has duplicate ids`).toBe(ids.length);
      for (const x of items) {
        expect(x.sources.length, x.id).toBeGreaterThan(0);
        for (const s of x.sources) expect(SOURCE_IDS).toContain(s);
        expect(x.text["zh-CN"].trim(), x.id).not.toBe("");
        expect(x.text.en.trim(), x.id).not.toBe("");
      }
    });
    // NHC warning signs exist exactly at 3, 6, 8, 12, 18 and 24 months.
    expect(AGE_BANDS.filter((b) => b.warnings.length).map((b) => b.id)).toEqual(["m3", "m6", "m7", "m12", "m18", "m24"]);
  });
});

describe("get_milestones and set_guide_settings", () => {
  it("returns the current band, filters by source and is readable by viewers", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const grandpa = await addMember(mom, spaceId, "viewer", "爷爷");

    const missing = await tool(mom, spaceId, "get_milestones");
    expect(missing.status).toBe(400);
    expect(missing.body.error?.message).toMatch(/set_birth_info/);

    expect((await tool(mom, spaceId, "set_birth_info", { birthDate: addDays(today(), -70) })).status).toBe(200);
    const guide = await tool(grandpa, spaceId, "get_milestones", { lang: "zh-CN" });
    expect(guide.status, JSON.stringify(guide.body)).toBe(200);
    expect(guide.body.result).toMatchObject({ enabled: true, reviewed: true, age: { months: 2, corrected: false }, band: { id: "m1", title: "1–2 个月" }, next: 3 });
    expect(guide.body.result.activities.map((a: { id: string }) => a.id)).toEqual(expect.arrayContaining(["skin_to_skin", "tummy_time", "tracking_cards"]));
    expect(guide.body.result.sources.cdc.label).toBe("CDC");

    const at6 = await tool(mom, spaceId, "get_milestones", { month: 6 });
    expect(at6.body.result.warnings).toHaveLength(4);
    expect(at6.body.result.warnings[0]).toMatchObject({ text: "Makes few sounds; does not laugh out loud", sources: ["nhc"] });

    // Members cannot change the guide settings; admins can.
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    expect((await tool(dad, spaceId, "set_guide_settings", { guideSources: ["nhc"] })).status).toBe(403);
    expect((await tool(mom, spaceId, "set_guide_settings", { guideSources: [] })).status).toBe(400);
    const set = await tool(mom, spaceId, "set_guide_settings", { guideSources: ["common", "nhc", "nhc"] });
    expect(set.body.result).toEqual({ guideEnabled: true, guideSources: ["nhc", "common"] });

    const filtered = await tool(mom, spaceId, "get_milestones", { month: 6 });
    expect(filtered.body.result.milestones).toEqual([]);
    expect(Object.keys(filtered.body.result.sources)).toEqual(["nhc", "common"]);
    // A two-source item keeps only its enabled sources.
    const newborn = await tool(mom, spaceId, "get_milestones", { month: 0 });
    expect(newborn.body.result.activities.find((a: { id: string }) => a.id === "skin_to_skin").sources).toEqual(["nhc"]);
    expect(newborn.body.result.activities.some((a: { id: string }) => a.id === "tummy_time")).toBe(false);

    await tool(mom, spaceId, "set_guide_settings", { guideEnabled: false });
    expect((await tool(mom, spaceId, "get_milestones")).body.result).toMatchObject({ enabled: false });
  });

  it("stores the due date and reports corrected age", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const birth = addDays(today(), -100);
    const saved = await tool(mom, spaceId, "set_birth_info", { birthDate: birth, dueDate: addDays(birth, 35) });
    expect(saved.body.result.birth.dueDate).toBe(addDays(birth, 35));
    const guide = await tool(mom, spaceId, "get_milestones");
    expect(guide.body.result.age).toMatchObject({ corrected: true, months: 2 });
    await tool(mom, spaceId, "set_birth_info", { dueDate: null });
    expect((await tool(mom, spaceId, "get_milestones")).body.result.age).toMatchObject({ corrected: false, months: 3 });
  });

  it("serves the growth page", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const page = await request(`/spaces/${spaceId}/growth`, { headers: { cookie: mom.cookie } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain(`data-view="growth"`);
    expect(html).toContain(`/growth" aria-current="page"`);
  });
});
