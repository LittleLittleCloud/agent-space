import { describe, expect, it } from "vitest";

import { BLOB_LIMITS, readMp4Info, sniff, sniffVideoStart } from "../src/platform/blobs";
import { JPEG_WITH_GPS_BASE64 } from "./fixtures/images";
import { ascii, box, concat, mp4, u32, webm } from "./fixtures/videos";
import { addMember, apiCall, appEnv, BASE, createAppSpace, createFeedingSpace, request, signUp, type TestUser } from "./helpers";

const MB = 1024 * 1024;
const JPEG = Uint8Array.from(atob(JPEG_WITH_GPS_BASE64), (c) => c.charCodeAt(0));

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------

type View = { blobId: string; kind: string; mime: string; bytes: number; width: number | null; height: number | null; durationMs: number | null; takenAt: string | null; urls: Record<string, string> };
type Upload = { blobId: string; uploadId: string; partBytes: number; parts: number };

async function postWhole(user: TestUser, spaceId: string, bytes: Uint8Array<ArrayBuffer>) {
  return request(`/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { cookie: user.cookie, origin: BASE }, body: bytes });
}

const putPart = (user: TestUser, spaceId: string, up: Upload, n: number, bytes: Uint8Array<ArrayBuffer>, blobId = up.blobId) =>
  request(`/api/spaces/${spaceId}/blobs/uploads/${blobId}/parts/${n}?uploadId=${encodeURIComponent(up.uploadId)}`, {
    method: "PUT",
    headers: { cookie: user.cookie, origin: BASE, "content-type": "application/octet-stream" },
    body: bytes,
  });

const start = (user: TestUser, spaceId: string, bytes: number) => apiCall<Upload & { error?: { code: string } }>(user, "POST", `/spaces/${spaceId}/blobs/uploads`, { bytes });

/** Uploads `file` in parts the way the album page does; returns the completion response. */
async function uploadInParts(user: TestUser, spaceId: string, file: Uint8Array<ArrayBuffer>) {
  const started = await start(user, spaceId, file.length);
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const up = started.body;
  const parts = [];
  for (let n = 1; n <= up.parts; n++) {
    const response = await putPart(user, spaceId, up, n, file.slice((n - 1) * up.partBytes, n * up.partBytes));
    expect(response.status, await response.clone().text()).toBe(200);
    parts.push(await response.json<{ partNumber: number; etag: string }>());
  }
  return { up, completed: await apiCall<View & { error?: { code: string } }>(user, "POST", `/spaces/${spaceId}/blobs/uploads/${up.blobId}/complete`, { uploadId: up.uploadId, parts }) };
}

describe("video files", () => {
  it("sniffs videos by brand, by their tracks, and WebM by its codecs", () => {
    const ftyp = (...brands: string[]) => concat(box("ftyp", ascii(brands[0]!), u32(0), ...brands.slice(1).map(ascii)), new Uint8Array(8));
    expect(sniff(ftyp("qt  ", "qt  "))).toEqual({ kind: "video", mime: "video/quicktime" });
    expect(sniff(ftyp("M4V ", "isom"))).toEqual({ kind: "video", mime: "video/mp4" });
    expect(sniff(mp4())).toEqual({ kind: "video", mime: "video/mp4" });
    // Generic brands with only a sound track are audio, as before.
    expect(sniff(mp4({ handler: "soun" }))).toEqual({ kind: "audio", mime: "audio/mp4" });
    expect(sniff(ftyp("M4A ", "isom"))).toEqual({ kind: "audio", mime: "audio/mp4" });
    expect(sniff(webm("V_VP9"))).toEqual({ kind: "video", mime: "video/webm" });
    expect(sniff(webm("A_OPUS"))).toEqual({ kind: "audio", mime: "audio/webm" });

    // The first part of an upload: the container is enough, the tracks are checked at the end.
    expect(sniffVideoStart(ftyp("mp42", "isom"))).toEqual({ mime: "video/mp4", container: "mp4" });
    expect(sniffVideoStart(ftyp("M4A ", "isom"))).toBeNull();
    expect(sniffVideoStart(ftyp("heic", "mif1"))).toBeNull();
    expect(sniffVideoStart(JPEG)).toBeNull();
    expect(sniffVideoStart(webm("V_AV1"))).toEqual({ mime: "video/webm", container: "webm" });
  });

  it("reads size, length and creation time from the index, wherever it is, turning upright videos", async () => {
    const read = (bytes: Uint8Array) => async (offset: number, length: number) => bytes.subarray(offset, offset + length);
    for (const moovFirst of [true, false]) {
      const file = mp4({ moovFirst, upright: true, mdatBytes: 5000 });
      expect(await readMp4Info(read(file), file.length)).toEqual({
        hasVideo: true,
        width: 1080,
        height: 1920,
        durationMs: 12_500,
        takenAt: new Date("2026-11-20T02:31:05Z"),
      });
    }
    // No clock in the camera: no time rather than 1904.
    const noClock = mp4({ created: null });
    expect((await readMp4Info(read(noClock), noClock.length))!.takenAt).toBeNull();
    expect((await readMp4Info(read(mp4({ handler: "soun" })), mp4({ handler: "soun" }).length))!.hasVideo).toBe(false);
    expect(await readMp4Info(read(JPEG), JPEG.length)).toBeNull();
  });

  it("takes a small video in one request, serves it in ranges and as a download", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const file = mp4();
    const response = await postWhole(mom, spaceId, file);
    expect(response.status, await response.clone().text()).toBe(201);
    const view = await response.json<View>();
    expect(view).toMatchObject({ kind: "video", mime: "video/mp4", bytes: file.length, width: 1920, height: 1080, durationMs: 12_500, takenAt: "2026-11-20T02:31:05.000Z" });
    expect(Object.keys(view.urls)).toEqual(["orig"]);

    const get = (headers: Record<string, string> = {}, url = view.urls.orig!) => request(url, { headers: { cookie: mom.cookie, ...headers } });
    const whole = await get();
    expect(whole.status).toBe(200);
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(whole.headers.get("content-type")).toBe("video/mp4");
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(file);

    const first = await get({ range: "bytes=0-15" });
    expect(first.status).toBe(206);
    expect(first.headers.get("content-range")).toBe(`bytes 0-15/${file.length}`);
    expect(first.headers.get("content-length")).toBe("16");
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(file.subarray(0, 16));

    const last = await get({ range: "bytes=-4" });
    expect(last.status).toBe(206);
    expect(new Uint8Array(await last.arrayBuffer())).toEqual(file.subarray(file.length - 4));
    expect((await get({ range: "bytes=10-" })).headers.get("content-range")).toBe(`bytes 10-${file.length - 1}/${file.length}`);

    const past = await get({ range: `bytes=${file.length}-` });
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe(`bytes */${file.length}`);

    const download = await get({}, `${view.urls.orig}?download=1`);
    expect(download.headers.get("content-disposition")).toBe(`attachment; filename="${view.blobId.slice(0, 8)}.mp4"`);
    expect((await get()).headers.get("content-disposition")).toBe("inline");
  });

  it("refuses whole videos over the one-request limit, pointing to the upload in parts", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const response = await postWhole(mom, spaceId, mp4({ mdatBytes: BLOB_LIMITS.wholeVideoBytes + 1 }));
    expect(response.status).toBe(413);
    expect((await response.json<{ error: { message: string } }>()).error.message).toContain("in parts");
  });

  it("uploads a big video in parts: exact part sizes, the index read at the end, then a staged blob", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    // Index at the end, as phones write it: only the finished file tells it's a video.
    const file = mp4({ mdatBytes: BLOB_LIMITS.videoPartBytes + 1000, upright: true });
    const { up, completed } = await uploadInParts(mom, spaceId, file);
    expect(up).toMatchObject({ partBytes: BLOB_LIMITS.videoPartBytes, parts: 2 });
    expect(completed.status, JSON.stringify(completed.body)).toBe(201);
    expect(completed.body).toMatchObject({ blobId: up.blobId, kind: "video", mime: "video/mp4", bytes: file.length, width: 1080, height: 1920, durationMs: 12_500 });

    const tail = await request(completed.body.urls.orig!, { headers: { cookie: mom.cookie, range: `bytes=${file.length - 100}-` } });
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(file.subarray(file.length - 100));
    // Staged: only the uploader sees it until a record uses it.
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    expect((await request(completed.body.urls.orig!, { headers: { cookie: dad.cookie } })).status).toBe(404);
    // And it can't be completed twice.
    expect((await apiCall(mom, "POST", `/spaces/${spaceId}/blobs/uploads/${up.blobId}/complete`, { uploadId: up.uploadId, parts: [] })).status).toBe(404);
  });

  it("checks every step: size, part sizes and order, a video start, the uploader, the parts list", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    expect((await start(mom, spaceId, BLOB_LIMITS.videoBytes + 1)).status).toBe(413);
    expect((await start(mom, spaceId, 0)).status).toBe(400);

    const file = mp4({ mdatBytes: BLOB_LIMITS.videoPartBytes + 10 });
    const up = (await start(mom, spaceId, file.length)).body;
    const part1 = file.slice(0, up.partBytes);
    // A short middle part would make the parts not add up.
    expect((await putPart(mom, spaceId, up, 1, part1.slice(0, 1000))).status).toBe(400);
    expect((await putPart(mom, spaceId, up, 3, part1)).status).toBe(400);
    // Part 1 must start like a video.
    const notVideo = new Uint8Array(up.partBytes);
    notVideo.set(JPEG);
    expect((await putPart(mom, spaceId, up, 1, notVideo)).status).toBe(415);
    // Someone else can't add to it.
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    expect((await putPart(dad, spaceId, up, 1, part1)).status).toBe(404);
    // Raw parts need the same origin, like uploads.
    const crossSite = await request(`/api/spaces/${spaceId}/blobs/uploads/${up.blobId}/parts/1?uploadId=${encodeURIComponent(up.uploadId)}`, {
      method: "PUT",
      headers: { cookie: mom.cookie, origin: "https://evil.example" },
      body: part1,
    });
    expect(crossSite.status).toBe(403);

    const one = await (await putPart(mom, spaceId, up, 1, part1)).json<{ partNumber: number; etag: string }>();
    const complete = (parts: unknown) => apiCall<{ error: { code: string } }>(mom, "POST", `/spaces/${spaceId}/blobs/uploads/${up.blobId}/complete`, { uploadId: up.uploadId, parts });
    expect((await complete([one])).status).toBe(400);
    expect((await complete([one, one])).status).toBe(400);
  });

  it("refuses an MP4 without a video track once it is in, and deletes it", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const { up, completed } = await uploadInParts(mom, spaceId, mp4({ handler: "soun", mdatBytes: 1000 }));
    expect(completed.status).toBe(415);
    expect(await appEnv.DB.prepare("SELECT id FROM blob WHERE id = ?").bind(up.blobId).first()).toBeNull();
    expect(await appEnv.BLOBS.head(`spaces/${spaceId}/${up.blobId}/orig`)).toBeNull();
  });

  it("counts an upload's announced size toward the quota from the start", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const used = BLOB_LIMITS.spaceQuotaBytes - 10 * MB;
    await appEnv.DB.prepare(
      "INSERT INTO blob (id, space_id, kind, mime, bytes, sha256, uploaded_by, uploaded_via, created_at, ready_at) VALUES (?, ?, 'video', 'video/mp4', ?, 'x', ?, 'Web', ?, ?)",
    )
      .bind(crypto.randomUUID(), spaceId, used, mom.id, Date.now(), Date.now())
      .run();
    expect((await start(mom, spaceId, 9 * MB)).status).toBe(201);
    expect((await start(mom, spaceId, 2 * MB)).body.error?.code).toBe("quota_exceeded");
  });

  it("only spaces that store videos take them; viewers can't upload", async () => {
    const mom = await signUp("Mom");
    const spaceId = await createFeedingSpace(mom);
    const viewer = await addMember(mom, spaceId, "viewer", "奶奶");
    expect((await start(viewer, spaceId, 1000)).status).toBe(403);
    // App spaces store every kind of file, videos included.
    const owner = await signUp("Owner");
    const appSpace = await createAppSpace(owner);
    expect((await start(owner, appSpace, 1000)).status).toBe(201);
  });
});
