import { describe, expect, it } from "vitest";

import { usageForUser } from "../src/platform/usage";
import { addMember, appEnv, createFeedingSpace, request, signUp } from "./helpers";

const NOW = Date.parse("2026-12-13T10:00:00Z");
const addRuns = (spaceId: string, day: string, runs: number, failures = 0, fetches = 0) =>
  appEnv.DB.prepare("INSERT INTO code_usage (space_id, day, runs, failures, duration_ms, fetches) VALUES (?, ?, ?, ?, 0, ?)").bind(spaceId, day, runs, failures, fetches).run();

describe("usage", () => {
  it("adds up the last 30 days of the user's own spaces", async () => {
    const mom = await signUp("Mom");
    const a = await createFeedingSpace(mom, "A");
    const b = await createFeedingSpace(mom, "B");
    const foreign = await createFeedingSpace(await signUp("Stranger"), "Foreign");
    await addRuns(a, "2026-12-13", 5, 1, 60);
    await addRuns(b, "2026-12-13", 2);
    await addRuns(a, "2026-11-14", 3);
    await addRuns(a, "2026-11-13", 100);
    await addRuns(foreign, "2026-12-13", 1000);
    const blob = (spaceId: string, bytes: number) =>
      appEnv.DB.prepare("INSERT INTO blob (id, space_id, kind, mime, bytes, sha256, uploaded_by, uploaded_via, created_at) VALUES (?, ?, 'image', 'image/webp', ?, 'x', ?, 'Web', 0)").bind(crypto.randomUUID(), spaceId, bytes, mom.id).run();
    await blob(a, 1000);
    await blob(a, 500);

    const usage = await usageForUser(appEnv, mom.id, NOW);
    expect(usage.days).toHaveLength(30);
    expect(usage.days[0]).toEqual({ day: "2026-11-14", runs: 3 });
    expect(usage.days.at(-1)).toEqual({ day: "2026-12-13", runs: 7 });
    expect(usage.spaces.map((s) => s.spaceId).sort()).toEqual([a, b].sort());
    expect(usage.spaces.find((s) => s.spaceId === a)).toMatchObject({ runs: 8, failures: 1, fetches: 60, storageBytes: 1500 });
    expect(usage.spaces.find((s) => s.spaceId === b)).toMatchObject({ runs: 2, failures: 0, storageBytes: 0 });

    // Members see the spaces they share, not the owner's others.
    const dad = await addMember(mom, a, "member", "Dad");
    expect((await usageForUser(appEnv, dad.id, NOW)).spaces.map((s) => s.spaceId)).toEqual([a]);
  });

  it("has a page in the navigation, also for someone without spaces", async () => {
    const user = await signUp("New");
    const open = () => request("/usage", { headers: { cookie: user.cookie, "accept-language": "en" } });
    const empty = await open();
    expect(empty.status).toBe(200);
    const html = await empty.text();
    expect(html).toContain("No app ran code in this time.");
    expect(html).toMatch(/class="tabbar".*href="\/usage" aria-current="page"/s);

    const spaceId = await createFeedingSpace(user, "Baby log");
    await addRuns(spaceId, new Date().toISOString().slice(0, 10), 1234);
    const filled = await (await open()).text();
    expect(filled).toContain("1,234");
    expect(filled).toContain(`href="/spaces/${spaceId}"`);
    expect((await request("/usage", { redirect: "manual" })).headers.get("location")).toBe("/login?next=/usage");
  });
});
