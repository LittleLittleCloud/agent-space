import { describe, expect, it } from "vitest";

import { sweepBlobs } from "../src/platform/blobs";
import { JPEG_WITH_GPS_BASE64 } from "./fixtures/images";
import { addMember, apiCall, appEnv, appWith, BASE, callTool, connectAgent, request, runTool, signUp, type TestUser } from "./helpers";

const JPEG = Uint8Array.from(atob(JPEG_WITH_GPS_BASE64), (c) => c.charCodeAt(0));
const PDF = new TextEncoder().encode("%PDF-1.4\n% a receipt\n%%EOF\n");

const CODE = `
export const add = {
  description: "Keep a receipt",
  input: { type: "object", properties: { file: { type: "string" }, then: { type: "string" } }, required: ["file"] },
  async run({ file, then }, ctx) {
    const info = await ctx.files.attach(file);
    await ctx.state.set("receipt:" + file, info);
    if (then === "throw") throw new Error("changed my mind");
    if (then === "overflow") for (let i = 0; i < 200; i++) await ctx.state.set("big" + i, "x".repeat(60 * 1024));
    return info;
  },
};
export const remove = {
  description: "Delete a receipt",
  input: { type: "object", properties: { file: { type: "string" } }, required: ["file"] },
  async run({ file }, ctx) { await ctx.files.release(file); await ctx.state.delete("receipt:" + file); },
};
export const look = { description: "Look one up", minRole: "viewer", input: { type: "object", properties: { file: { type: "string" } } }, run: ({ file }, ctx) => ctx.files.get(file) };
`;

async function upload(user: TestUser, spaceId: string, bytes: Uint8Array<ArrayBuffer> = JPEG) {
  const response = await request(`/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { cookie: user.cookie, origin: BASE }, body: bytes });
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json<{ blobId: string }>()).blobId;
}
const call = (user: TestUser, spaceId: string, action: string, args: unknown) => runTool(user, spaceId, "call_action", { action, args });
const open = (user: TestUser, spaceId: string, id: string, size = "full") => request(`/api/spaces/${spaceId}/blobs/${id}/${size}`, { headers: { cookie: user.cookie } });
const refOf = (id: string) => appEnv.DB.prepare("SELECT ref_type, released_at FROM blob_ref WHERE blob_id = ?").bind(id).first<{ ref_type: string; released_at: number | null }>();
const state = async (user: TestUser, spaceId: string) => (await runTool(user, spaceId, "get_state", { prefix: "receipt:" })).body.result.values;

describe("app files", () => {
  it("keeps a file an action attached and shows it to every member", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const viewer = await addMember(owner, spaceId, "viewer", "Vic");
    const image = await upload(owner, spaceId);
    const pdf = await upload(owner, spaceId, PDF);
    expect((await open(viewer, spaceId, image)).status).toBe(404);

    const added = await call(owner, spaceId, "add", { file: image });
    expect(added.body.result.result).toMatchObject({ id: image, kind: "image", mime: "image/webp", width: 80, height: 120 });
    expect(added.body.seq).toBeDefined();
    expect((await call(owner, spaceId, "add", { file: pdf })).body.result.result).toMatchObject({ kind: "document", mime: "application/pdf" });
    expect(Object.keys(await state(viewer, spaceId)).sort()).toEqual([`receipt:${image}`, `receipt:${pdf}`].sort());

    const shown = await open(viewer, spaceId, image);
    expect([shown.status, shown.headers.get("content-type"), shown.headers.get("etag")]).toEqual([200, "image/webp", `"${image}.display"`]);
    expect((await open(viewer, spaceId, image, "thumb")).status).toBe(200);
    expect((await open(viewer, spaceId, pdf)).headers.get("content-type")).toBe("application/pdf");
    expect((await open(viewer, spaceId, pdf, "thumb")).status).toBe(404);
    expect((await call(viewer, spaceId, "look", { file: image })).body.result.result).toMatchObject({ id: image });

    // The sweep deletes only what nobody attached.
    const loose = await upload(owner, spaceId, new TextEncoder().encode("%PDF-1.4\n% never used\n%%EOF\n"));
    await sweepBlobs(appEnv, new Date(Date.now() + 25 * 3600_000), 1000);
    expect((await open(owner, spaceId, image)).status).toBe(200);
    expect((await open(owner, spaceId, loose)).status).toBe(404);
  });

  it("changes nothing about the file when the action fails or its state cannot be saved", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const file = await upload(owner, spaceId);
    expect((await call(owner, spaceId, "add", { file, then: "throw" })).status).toBe(400);
    expect(await refOf(file)).toBeNull();
    const full = await call(owner, spaceId, "add", { file, then: "overflow" });
    expect(full.status, JSON.stringify(full.body)).not.toBe(200);
    expect(await refOf(file)).toBeNull();

    // The same when it had been released before: it goes back to released.
    await call(owner, spaceId, "add", { file });
    await call(owner, spaceId, "remove", { file });
    await runInState(spaceId, "UPDATE meta SET value = 50000 WHERE name = 'writes'");
    expect((await call(owner, spaceId, "add", { file })).status).toBe(429);
    expect((await refOf(file))!.released_at).not.toBeNull();
  });

  it("releases a file and takes it back", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const viewer = await addMember(owner, spaceId, "viewer", "Vic");
    const file = await upload(owner, spaceId);
    await call(owner, spaceId, "add", { file });
    await call(owner, spaceId, "remove", { file });
    expect((await refOf(file))!.released_at).not.toBeNull();
    expect((await open(viewer, spaceId, file)).status).toBe(404);
    expect((await call(owner, spaceId, "add", { file })).status).toBe(200);
    expect(await refOf(file)).toEqual({ ref_type: "app.file", released_at: null });
  });

  it("refuses files of other people, other spaces and made-up ids", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const other = await appWith(CODE);
    const member = await addMember(owner, spaceId, "member", "Sam");
    const viewer = await addMember(owner, spaceId, "viewer", "Vic");
    const file = await upload(owner, spaceId);
    const elsewhere = await upload(other.owner, other.spaceId);
    for (const id of [file, elsewhere, crypto.randomUUID(), "../x", ""]) {
      const refused = await call(member, spaceId, "add", { file: id });
      expect(refused.status, id).toBe(400);
      expect(refused.body.error.message, id).toMatch(/^ctx\.files/);
    }
    expect((await call(member, spaceId, "look", { file })).body.result.result).toBeNull();
    expect((await request(`/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { cookie: viewer.cookie, origin: BASE }, body: JPEG })).status).toBe(403);
  });

  it("lets agents upload a file and see it", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const token = await connectAgent(owner, spaceId);
    const path = `/mcp/spaces/${spaceId}`;
    const uploaded = await callTool(token, path, "upload_file", { file: { data: JPEG_WITH_GPS_BASE64, mimeType: "image/jpeg" } });
    expect(uploaded).toMatchObject({ isError: false, value: { kind: "image", mime: "image/webp" } });
    const { fileId } = uploaded.value as { fileId: string };
    expect(await callTool(token, path, "call_action", { action: "add", args: { file: fileId } })).toMatchObject({ isError: false });
    const viewer = await addMember(owner, spaceId, "viewer", "Vic");
    expect((await runTool(viewer, spaceId, "get_file", { fileId })).body.result).toMatchObject({ fileId, url: `${BASE}/api/spaces/${spaceId}/blobs/${fileId}/full` });
    const { status } = await apiCall(viewer, "POST", `/spaces/${spaceId}/tools/upload_file`, { input: { file: { data: JPEG_WITH_GPS_BASE64, mimeType: "image/jpeg" } } });
    expect(status).toBe(403);
  });
});

async function runInState(spaceId: string, sql: string) {
  const { runInDurableObject } = await import("cloudflare:test");
  await runInDurableObject(appEnv.APP_SPACE.get(appEnv.APP_SPACE.idFromName(spaceId)), (_, ctx) => void ctx.storage.sql.exec(sql));
}
