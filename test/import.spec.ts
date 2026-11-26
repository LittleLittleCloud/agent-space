import { describe, expect, it } from "vitest";

import { formatSpaceTime } from "../src/lib/time";
import { apiCall, appEnv, createFeedingSpace, signUp, type TestUser } from "./helpers";

async function tool(user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}, clientRequestId?: string) {
  return apiCall<{ result: any; seq?: number; replayed?: boolean; error?: { code: string; message: string; invalidRows?: { index: number; error: string }[] } }>(
    user,
    "POST",
    `/spaces/${spaceId}/tools/${name}`,
    { input, ...(clientRequestId ? { clientRequestId } : {}) },
  );
}

const hoursAgo = (h: number) => formatSpaceTime(new Date(Date.now() - h * 3_600_000), "Asia/Shanghai").replace(" ", "T");

const history = () => [
  { kind: "feed", method: "bottle_formula", amount: 90, occurredAt: hoursAgo(30) },
  { kind: "feed", method: "breast_left", durationMin: 15, occurredAt: hoursAgo(28) },
  { kind: "diaper", diaper: "both", occurredAt: hoursAgo(27) },
  { kind: "sleep", occurredAt: hoursAgo(26), endedAt: hoursAgo(24) },
  { kind: "weight", weight: 3.3, unit: "kg", length: 50, occurredAt: hoursAgo(25) },
];

async function seqOf(spaceId: string) {
  return (await appEnv.DB.prepare("SELECT seq FROM space WHERE id = ?").bind(spaceId).first<{ seq: number }>())!.seq;
}

describe("import_events", () => {
  it("imports every kind in one write and one activity row, without notifying", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const before = await seqOf(spaceId);

    const res = await tool(mom, spaceId, "import_events", { events: history() });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result).toMatchObject({ dryRun: false, imported: 5, duplicates: 0, invalid: 0 });
    expect(res.body.result.rows.every((r: { status: string; eventId?: string }) => r.status === "imported" && r.eventId)).toBe(true);
    expect(await seqOf(spaceId)).toBe(before + 1);

    const list = (await tool(mom, spaceId, "list_events", { limit: 10 })).body.result.events;
    // Newest first by occurredAt: weight (25 h ago), sleep (26 h), diaper, feeds.
    expect(list.map((e: { kind: string }) => e.kind)).toEqual(["weight", "sleep", "diaper", "feed", "feed"]);
    expect(list.find((e: { kind: string }) => e.kind === "weight")).toMatchObject({ weight: "3300 g", length: "50 cm" });
    expect(list.find((e: { kind: string }) => e.kind === "sleep").endedAt).toBe(hoursAgo(24).replace("T", " "));

    const activity = await appEnv.DB.prepare("SELECT entity_type, action, summary, notify FROM activity WHERE space_id = ? AND tool = 'import_events'")
      .bind(spaceId)
      .all();
    expect(activity.results).toEqual([{ entity_type: "feeding_import", action: "import", summary: "妈妈 导入了 5 条历史记录", notify: 0 }]);
  });

  it("skips rows already present, so re-running an import never double-logs", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await tool(mom, spaceId, "log_feed", { method: "bottle_formula", amount: 90, occurredAt: hoursAgo(30) });
    const rows = history();

    const first = await tool(mom, spaceId, "import_events", { events: [...rows, rows[2]] });
    expect(first.body.result).toMatchObject({ imported: 4, duplicates: 2 });
    expect(first.body.result.rows[0].status).toBe("duplicate");
    expect(first.body.result.rows[5].status).toBe("duplicate");

    const seq = await seqOf(spaceId);
    const again = await tool(mom, spaceId, "import_events", { events: rows });
    expect(again.status).toBe(200);
    expect(again.body.result).toMatchObject({ imported: 0, duplicates: 5 });
    expect(again.body.seq).toBeUndefined();
    expect(await seqOf(spaceId)).toBe(seq);
    expect((await tool(mom, spaceId, "list_events", { limit: 20 })).body.result.events).toHaveLength(5);
  });

  it("replays a retried call with the same clientRequestId", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const id = crypto.randomUUID();
    const first = await tool(mom, spaceId, "import_events", { events: history() }, id);
    const retry = await tool(mom, spaceId, "import_events", { events: history() }, id);
    expect(retry.body.replayed).toBe(true);
    expect(retry.body.result.batchId).toBe(first.body.result.batchId);
  });

  it("is atomic by default and reports invalid rows; atomic=false imports the rest", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const rows = [
      ...history(),
      { kind: "diaper", diaper: "wet", occurredAt: hoursAgo(-5) },
      { kind: "weight", weight: 3.4, occurredAt: hoursAgo(20) },
      { kind: "sleep", occurredAt: hoursAgo(10), endedAt: hoursAgo(11) },
    ];

    const atomic = await tool(mom, spaceId, "import_events", { events: rows });
    expect(atomic.status).toBe(400);
    expect(atomic.body.error?.invalidRows?.map((r) => r.index)).toEqual([5, 6, 7]);
    expect(atomic.body.error?.invalidRows?.[1]?.error).toMatch(/check the unit/);
    expect((await tool(mom, spaceId, "list_events")).body.result.events).toHaveLength(0);

    const partial = await tool(mom, spaceId, "import_events", { events: rows, atomic: false });
    expect(partial.body.result).toMatchObject({ imported: 5, invalid: 3 });
    expect(partial.body.result.rows[7]).toMatchObject({ status: "invalid", error: "endedAt must be after occurredAt." });

    // Structurally broken rows are refused before anything is planned.
    expect((await tool(mom, spaceId, "import_events", { events: [{ kind: "pumping", occurredAt: hoursAgo(1) }] })).status).toBe(400);
    expect((await tool(mom, spaceId, "import_events", { events: [{ kind: "diaper", diaper: "wet" }] })).status).toBe(400);
  });

  it("dryRun validates and previews without writing", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const seq = await seqOf(spaceId);
    const dry = await tool(mom, spaceId, "import_events", { events: history(), dryRun: true });
    expect(dry.status).toBe(200);
    expect(dry.body.result).toMatchObject({ dryRun: true, imported: 0, wouldImport: 5 });
    expect(dry.body.result.rows[0].event).toMatchObject({ kind: "feed", amount: "90 ml" });
    expect(await seqOf(spaceId)).toBe(seq);
    expect((await tool(mom, spaceId, "list_events")).body.result.events).toHaveLength(0);
  });

  it("undo_last reverts a whole import", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    await tool(mom, spaceId, "log_diaper", { diaper: "wet" });
    await tool(mom, spaceId, "import_events", { events: history() });

    const undone = await tool(mom, spaceId, "undo_last");
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    expect(undone.body.result).toEqual({ undid: "妈妈 导入了 5 条历史记录", removed: 5 });
    const left = (await tool(mom, spaceId, "list_events")).body.result.events;
    expect(left.map((e: { kind: string }) => e.kind)).toEqual(["diaper"]);

    // The next undo walks back to the diaper, not the import again.
    expect((await tool(mom, spaceId, "undo_last")).body.result.undid).toMatch(/记录换尿布/);
  });
});
