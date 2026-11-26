import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as z from "zod/v4";

import { AGENT_BLOB_MAX_BYTES, MAX_RESULT_IMAGES } from "../src/platform/blobs";
import { executeTool } from "../src/platform/executor";
import {
  attachBlobs,
  blobInput,
  blobViews,
  claimBlobs,
  type ReadTool,
  type SpaceType,
  withImages,
  type WriteTool,
} from "../src/platform/space-type";
import { loadMemberSpace } from "../src/platform/spaces";
import { spaceTypes } from "../src/spaces/registry";
import { JPEG_WITH_GPS_BASE64 } from "./fixtures/images";
import { addMember, apiCall, appEnv, BASE, callTool, connectAgent, createFeedingSpace, listTools, request, rpc, signUp, type TestUser } from "./helpers";

const JPEG = Uint8Array.from(atob(JPEG_WITH_GPS_BASE64), (c) => c.charCodeAt(0));
const variantOf = (n: number) => btoa(String.fromCharCode(...JPEG, n));

// No shipped type uses files yet: the tests give feeding two tools that do.
const addPhoto: WriteTool = {
  kind: "write",
  name: "add_test_photo",
  title: "Add a test photo",
  description: "Test tool.",
  minRole: "member",
  input: {
    photo: blobInput({ kinds: ["image"] }),
    extras: z.array(blobInput({ kinds: ["image"] })).max(3).optional(),
    caption: z.string().optional(),
  },
  async plan(ctx, input: { photo: string; extras?: string[]; caption?: string }) {
    const ids = [input.photo, ...(input.extras ?? [])];
    await claimBlobs(ctx, ids, { kinds: ["image"], max: 4 });
    const photoId = crypto.randomUUID();
    return {
      statements: attachBlobs(ctx, ids, { type: "test.photo", id: photoId }),
      result: { photoId, blobIds: ids },
      activity: { entityType: "test.photo", entityId: photoId, action: "create", summary: "added a photo" },
    };
  },
};

const showPhoto: ReadTool = {
  kind: "read",
  name: "show_test_photo",
  title: "Show a test photo",
  description: "Test tool.",
  minRole: "viewer",
  input: { photoId: z.string() },
  async run(ctx, input: { photoId: string }) {
    const views = await blobViews(ctx, { type: "test.photo", id: input.photoId });
    return withImages({ count: views.length, blobs: views }, views.map((v) => ({ blobId: v.blobId })));
  },
};

const showBlob: ReadTool = {
  kind: "read",
  name: "show_test_blob",
  title: "Show a blob",
  description: "Test tool.",
  minRole: "viewer",
  input: { blobId: z.string() },
  async run(_ctx, input: { blobId: string }) {
    return withImages({ ok: true }, [{ blobId: input.blobId, variant: "thumb" }]);
  },
};

const feeding = spaceTypes.get("feeding") as SpaceType;
const testTools = [addPhoto, showPhoto, showBlob];
beforeEach(() => {
  feeding.blobs = { kinds: ["image"] };
  feeding.tools.push(...testTools);
});
afterEach(() => {
  delete feeding.blobs;
  feeding.tools.splice(feeding.tools.length - testTools.length, testTools.length);
});

type Content = { type: string; text?: string; data?: string; mimeType?: string };

async function callRaw(token: string, spaceId: string, name: string, args: Record<string, unknown>) {
  const response = await rpc(token, `/mcp/spaces/${spaceId}`, "tools/call", { name, arguments: args });
  expect(response.status).toBe(200);
  const body = await response.json<{ result: { content: Content[]; isError?: boolean } }>();
  return { ...body.result, value: JSON.parse(body.result.content[0]!.text!) as Record<string, any> };
}

async function blobCount(user: TestUser) {
  return (await appEnv.DB.prepare("SELECT COUNT(*) AS n FROM blob WHERE uploaded_by = ?").bind(user.id).first<{ n: number }>())!.n;
}

async function setup() {
  const mom = await signUp("Mom");
  const spaceId = await createFeedingSpace(mom);
  const grandma = await addMember(mom, spaceId, "viewer", "外婆");
  return { mom, grandma, spaceId, momAgent: await connectAgent(mom, spaceId), grandmaAgent: await connectAgent(grandma, spaceId) };
}

describe("files in agent tool arguments (blobInput)", () => {
  it("advertises the field as base64 data plus a MIME type", async () => {
    const { spaceId, momAgent } = await setup();
    const tools = await listTools(momAgent, `/mcp/spaces/${spaceId}`);
    const schema = (tools.find((t) => t.name === "add_test_photo") as unknown as { inputSchema: { properties: Record<string, any>; required: string[] } }).inputSchema;
    expect(Object.keys(schema.properties.photo.properties).sort()).toEqual(["data", "mimeType"]);
    expect(schema.required).toContain("photo");
    expect(schema.properties.extras.items.properties.data).toBeTruthy();
  });

  it("stores inline files before plan() runs, which sees only blob ids", async () => {
    const { mom, spaceId, momAgent } = await setup();
    const added = await callTool(momAgent, `/mcp/spaces/${spaceId}`, "add_test_photo", {
      photo: { data: JPEG_WITH_GPS_BASE64, mimeType: "image/jpeg" },
      extras: [1, 2, 3].map((n) => ({ data: variantOf(n), mimeType: "image/jpeg" })),
    });
    expect(added.isError).toBe(false);
    expect(added.value.blobIds).toHaveLength(4);
    for (const id of added.value.blobIds) expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(added.value.seq).toBeGreaterThan(0);
    expect(await blobCount(mom)).toBe(4);

    const stored = await appEnv.DB.prepare("SELECT uploaded_via, mime FROM blob WHERE id = ?").bind(added.value.blobIds[0]).first<{ uploaded_via: string; mime: string }>();
    expect(stored).toEqual({ uploaded_via: "Test Agent", mime: "image/webp" });
  });

  it("checks the role before storing anything, and stores nothing again on a replay", async () => {
    const { mom, grandma, spaceId, momAgent, grandmaAgent } = await setup();
    const refused = await callTool(grandmaAgent, `/mcp/spaces/${spaceId}`, "add_test_photo", { photo: { data: JPEG_WITH_GPS_BASE64, mimeType: "image/jpeg" } });
    expect(refused.isError).toBe(true);
    expect(refused.value.error.code).toBe("forbidden");
    expect(await blobCount(grandma)).toBe(0);

    const args = { photo: { data: JPEG_WITH_GPS_BASE64, mimeType: "image/jpeg" }, clientRequestId: "photo-1" };
    const first = await callTool(momAgent, `/mcp/spaces/${spaceId}`, "add_test_photo", args);
    const again = await callTool(momAgent, `/mcp/spaces/${spaceId}`, "add_test_photo", args);
    expect(again.value).toMatchObject({ replayed: true, photoId: first.value.photoId });
    expect(await blobCount(mom)).toBe(1);
  });

  it("rejects bad base64, files that are not images, and files over the inline limit", async () => {
    const { spaceId, momAgent, mom } = await setup();
    const call = (data: string) => callTool(momAgent, `/mcp/spaces/${spaceId}`, "add_test_photo", { photo: { data, mimeType: "image/jpeg" } });
    expect((await call("@@not base64@@")).value.error.code).toBe("invalid_input");
    expect((await call(btoa("<svg xmlns='http://www.w3.org/2000/svg'></svg>"))).value.error.code).toBe("unsupported_media_type");

    // Through the executor directly, to skip shipping 7 MB of JSON through MCP.
    const { space, actor } = await loadMemberSpace(appEnv, spaceId, mom.id, "Test Agent");
    const huge = "A".repeat(Math.ceil((AGENT_BLOB_MAX_BYTES * 4) / 3) + 8);
    await expect(executeTool(appEnv, space, actor, addPhoto, { photo: { data: huge, mimeType: "image/jpeg" } })).rejects.toMatchObject({ code: "payload_too_large" });
    expect(await blobCount(mom)).toBe(0);
  });
});

describe("images in agent tool results (withImages)", () => {
  it("sends display-size WebP image blocks after the JSON text to every member's agent", async () => {
    const { spaceId, momAgent, grandmaAgent } = await setup();
    const added = await callTool(momAgent, `/mcp/spaces/${spaceId}`, "add_test_photo", {
      photo: { data: JPEG_WITH_GPS_BASE64, mimeType: "image/jpeg" },
      extras: [1, 2, 3].map((n) => ({ data: variantOf(n), mimeType: "image/jpeg" })),
    });

    const shown = await callRaw(grandmaAgent, spaceId, "show_test_photo", { photoId: added.value.photoId });
    expect(shown.value.count).toBe(4);
    expect(shown.content.map((c) => c.type)).toEqual(["text", "image", "image", "image", "image"]);
    const image = shown.content[1]!;
    expect(image.mimeType).toBe("image/webp");
    const bytes = Uint8Array.from(atob(image.data!), (c) => c.charCodeAt(0));
    expect(String.fromCharCode(...bytes.subarray(8, 12))).toBe("WEBP");
    // Same bytes as the display variant the web app loads.
    const display = await appEnv.BLOBS.get(`spaces/${spaceId}/${added.value.blobIds[0]}/display`);
    expect(new Uint8Array(await display!.arrayBuffer())).toEqual(bytes);
  });

  it("gives the web app the plain result without images", async () => {
    const { mom, spaceId, momAgent } = await setup();
    const added = await callTool(momAgent, `/mcp/spaces/${spaceId}`, "add_test_photo", { photo: { data: JPEG_WITH_GPS_BASE64, mimeType: "image/jpeg" } });
    const web = await apiCall<Record<string, any>>(mom, "POST", `/spaces/${spaceId}/tools/show_test_photo`, { input: { photoId: added.value.photoId } });
    expect(web.status).toBe(200);
    expect(web.body.images).toBeUndefined();
    expect(web.body.result.count).toBe(1);
    expect(web.body.result.blobs[0].urls.display).toContain(added.value.blobIds[0]);
  });

  it("leaves out images the caller may not see", async () => {
    const { mom, spaceId, momAgent, grandmaAgent } = await setup();
    // A staged upload: only Mom may see it.
    const uploaded = await request(`/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { cookie: mom.cookie, origin: BASE }, body: JPEG });
    const { blobId } = await uploaded.json<{ blobId: string }>();

    const forMom = await callRaw(momAgent, spaceId, "show_test_blob", { blobId });
    expect(forMom.content.map((c) => c.type)).toEqual(["text", "image"]);
    const forGrandma = await callRaw(grandmaAgent, spaceId, "show_test_blob", { blobId });
    expect(forGrandma.isError ?? false).toBe(false);
    expect(forGrandma.content.map((c) => c.type)).toEqual(["text"]);
  });

  it(`refuses more than ${MAX_RESULT_IMAGES} images per result`, () => {
    expect(() => withImages({}, Array.from({ length: MAX_RESULT_IMAGES + 1 }, () => ({ blobId: "x" })))).toThrow(/at most/);
  });
});
