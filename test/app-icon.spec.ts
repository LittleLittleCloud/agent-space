import { describe, expect, it } from "vitest";

import { sweepBlobs } from "../src/platform/blobs";
import { JPEG_WITH_GPS_BASE64 } from "./fixtures/images";
import { addMember, apiCall, appEnv, appWith, BASE, callTool, connectAgent, request, runTool, signUp, type TestUser } from "./helpers";

const CODE = `
export const keep = {
  description: "Keep a file",
  input: { type: "object", properties: { file: { type: "string" } }, required: ["file"] },
  run: ({ file }, ctx) => ctx.files.attach(file),
};`;
const JPEG = Uint8Array.from(atob(JPEG_WITH_GPS_BASE64), (c) => c.charCodeAt(0));
const PDF = new TextEncoder().encode("%PDF-1.4\n% not an icon\n%%EOF\n");

async function upload(user: TestUser, spaceId: string, bytes: Uint8Array<ArrayBuffer> = JPEG) {
  const response = await request(`/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { cookie: user.cookie, origin: BASE }, body: bytes });
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json<{ blobId: string }>()).blobId;
}
const get = (user: TestUser, path: string) => request(path, { headers: { cookie: user.cookie } });
const iconOf = async (user: TestUser, spaceId: string) => {
  const { spaces } = (await apiCall<{ spaces: { id: string; icon: string | null }[] }>(user, "GET", "/spaces")).body;
  expect(spaces.filter((s) => s.id === spaceId)).toHaveLength(1);
  const { icon } = (await apiCall<{ icon: string | null }>(user, "GET", `/spaces/${spaceId}`)).body;
  expect(spaces.find((s) => s.id === spaceId)!.icon).toBe(icon);
  return icon;
};

describe("app icon", () => {
  it("shows the chosen image to every member, replaces it and goes back to the default", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const viewer = await addMember(owner, spaceId, "viewer", "Vic");
    expect(await iconOf(viewer, spaceId)).toBeNull();
    // Nothing to remove yet: no change, no activity.
    expect((await runTool(owner, spaceId, "set_icon", { remove: true })).body.seq).toBeUndefined();

    const first = await upload(owner, spaceId);
    const set = await runTool(owner, spaceId, "set_icon", { fileId: first });
    expect(set.body).toMatchObject({ result: { icon: "custom" }, seq: expect.any(Number) });
    const url = `/api/spaces/${spaceId}/blobs/${first}/thumb`;
    expect(await iconOf(viewer, spaceId)).toBe(url);
    expect((await get(viewer, url)).status).toBe(200);
    expect((await get(await signUp("Stranger"), url)).status).toBe(404);
    for (const page of ["/spaces", `/spaces/${spaceId}`, "/usage"]) expect(await (await get(viewer, page)).text(), page).toContain(`<img src="${url}"`);

    const second = await upload(owner, spaceId);
    expect(second).not.toBe(first);
    expect((await runTool(owner, spaceId, "set_icon", { fileId: second })).status).toBe(200);
    expect(await iconOf(viewer, spaceId)).toContain(second);
    // The icon in use survives the sweep; the one before it does not.
    await sweepBlobs(appEnv, new Date(Date.now() + 31 * 24 * 3600_000), 1000);
    expect((await get(viewer, `/api/spaces/${spaceId}/blobs/${second}/thumb`)).status).toBe(200);
    expect((await get(owner, url)).status).toBe(404);

    expect((await runTool(owner, spaceId, "set_icon", { remove: true })).body.result).toEqual({ icon: "default" });
    expect(await iconOf(viewer, spaceId)).toBeNull();
  });

  it("is set by admins, from one free image", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const admin = await addMember(owner, spaceId, "admin", "Ada");
    const member = await addMember(owner, spaceId, "member", "Sam");
    expect((await runTool(member, spaceId, "set_icon", { fileId: await upload(member, spaceId) })).status).toBe(403);
    expect((await runTool(admin, spaceId, "set_icon", { fileId: await upload(admin, spaceId) })).status).toBe(200);
    const icon = await iconOf(owner, spaceId);

    const pdf = await upload(owner, spaceId, PDF);
    const kept = await upload(owner, spaceId);
    expect((await runTool(owner, spaceId, "call_action", { action: "keep", args: { file: kept } })).status).toBe(200);
    for (const input of [{}, { remove: false }, { fileId: kept, remove: true }, { fileId: pdf }, { fileId: kept }, { fileId: crypto.randomUUID() }]) {
      expect((await runTool(owner, spaceId, "set_icon", input)).status, JSON.stringify(input)).toBe(400);
    }
    expect(await iconOf(owner, spaceId)).toBe(icon);
  });

  it("lets an agent pass the image inline", async () => {
    const { owner, spaceId } = await appWith(CODE);
    const token = await connectAgent(owner, spaceId);
    const set = await callTool(token, `/mcp/spaces/${spaceId}`, "set_icon", { file: { data: JPEG_WITH_GPS_BASE64, mimeType: "image/jpeg" } });
    expect(set).toMatchObject({ isError: false });
    expect(await iconOf(owner, spaceId)).toMatch(/\/thumb$/);
  });
});
