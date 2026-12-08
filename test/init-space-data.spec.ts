import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import * as z from "zod/v4";

import { defineSpaceType, type SpaceType } from "../src/platform/space-type";
import { spaceTypes } from "../src/spaces/registry";
import { apiCall, request, signUp } from "./helpers";

const types = spaceTypes as Map<string, SpaceType>;

/** A throwaway type whose starter rows go into an existing table, so the test needs no migration. */
function seedingType(id: string, seed: (spaceId: string, createdBy: string) => D1PreparedStatement[]) {
  return defineSpaceType({
    id,
    displayName: { en: id, "zh-CN": id },
    description: { en: id, "zh-CN": id },
    agentGuide: "",
    settingsSchema: z.object({}),
    tools: [],
    deleteSpaceData: () => [],
    initSpaceData: (_env, space, createdBy) => seed(space.id, createdBy),
  });
}

const base = { name: "Seeded", displayName: "Owner", timezone: "Asia/Shanghai" };

describe("SpaceType.initSpaceData", () => {
  afterEach(() => {
    types.delete("seeded");
    types.delete("broken");
  });

  it("seeds a new space's rows in the batch that creates it", async () => {
    types.set(
      "seeded",
      seedingType("seeded", (spaceId, createdBy) => [
        env.DB.prepare(
          "INSERT INTO feeding_custom_item (id, space_id, text, date, repeat, created_by, created_via, created_at) VALUES (?, ?, 'starter', '2026-12-05', 'none', ?, 'Web', 0)",
        ).bind(crypto.randomUUID(), spaceId, createdBy),
      ]),
    );
    const owner = await signUp("Owner");
    const created = await apiCall<{ id: string }>(owner, "POST", "/spaces", { ...base, type: "seeded" });
    expect(created.status).toBe(201);
    const rows = await env.DB.prepare("SELECT text, created_by FROM feeding_custom_item WHERE space_id = ?").bind(created.body.id).all();
    expect(rows.results).toEqual([{ text: "starter", created_by: owner.id }]);
    const space = await env.DB.prepare("SELECT seq FROM space WHERE id = ?").bind(created.body.id).first<{ seq: number }>();
    expect(space?.seq).toBe(0);
  });

  it("creates nothing when the seed fails", async () => {
    types.set("broken", seedingType("broken", () => [env.DB.prepare("INSERT INTO no_such_table VALUES (1)")]));
    const owner = await signUp("Owner");
    const created = await request("/api/spaces", {
      method: "POST",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({ ...base, type: "broken" }),
    });
    expect(created.status).toBe(500);
    const listed = await apiCall<{ spaces: unknown[] }>(owner, "GET", "/spaces");
    expect(listed.body.spaces).toEqual([]);
  });
});
