import { afterEach, describe, expect, it } from "vitest";

import { createDb } from "../src/db/client";
import {
  attachBlobs,
  BLOB_LIMITS,
  blobKey,
  blobViews,
  claimBlobs,
  releaseBlobs,
  restoreBlobs,
  sniff,
  stripWebpMetadata,
  sweepBlobs,
} from "../src/platform/blobs";
import { sweepPurges } from "../src/platform/purge";
import { executeTool } from "../src/platform/executor";
import type { SpaceType, ToolContext, WriteTool } from "../src/platform/space-type";
import { loadMemberSpace } from "../src/platform/spaces";
import { spaceTypes } from "../src/spaces/registry";
import { JPEG_WITH_GPS_BASE64 } from "./fixtures/images";
import { addMember, apiCall, appEnv, BASE, createFeedingSpace, request, signUp, type TestUser } from "./helpers";

const JPEG = Uint8Array.from(atob(JPEG_WITH_GPS_BASE64), (c) => c.charCodeAt(0));
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0, 0, 0x10, ...new Array(64).fill(0)]);

type View = { blobId: string; kind: string; mime: string; width: number; height: number; takenAt: string | null; urls: Record<string, string> };

// Feeding stores album photos; some tests change what it accepts and this puts it back.
const feeding = spaceTypes.get("feeding") as SpaceType;
const shippedBlobs = feeding.blobs!;
afterEach(() => {
  feeding.blobs = shippedBlobs;
});

async function upload(user: TestUser, spaceId: string, bytes: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) {
  return request(`/api/spaces/${spaceId}/blobs`, {
    method: "POST",
    headers: { cookie: user.cookie, origin: BASE, "content-type": "application/octet-stream", ...headers },
    body: bytes,
  });
}

async function uploaded(user: TestUser, spaceId: string, bytes: Uint8Array<ArrayBuffer> = JPEG) {
  const response = await upload(user, spaceId, bytes);
  expect(response.status, await response.clone().text()).toBe(201);
  return response.json<View>();
}

const fetchAs = (user: TestUser, path: string, headers: Record<string, string> = {}) => request(path, { headers: { cookie: user.cookie, ...headers } });

async function toolContext(user: TestUser, spaceId: string): Promise<ToolContext> {
  const { space, actor } = await loadMemberSpace(appEnv, spaceId, user.id, "Web");
  return { env: appEnv, db: createDb(appEnv), space, actor, now: new Date() };
}

const ref = (id = crypto.randomUUID()) => ({ type: "test.record", id });

async function attach(user: TestUser, spaceId: string, blobIds: string[], target = ref()) {
  const ctx = await toolContext(user, spaceId);
  await claimBlobs(ctx, blobIds, { kinds: ["image"], max: 20 });
  await appEnv.DB.batch(attachBlobs(ctx, blobIds, target));
  return target;
}

async function objectKeys(spaceId: string) {
  return (await appEnv.BLOBS.list({ prefix: `spaces/${spaceId}/` })).objects.map((o) => o.key);
}

function riffChunks(bytes: Uint8Array) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: string[] = [];
  for (let o = 12; o + 8 <= bytes.length; ) {
    const size = dv.getUint32(o + 4, true);
    out.push(String.fromCharCode(...bytes.subarray(o, o + 4)));
    o += 8 + size + (size & 1);
  }
  return out;
}

describe("blob upload", () => {
  it("re-encodes a photo to upright WebP variants with no EXIF or GPS, keeping when it was taken", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const view = await uploaded(mom, spaceId);

    expect(view).toMatchObject({ kind: "image", mime: "image/webp", width: 80, height: 120 });
    // 10:31:05 wall time without an offset is read in the space's zone (Asia/Shanghai).
    expect(view.takenAt).toBe("2026-11-20T02:31:05.000Z");
    expect(Object.keys(view.urls).sort()).toEqual(["display", "thumb"]);

    for (const url of Object.values(view.urls)) {
      const response = await fetchAs(mom, url);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/webp");
      expect(response.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(String.fromCharCode(...bytes.subarray(8, 12))).toBe("WEBP");
      expect(riffChunks(bytes)).not.toContain("EXIF");
      expect(riffChunks(bytes)).not.toContain("XMP ");
      expect(new TextDecoder("latin1").decode(bytes)).not.toContain("TestCam");
    }
    expect((await objectKeys(spaceId)).sort()).toEqual([blobKey(spaceId, view.blobId, "display"), blobKey(spaceId, view.blobId, "thumb")]);
  });

  it("returns the earlier blob when the same file is uploaded again", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const first = await uploaded(mom, spaceId);
    const second = await uploaded(mom, spaceId);
    expect(second.blobId).toBe(first.blobId);
    expect(await objectKeys(spaceId)).toHaveLength(2);

    // Once a record uses it, the same photo uploads as a new blob that another record can use.
    await attach(mom, spaceId, [first.blobId]);
    const third = await uploaded(mom, spaceId);
    expect(third.blobId).not.toBe(first.blobId);
  });

  it("requires a same-origin request from a member, in a space whose type stores files", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const viewer = await addMember(mom, spaceId, "viewer", "外婆");
    const stranger = await signUp("Stranger");

    expect((await upload(mom, spaceId, JPEG, { origin: "https://evil.example" })).status).toBe(403);
    const noOrigin = await request(`/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { cookie: mom.cookie }, body: JPEG });
    expect(noOrigin.status).toBe(403);
    expect((await upload(viewer, spaceId, JPEG)).status).toBe(403);
    expect((await upload(stranger, spaceId, JPEG)).status).toBe(404);
    const anonymous = await request(`/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { origin: BASE }, body: JPEG });
    expect(anonymous.status).toBe(401);

    delete feeding.blobs;
    const notStored = await upload(mom, spaceId, JPEG);
    expect(notStored.status).toBe(403);
  });

  it("decides the type from the bytes and rejects what the space does not accept", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const html = new TextEncoder().encode("<!doctype html><html><body>hi</body></html>");
    for (const bytes of [svg, html]) {
      const response = await upload(mom, spaceId, bytes, { "content-type": "image/jpeg" });
      expect(response.status).toBe(415);
      expect((await response.json<{ error: { code: string } }>()).error.code).toBe("unsupported_media_type");
    }
    // Audio is a valid kind, but this space only takes images.
    expect((await upload(mom, spaceId, MP3)).status).toBe(415);
    feeding.blobs = { kinds: ["image", "audio"] };
    const audio = await uploaded(mom, spaceId, MP3);
    expect(audio).toMatchObject({ kind: "audio", mime: "audio/mpeg", urls: { orig: expect.any(String) } });
    const served = await fetchAs(mom, audio.urls.orig!);
    expect(served.headers.get("content-type")).toBe("audio/mpeg");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(MP3);
  });

  it("refuses files over the size limit, over the space quota and over the hourly rate", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const huge = await upload(mom, spaceId, JPEG, { "content-length": String(BLOB_LIMITS.imageBytes + 1) });
    expect(huge.status).toBe(413);
    expect((await huge.json<{ error: { code: string } }>()).error.code).toBe("payload_too_large");

    const insertRow = (space: string, bytes: number, createdAt: number) =>
      appEnv.DB.prepare(
        "INSERT INTO blob (id, space_id, kind, mime, bytes, sha256, uploaded_by, uploaded_via, created_at, ready_at) VALUES (?, ?, 'image', 'image/webp', ?, 'x', ?, 'Web', ?, ?)",
      ).bind(crypto.randomUUID(), space, bytes, mom.id, createdAt, createdAt);

    const old = Date.now() - 2 * 60 * 60 * 1000;
    await insertRow(spaceId, BLOB_LIMITS.spaceQuotaBytes, old).run();
    const full = await upload(mom, spaceId, JPEG);
    expect(full.status).toBe(413);
    expect((await full.json<{ error: { code: string } }>()).error.code).toBe("quota_exceeded");

    const other = await createFeedingSpace(mom, "第二个");
    await appEnv.DB.batch(Array.from({ length: BLOB_LIMITS.uploadsPerHour }, () => insertRow(other, 1, Date.now())));
    const limited = await upload(mom, other, JPEG);
    expect(limited.status).toBe(429);
  });
});

describe("blob access and references", () => {
  it("shows a staged file only to its uploader and an attached one to every member", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const grandma = await addMember(mom, spaceId, "viewer", "外婆");
    const stranger = await signUp("Stranger");
    const view = await uploaded(mom, spaceId);
    const url = view.urls.thumb!;

    expect((await fetchAs(mom, url)).status).toBe(200);
    expect((await fetchAs(dad, url)).status).toBe(404);

    const target = await attach(mom, spaceId, [view.blobId]);
    for (const user of [mom, dad, grandma]) expect((await fetchAs(user, url)).status).toBe(200);
    expect((await fetchAs(stranger, url)).status).toBe(404);
    expect((await request(url)).status).toBe(401);
    expect((await fetchAs(mom, url.replace("/thumb", "/orig"))).status).toBe(404);

    // The id does not work through another space, even one the caller belongs to.
    const otherSpace = await createFeedingSpace(mom, "第二个");
    expect((await fetchAs(mom, url.replace(spaceId, otherSpace))).status).toBe(404);

    const etag = (await fetchAs(mom, url)).headers.get("etag")!;
    expect((await fetchAs(mom, url, { "if-none-match": etag })).status).toBe(304);

    const ctx = await toolContext(mom, spaceId);
    expect((await blobViews(ctx, target)).map((b) => b.blobId)).toEqual([view.blobId]);
    await appEnv.DB.batch(releaseBlobs(ctx, target));
    expect((await fetchAs(dad, url)).status).toBe(404);
    expect((await fetchAs(mom, url)).status).toBe(200);
    await appEnv.DB.batch(restoreBlobs(ctx, target));
    expect((await fetchAs(dad, url)).status).toBe(200);
  });

  it("lets a write claim only its own unused files from this space", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const mine = await uploaded(mom, spaceId);
    const dads = await uploaded(dad, spaceId);
    const ctx = await toolContext(mom, spaceId);
    const claim = (ids: string[], kinds: ("image" | "audio")[] = ["image"], max = 20) => claimBlobs(ctx, ids, { kinds, max });

    await expect(claim([mine.blobId])).resolves.toHaveLength(1);
    await expect(claim([dads.blobId])).rejects.toThrow(/uploaded by someone else/);
    await expect(claim([mine.blobId, mine.blobId])).rejects.toThrow(/twice/);
    await expect(claim([mine.blobId], ["audio"])).rejects.toThrow(/expected audio/);
    await expect(claim([crypto.randomUUID()])).rejects.toThrow(/not found/);
    await expect(claim([mine.blobId, dads.blobId], ["image"], 1)).rejects.toThrow(/At most 1/);

    const otherSpace = await createFeedingSpace(mom, "第二个");
    const elsewhere = await uploaded(mom, otherSpace, new Uint8Array([...JPEG, 0]));
    await expect(claim([elsewhere.blobId])).rejects.toThrow(/not found/);

    await attach(mom, spaceId, [mine.blobId]);
    await expect(claim([mine.blobId])).rejects.toThrow(/already used/);
  });

  it("rolls back the whole write when a file is attached twice", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const view = await uploaded(mom, spaceId);
    // A tool that skips claimBlobs, as two racing writes would both pass it.
    const tool: WriteTool = {
      kind: "write",
      name: "attach_test",
      title: "Attach",
      description: "Test",
      input: {},
      minRole: "member",
      async plan(ctx) {
        return { statements: attachBlobs(ctx, [view.blobId], ref()), result: {}, activity: { entityType: "test", entityId: "x", action: "attach", summary: "attached" } };
      },
    };
    const { space, actor } = await loadMemberSpace(appEnv, spaceId, mom.id, "Web");
    await executeTool(appEnv, space, actor, tool, {});
    const seq = (await apiCall<{ space: { seq: number } }>(mom, "GET", `/spaces/${spaceId}`)).body.space.seq;
    const again = loadMemberSpace(appEnv, spaceId, mom.id, "Web").then(({ space: s, actor: a }) => executeTool(appEnv, s, a, tool, {}));
    await expect(again).rejects.toMatchObject({ code: "conflict" });
    expect((await apiCall<{ space: { seq: number } }>(mom, "GET", `/spaces/${spaceId}`)).body.space.seq).toBe(seq);
  });
});

describe("blob cleanup", () => {
  it("deletes unused staged files after 24 hours and released ones after 30 days, objects first", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const staged = await uploaded(mom, spaceId, JPEG);
    const kept = await uploaded(mom, spaceId, new Uint8Array([...JPEG, 1]));
    const released = await uploaded(mom, spaceId, new Uint8Array([...JPEG, 2]));
    const recentlyReleased = await uploaded(mom, spaceId, new Uint8Array([...JPEG, 3]));
    await attach(mom, spaceId, [kept.blobId]);
    const releasedRef = await attach(mom, spaceId, [released.blobId]);
    const recentRef = await attach(mom, spaceId, [recentlyReleased.blobId]);
    const ctx = await toolContext(mom, spaceId);
    await appEnv.DB.batch([...releaseBlobs(ctx, releasedRef), ...releaseBlobs(ctx, recentRef)]);
    const day = 24 * 60 * 60 * 1000;
    await appEnv.DB.prepare("UPDATE blob_ref SET released_at = ? WHERE blob_id = ?").bind(Date.now() - 31 * day, released.blobId).run();

    // Nothing is old enough yet.
    expect(await sweepBlobs(appEnv, new Date())).toMatchObject({ stagedDeleted: 0, releasedDeleted: 1 });
    // Other tests in this file leave staged rows too, so sweep them all in one go.
    const later = await sweepBlobs(appEnv, new Date(Date.now() + day + 60_000), 10_000);
    expect(later.stagedDeleted).toBeGreaterThanOrEqual(1);

    const remaining = await appEnv.DB.prepare("SELECT id FROM blob WHERE space_id = ?").bind(spaceId).all<{ id: string }>();
    expect(remaining.results.map((r) => r.id).sort()).toEqual([kept.blobId, recentlyReleased.blobId].sort());
    const keys = await objectKeys(spaceId);
    expect(keys.some((k) => k.includes(staged.blobId) || k.includes(released.blobId))).toBe(false);
    expect(keys.filter((k) => k.includes(kept.blobId))).toHaveLength(2);
  });

  it("purges every file of a deleted space", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const view = await uploaded(mom, spaceId);
    await attach(mom, spaceId, [view.blobId]);
    await uploaded(mom, spaceId, new Uint8Array([...JPEG, 9]));
    expect(await objectKeys(spaceId)).toHaveLength(4);

    expect((await apiCall(mom, "DELETE", `/spaces/${spaceId}`)).status).toBe(200);
    expect((await appEnv.DB.prepare("SELECT COUNT(*) AS n FROM blob WHERE space_id = ?").bind(spaceId).first<{ n: number }>())?.n).toBe(0);
    await sweepPurges(appEnv);
    expect(await objectKeys(spaceId)).toEqual([]);
    expect(await appEnv.DB.prepare("SELECT space_id FROM blob_purge WHERE space_id = ?").bind(spaceId).first()).toBeNull();
  });

  it("leaves no tombstone for a space that never stored a file", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    expect((await apiCall(mom, "DELETE", `/spaces/${spaceId}`)).status).toBe(200);
    expect(await appEnv.DB.prepare("SELECT space_id FROM blob_purge WHERE space_id = ?").bind(spaceId).first()).toBeNull();
  });
});

describe("blob helpers", () => {
  it("strips EXIF and XMP chunks from a WebP and fixes the sizes and flags", () => {
    const chunk = (type: string, data: number[]) => {
      const size = data.length;
      return [...type].map((c) => c.charCodeAt(0)).concat([size & 0xff, (size >> 8) & 0xff, 0, 0], data, size & 1 ? [0] : []);
    };
    const body = [
      ...[..."WEBP"].map((c) => c.charCodeAt(0)),
      ...chunk("VP8X", [0x08 | 0x04 | 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      ...chunk("VP8 ", [1, 2, 3, 4]),
      ...chunk("EXIF", [9, 9, 9, 9, 9]),
      ...chunk("XMP ", [7, 7]),
    ];
    const header = [..."RIFF"].map((c) => c.charCodeAt(0)).concat([body.length & 0xff, (body.length >> 8) & 0xff, 0, 0]);
    const out = stripWebpMetadata(new Uint8Array([...header, ...body]));
    expect(riffChunks(out)).toEqual(["VP8X", "VP8 "]);
    expect(new DataView(out.buffer).getUint32(4, true)).toBe(out.length - 8);
    expect(out[20]).toBe(0x10); // only the alpha flag is left
  });

  it("sniffs supported formats from their headers", () => {
    const ftyp = (major: string, ...compatible: string[]) => {
      const brands = [major, "\0\0\0\0", ...compatible].join("");
      const size = 8 + brands.length;
      return new Uint8Array([0, 0, 0, size, ...[..."ftyp"].map((c) => c.charCodeAt(0)), ...[...brands].map((c) => c.charCodeAt(0)), 0, 0, 0, 0]);
    };
    expect(sniff(JPEG)).toEqual({ kind: "image", mime: "image/jpeg" });
    expect(sniff(ftyp("heic", "mif1", "heic"))).toEqual({ kind: "image", mime: "image/heic" });
    expect(sniff(ftyp("mif1", "heic"))).toEqual({ kind: "image", mime: "image/heic" });
    expect(sniff(ftyp("M4A ", "isom"))).toEqual({ kind: "audio", mime: "audio/mp4" });
    expect(sniff(ftyp("qt  "))).toEqual({ kind: "video", mime: "video/quicktime" });
    expect(sniff(ftyp("avif"))).toBeNull();
    expect(sniff(MP3)).toEqual({ kind: "audio", mime: "audio/mpeg" });
    expect(sniff(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...new Array(12).fill(0)]))).toEqual({ kind: "audio", mime: "audio/webm" });
    expect(sniff(new TextEncoder().encode("OggS\0\0\0\0\0\0\0\0\0"))).toEqual({ kind: "audio", mime: "audio/ogg" });
    expect(sniff(new TextEncoder().encode("GIF89a......"))).toBeNull();
  });
});
