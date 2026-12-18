import { describe, expect, it } from "vitest";

import { dispatchNotification } from "../src/push/notify";
import type { PushTarget } from "../src/push/webpush";
import { MILESTONE_KEYS } from "../src/spaces/feeding/photos";
import { JPEG_WITH_GPS_BASE64 } from "./fixtures/images";
import { mp4 } from "./fixtures/videos";
import { addMember, apiCall, appEnv, BASE, callTool, connectAgent, createFeedingSpace, request, rpc, signUp, type TestUser } from "./helpers";

const JPEG = Uint8Array.from(atob(JPEG_WITH_GPS_BASE64), (c) => c.charCodeAt(0));
/** Same picture, different bytes: dedup would otherwise hand back the first blob. */
const variant = (n: number) => Uint8Array.from([...JPEG, n]);

type Photo = {
  id: string;
  blobId: string;
  takenAt: string;
  babyAge: { months: number; days: number; totalDays: number } | null;
  caption: string | null;
  milestoneKey: string | null;
  uploadedBy: string | null;
  urls: { thumb: string; display: string };
  deleted: boolean;
};
type Body = { result?: Record<string, any>; error?: { code: string; message: string } };

async function upload(user: TestUser, spaceId: string, bytes: Uint8Array<ArrayBuffer>) {
  const response = await request(`/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { cookie: user.cookie, origin: BASE }, body: bytes });
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json<{ blobId: string }>()).blobId;
}

const tool = (user: TestUser, spaceId: string, name: string, input: Record<string, unknown> = {}) =>
  apiCall<Body>(user, "POST", `/spaces/${spaceId}/tools/${name}`, { input });

async function refOf(blobId: string) {
  return appEnv.DB.prepare("SELECT ref_type, ref_id, released_at FROM blob_ref WHERE blob_id = ?")
    .bind(blobId)
    .first<{ ref_type: string; ref_id: string; released_at: number | null }>();
}

async function setup() {
  const mom = await signUp("Mom");
  const spaceId = await createFeedingSpace(mom);
  return { mom, spaceId };
}

async function addTwo(user: TestUser, spaceId: string) {
  const blobIds = [await upload(user, spaceId, variant(1)), await upload(user, spaceId, variant(2))];
  const added = await tool(user, spaceId, "add_photos", {
    photos: [{ blobId: blobIds[0], caption: "第一次翻身", milestoneKey: "first_roll" }, { blobId: blobIds[1], takenAt: "2026-11-01T09:00" }],
  });
  expect(added.status, JSON.stringify(added.body)).toBe(200);
  return added.body.result!.photos as Photo[];
}

describe("album photos", () => {
  it("turns web uploads into photos: the time from the photo, the baby's age then, one activity row", async () => {
    const { mom, spaceId } = await setup();
    expect((await tool(mom, spaceId, "set_birth_info", { birthDate: "2026-09-15" })).status).toBe(200);
    const [first, second] = await addTwo(mom, spaceId);

    // EXIF DateTimeOriginal 2026:11:20 10:31:05, read as space-local time.
    expect(first).toMatchObject({ takenAt: "2026-11-20 10:31", caption: "第一次翻身", milestoneKey: "first_roll", uploadedBy: "妈妈", deleted: false });
    expect(first!.babyAge).toEqual({ months: 2, days: 5, totalDays: 66 });
    expect(first!.urls.thumb).toBe(`/api/spaces/${spaceId}/blobs/${first!.blobId}/thumb`);
    expect(second).toMatchObject({ takenAt: "2026-11-01 09:00", caption: null, milestoneKey: null });
    expect(second!.babyAge).toMatchObject({ months: 1, days: 17 });

    expect(await refOf(first!.blobId)).toEqual({ ref_type: "feeding.photo", ref_id: first!.id, released_at: null });
    const rows = await appEnv.DB.prepare("SELECT tool, entity_type, summary, notify FROM activity WHERE space_id = ? AND tool = 'add_photos'").bind(spaceId).all();
    expect(rows.results).toEqual([{ tool: "add_photos", entity_type: "feeding_photos", summary: "妈妈 上传了 2 张照片", notify: 1 }]);

    // The album's images are readable by every member once attached.
    const viewer = await addMember(mom, spaceId, "viewer", "外婆");
    const image = await request(first!.urls.display, { headers: { cookie: viewer.cookie } });
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/webp");
  });

  it("only links photos to the guide's first times", async () => {
    const { mom, spaceId } = await setup();
    expect(MILESTONE_KEYS).toEqual(expect.arrayContaining(["first_smile", "first_roll", "first_steps"]));
    expect(MILESTONE_KEYS.every((k) => k.startsWith("first_"))).toBe(true);
    const blobId = await upload(mom, spaceId, JPEG);
    const bad = await tool(mom, spaceId, "add_photos", { photos: [{ blobId, milestoneKey: "tummy_time" }] });
    expect(bad.body.error?.code).toBe("invalid_input");
    const future = await tool(mom, spaceId, "add_photos", { photos: [{ blobId, takenAt: "2099-01-01T00:00" }] });
    expect(future.body.error?.code).toBe("invalid_input");
  });

  it("refuses files that are not the caller's, already used, or more than 20 at once", async () => {
    const { mom, spaceId } = await setup();
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const momsBlob = await upload(mom, spaceId, JPEG);
    expect((await tool(dad, spaceId, "add_photos", { photos: [{ blobId: momsBlob }] })).body.error?.code).toBe("invalid_input");

    expect((await tool(mom, spaceId, "add_photos", { photos: [{ blobId: momsBlob }] })).status).toBe(200);
    expect((await tool(mom, spaceId, "add_photos", { photos: [{ blobId: momsBlob }] })).body.error?.code).toBe("invalid_input");

    const many = Array.from({ length: 21 }, () => ({ blobId: momsBlob }));
    expect((await tool(mom, spaceId, "add_photos", { photos: many })).body.error?.code).toBe("invalid_input");
  });

  it("enforces roles: viewers can't add, members edit only their own, admins edit anyone's, strangers see nothing", async () => {
    const { mom, spaceId } = await setup();
    const viewer = await addMember(mom, spaceId, "viewer", "外婆");
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const admin = await addMember(mom, spaceId, "admin", "奶奶");
    const stranger = await signUp("Stranger");
    const [photo] = await addTwo(mom, spaceId);

    const viewerBlob = await tool(viewer, spaceId, "add_photos", { photos: [{ blobId: photo!.blobId }] });
    expect(viewerBlob.status).toBe(403);
    expect((await tool(dad, spaceId, "update_photo", { photoId: photo!.id, caption: "x" })).status).toBe(403);
    expect((await tool(dad, spaceId, "delete_photo", { photoId: photo!.id })).status).toBe(403);
    const edited = await tool(admin, spaceId, "update_photo", { photoId: photo!.id, caption: "翻身啦", milestoneKey: null });
    expect(edited.body.result!.photo).toMatchObject({ caption: "翻身啦", milestoneKey: null });

    expect((await tool(stranger, spaceId, "update_photo", { photoId: photo!.id, caption: "x" })).status).toBe(404);
    expect((await request(photo!.urls.thumb, { headers: { cookie: stranger.cookie } })).status).toBe(404);
    expect((await request(photo!.urls.thumb)).status).toBe(401);
  });

  it("delete releases the file and undo_last brings it back; undoing an upload removes it again", async () => {
    const { mom, spaceId } = await setup();
    const [photo, other] = await addTwo(mom, spaceId);

    const deleted = await tool(mom, spaceId, "delete_photo", { photoId: photo!.id });
    expect(deleted.body.result!.deleted.deleted).toBe(true);
    expect((await refOf(photo!.blobId))!.released_at).toEqual(expect.any(Number));
    expect((await tool(mom, spaceId, "delete_photo", { photoId: photo!.id })).body.error?.code).toBe("conflict");

    const undone = await tool(mom, spaceId, "undo_last");
    expect(undone.body.result).toMatchObject({ undid: "妈妈 删除了一张照片", photo: { id: photo!.id, deleted: false } });
    expect((await refOf(photo!.blobId))!.released_at).toBeNull();

    // Next undo walks back to the upload itself: both photos go, both files are released.
    const undoUpload = await tool(mom, spaceId, "undo_last");
    expect(undoUpload.body.result).toMatchObject({ undid: "妈妈 上传了 2 张照片", removed: 2 });
    for (const p of [photo!, other!]) {
      expect((await refOf(p.blobId))!.released_at).toEqual(expect.any(Number));
      const row = await appEnv.DB.prepare("SELECT deleted_at FROM feeding_photo WHERE id = ?").bind(p.id).first<{ deleted_at: number | null }>();
      expect(row!.deleted_at).toEqual(expect.any(Number));
    }
  });

  it("undoing an edit restores the old caption but never revives a photo deleted since", async () => {
    const { mom, spaceId } = await setup();
    const admin = await addMember(mom, spaceId, "admin", "奶奶");
    const [photo] = await addTwo(mom, spaceId);
    await tool(mom, spaceId, "update_photo", { photoId: photo!.id, caption: "改过的" });
    await tool(admin, spaceId, "delete_photo", { photoId: photo!.id });

    const undone = await tool(mom, spaceId, "undo_last");
    expect(undone.body.result!.photo).toMatchObject({ caption: "第一次翻身", deleted: true });
    expect((await refOf(photo!.blobId))!.released_at).toEqual(expect.any(Number));
  });

  it("refuses to undo a delete once the file has been purged", async () => {
    const { mom, spaceId } = await setup();
    const [photo] = await addTwo(mom, spaceId);
    await tool(mom, spaceId, "delete_photo", { photoId: photo!.id });
    await appEnv.DB.prepare("UPDATE blob SET ready_at = NULL WHERE id = ?").bind(photo!.blobId).run();
    expect((await tool(mom, spaceId, "undo_last")).body.error?.code).toBe("nothing_to_undo");
  });

  it("lets an agent add a small photo inline with add_photo", async () => {
    const { mom, spaceId } = await setup();
    const agent = await connectAgent(mom, spaceId);
    const added = await callTool(agent, `/mcp/spaces/${spaceId}`, "add_photo", {
      photo: { data: JPEG_WITH_GPS_BASE64, mimeType: "image/jpeg" },
      caption: "满月照",
      clientRequestId: crypto.randomUUID(),
    });
    expect(added.isError).toBe(false);
    expect(added.value.photos).toHaveLength(1);
    expect(added.value.photos[0]).toMatchObject({ caption: "满月照", takenAt: "2026-11-20 10:31", uploadedVia: "Test Agent" });
    expect((await refOf(added.value.photos[0].blobId))!.ref_type).toBe("feeding.photo");
  });

  it("removes the album rows with the space", async () => {
    const { mom, spaceId } = await setup();
    await addTwo(mom, spaceId);
    const removed = await apiCall(mom, "DELETE", `/spaces/${spaceId}`, { confirmName: "小满的喂养记录" });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    const left = await appEnv.DB.prepare("SELECT COUNT(*) AS n FROM feeding_photo WHERE space_id = ?").bind(spaceId).first<{ n: number }>();
    expect(left!.n).toBe(0);
  });

  it("lists photos newest first with filters and pages, to every member", async () => {
    const { mom, spaceId } = await setup();
    const viewer = await addMember(mom, spaceId, "viewer", "外婆");
    const blobIds = await Promise.all([3, 4, 5, 6].map((n) => upload(mom, spaceId, variant(n))));
    await tool(mom, spaceId, "add_photos", {
      photos: [
        { blobId: blobIds[0], takenAt: "2026-10-01T08:00" },
        { blobId: blobIds[1], takenAt: "2026-10-15T08:00", milestoneKey: "first_smile" },
        { blobId: blobIds[2], takenAt: "2026-11-02T08:00" },
        { blobId: blobIds[3], takenAt: "2026-11-10T08:00" },
      ],
    });
    const [, deleteMe] = (await tool(mom, spaceId, "list_photos")).body.result!.photos as Photo[];
    await tool(mom, spaceId, "delete_photo", { photoId: deleteMe!.id });

    const all = await tool(viewer, spaceId, "list_photos");
    const listed = all.body.result!.photos as (Photo & { uploadedByYou: boolean })[];
    expect(listed.map((p) => p.takenAt)).toEqual(["2026-11-10 08:00", "2026-10-15 08:00", "2026-10-01 08:00"]);
    expect(listed[0]).toMatchObject({ uploadedBy: "妈妈", uploadedByYou: false });
    expect(all.body.result!.milestoneKeys).toContain("first_roll");

    const smiles = await tool(viewer, spaceId, "list_photos", { milestoneKey: "first_smile" });
    expect((smiles.body.result!.photos as Photo[]).map((p) => p.takenAt)).toEqual(["2026-10-15 08:00"]);
    const october = await tool(viewer, spaceId, "list_photos", { from: "2026-10-01", to: "2026-10-15" });
    expect((october.body.result!.photos as Photo[]).map((p) => p.takenAt)).toEqual(["2026-10-01 08:00"]);

    const first = await tool(viewer, spaceId, "list_photos", { limit: 2 });
    expect(first.body.result!.photos).toHaveLength(2);
    const second = await tool(viewer, spaceId, "list_photos", { limit: 2, cursor: first.body.result!.nextCursor });
    expect((second.body.result!.photos as Photo[]).map((p) => p.takenAt)).toEqual(["2026-10-01 08:00"]);
    expect(second.body.result!.nextCursor).toBeNull();

    const stranger = await signUp("Stranger");
    expect((await tool(stranger, spaceId, "list_photos")).status).toBe(404);
  });

  it("shows photos to agents as images with get_photo, at most 4, never deleted ones", async () => {
    const { mom, spaceId } = await setup();
    const grandma = await addMember(mom, spaceId, "viewer", "外婆");
    const [first, second] = await addTwo(mom, spaceId);
    const agent = await connectAgent(grandma, spaceId);

    const response = await rpc(agent, `/mcp/spaces/${spaceId}`, "tools/call", { name: "get_photo", arguments: { photoIds: [second!.id, first!.id] } });
    const { result } = await response.json<{ result: { content: { type: string; text?: string; mimeType?: string }[]; isError?: boolean } }>();
    expect(result.isError ?? false).toBe(false);
    expect(result.content.map((c) => c.type)).toEqual(["text", "image", "image"]);
    expect(result.content[1]!.mimeType).toBe("image/webp");
    const value = JSON.parse(result.content[0]!.text!) as { photos: Photo[] };
    expect(value.photos.map((p) => p.id)).toEqual([second!.id, first!.id]);
    expect(value.photos[1]).toMatchObject({ caption: "第一次翻身", milestoneKey: "first_roll" });

    // The web app gets the same metadata without image data.
    const web = await tool(mom, spaceId, "get_photo", { photoIds: [first!.id] });
    expect(web.status).toBe(200);
    expect(web.body.result!.photos[0].urls.display).toContain(first!.blobId);
    expect((web.body as Record<string, unknown>).images).toBeUndefined();

    await tool(mom, spaceId, "delete_photo", { photoId: first!.id });
    const gone = await callTool(agent, `/mcp/spaces/${spaceId}`, "get_photo", { photoIds: [first!.id] });
    expect(gone.value.error.code).toBe("not_found");
    const tooMany = await tool(mom, spaceId, "get_photo", { photoIds: ["a", "b", "c", "d", "e"] });
    expect(tooMany.body.error?.code).toBe("invalid_input");
  });

  it("gives members a link to the upload page; viewers can't upload", async () => {
    const { mom, spaceId } = await setup();
    const grandma = await addMember(mom, spaceId, "viewer", "外婆");
    const link = await tool(mom, spaceId, "get_upload_page");
    expect(link.status).toBe(200);
    expect(link.body.result).toEqual({ maxVideoMB: 500, url: `${new URL(`/spaces/${spaceId}/album?upload=1`, appEnv.APP_URL)}`, maxPhotosPerUpload: 20 });
    expect((await tool(grandma, spaceId, "get_upload_page")).status).toBe(403);
  });

  it("links first-time photos to the to-dos: the item counts as done and shows them", async () => {
    const { mom, spaceId } = await setup();
    // About 10 weeks old, so first_smile is on the agenda.
    const birthDate = new Date(Date.now() - 70 * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
    expect((await tool(mom, spaceId, "set_birth_info", { birthDate })).status).toBe(200);
    const smileItem = async () => ((await tool(mom, spaceId, "get_agenda")).body.result!.items as any[]).find((i) => i.key === "first_smile");

    expect(await smileItem()).toMatchObject({ done: false, doneByPhoto: false, photos: [] });
    const blobId = await upload(mom, spaceId, variant(7));
    const added = await tool(mom, spaceId, "add_photos", { photos: [{ blobId, milestoneKey: "first_smile" }] });
    const photoId = added.body.result!.photos[0].id as string;

    const item = await smileItem();
    expect(item).toMatchObject({ done: true, doneByPhoto: true, checked: null });
    expect(item.photos).toEqual([{ id: photoId, media: "photo", takenAt: expect.any(String), thumb: `/api/spaces/${spaceId}/blobs/${blobId}/thumb` }]);
    // Items that are not first times carry no photos field.
    expect(((await tool(mom, spaceId, "get_agenda")).body.result!.items as any[]).find((i) => i.key === "tummy_time")?.photos).toBeUndefined();

    await tool(mom, spaceId, "delete_photo", { photoId });
    expect(await smileItem()).toMatchObject({ done: false, photos: [] });
  });

  it("pushes the first photo's thumbnail and opens the album, unless the upload was undone", async () => {
    const { mom, spaceId } = await setup();
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    expect(
      (await apiCall(dad, "POST", "/push/subscriptions", { endpoint: `https://push.example.net/${dad.id}`, keys: { p256dh: "B".padEnd(87, "A"), auth: "A".repeat(22) } })).status,
    ).toBe(201);
    const env = { ...appEnv, VAPID_PUBLIC_KEY: "test", VAPID_PRIVATE_KEY: "test" };
    const push = async () => {
      const { seq } = (await appEnv.DB.prepare("SELECT MAX(seq) AS seq FROM activity WHERE space_id = ? AND tool = 'add_photos'").bind(spaceId).first<{ seq: number }>())!;
      // The test queue may have handled it already (without push keys): send it again here.
      await appEnv.DB.prepare("UPDATE activity SET notified_at = NULL WHERE space_id = ? AND seq = ?").bind(spaceId, seq).run();
      const payloads: any[] = [];
      await dispatchNotification(env, { spaceId, seq }, async (_target: PushTarget, payload: unknown) => (payloads.push(payload), "sent" as const));
      return payloads[0];
    };

    const [first] = await addTwo(mom, spaceId);
    expect(await push()).toMatchObject({ url: `/spaces/${spaceId}/album`, image: `/api/spaces/${spaceId}/blobs/${first!.blobId}/thumb` });

    const blobId = await upload(mom, spaceId, variant(9));
    await tool(mom, spaceId, "add_photos", { photos: [{ blobId }] });
    await tool(mom, spaceId, "undo_last");
    const undone = await push();
    expect(undone.url).toBe(`/spaces/${spaceId}/album`);
    expect(undone.image).toBeUndefined();
  });

  it("reports photos added in the last 7 days in summarize", async () => {
    const { mom, spaceId } = await setup();
    expect((await tool(mom, spaceId, "summarize")).body.result!.photos).toEqual({ addedLast7Days: 0, newest: [] });
    const photos = await addTwo(mom, spaceId);
    await appEnv.DB.prepare("UPDATE feeding_photo SET recorded_at = ? WHERE id = ?").bind(Date.now() - 8 * 86_400_000, photos[1]!.id).run();
    const summary = (await tool(mom, spaceId, "summarize")).body.result!.photos;
    expect(summary.addedLast7Days).toBe(1);
    expect(summary.newest).toEqual([{ id: photos[0]!.id, media: "photo", takenAt: photos[0]!.takenAt, caption: "第一次翻身", milestoneKey: "first_roll" }]);
  });
});

describe("album videos", () => {
  /** A video and its cover, uploaded; mdat bytes vary so each upload is a new file. */
  async function uploadVideo(user: TestUser, spaceId: string, n = 1) {
    return { blobId: await upload(user, spaceId, mp4({ mdatBytes: 64 + n })), posterBlobId: await upload(user, spaceId, variant(100 + n)) };
  }

  it("adds videos with their covers next to photos, as one change dated by the video", async () => {
    const { mom, spaceId } = await setup();
    const video = await uploadVideo(mom, spaceId);
    const photoBlob = await upload(mom, spaceId, variant(1));
    const added = await tool(mom, spaceId, "add_photos", { photos: [{ ...video, caption: "第一次走路" }, { blobId: photoBlob }] });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const [v, p] = added.body.result!.photos;
    expect(v).toMatchObject({
      media: "video",
      blobId: video.blobId,
      posterBlobId: video.posterBlobId,
      durationMs: 12_500,
      // From the video's creation time, in the space's zone.
      takenAt: "2026-11-20 10:31",
      urls: {
        thumb: `/api/spaces/${spaceId}/blobs/${video.posterBlobId}/thumb`,
        display: `/api/spaces/${spaceId}/blobs/${video.posterBlobId}/display`,
        video: `/api/spaces/${spaceId}/blobs/${video.blobId}/orig`,
        download: `/api/spaces/${spaceId}/blobs/${video.blobId}/orig?download=1`,
      },
    });
    expect(p).toMatchObject({ media: "photo", posterBlobId: null, durationMs: null, urls: { video: null, download: `/api/spaces/${spaceId}/blobs/${photoBlob}/display?download=1` } });
    // Both files of the video belong to its album row.
    expect(await refOf(video.blobId)).toMatchObject({ ref_type: "feeding.photo", ref_id: v.id });
    expect(await refOf(video.posterBlobId)).toMatchObject({ ref_type: "feeding.photo", ref_id: v.id });

    const { summary } = (await appEnv.DB.prepare("SELECT summary FROM activity WHERE space_id = ? AND tool = 'add_photos'").bind(spaceId).first<{ summary: string }>())!;
    expect(summary).toBe("妈妈 上传了 1 张照片和 1 段视频");

    // Every member can play it once it's in the album.
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const played = await request(v.urls.video, { headers: { cookie: dad.cookie, range: "bytes=0-7" } });
    expect(played.status).toBe(206);
  });

  it("lists videos on their own, edits and deletes them like photos, and undo brings back the cover too", async () => {
    const { mom, spaceId } = await setup();
    await addTwo(mom, spaceId);
    const video = await uploadVideo(mom, spaceId);
    const [v] = (await tool(mom, spaceId, "add_photos", { photos: [video] })).body.result!.photos;

    const videos = (await tool(mom, spaceId, "list_photos", { media: "video" })).body.result!;
    expect(videos.photos.map((x: { id: string }) => x.id)).toEqual([v.id]);
    expect((await tool(mom, spaceId, "list_photos", { media: "photo" })).body.result!.photos).toHaveLength(2);
    expect((await tool(mom, spaceId, "list_photos")).body.result!.photos).toHaveLength(3);

    const edited = await tool(mom, spaceId, "update_photo", { photoId: v.id, caption: "会走了" });
    expect(edited.body.result!.photo).toMatchObject({ media: "video", caption: "会走了", durationMs: 12_500 });

    await tool(mom, spaceId, "delete_photo", { photoId: v.id });
    for (const id of [video.blobId, video.posterBlobId]) expect((await refOf(id))!.released_at).toEqual(expect.any(Number));
    const undone = await tool(mom, spaceId, "undo_last");
    expect(undone.body.result!.undid).toBe("妈妈 删除了一段视频");
    for (const id of [video.blobId, video.posterBlobId]) expect((await refOf(id))!.released_at).toBeNull();
  });

  it("shows agents a video's cover with get_photo, and nothing for a video without one", async () => {
    const { mom, spaceId } = await setup();
    const withCover = await uploadVideo(mom, spaceId, 1);
    const bare = await upload(mom, spaceId, mp4({ mdatBytes: 500 }));
    const [a, b] = (await tool(mom, spaceId, "add_photos", { photos: [withCover, { blobId: bare }] })).body.result!.photos;
    expect(b.urls).toMatchObject({ thumb: null, display: null, video: `/api/spaces/${spaceId}/blobs/${bare}/orig` });

    const agent = await connectAgent(mom, spaceId);
    const raw = await rpc(agent, `/mcp/spaces/${spaceId}`, "tools/call", { name: "get_photo", arguments: { photoIds: [a.id, b.id] } });
    const content = (await raw.json<{ result: { content: { type: string }[] } }>()).result.content;
    expect(content.filter((c) => c.type === "image")).toHaveLength(1);
  });

  it("refuses a cover on a photo, a photo as the video, and a file listed twice", async () => {
    const { mom, spaceId } = await setup();
    const video = await uploadVideo(mom, spaceId);
    const photo = await upload(mom, spaceId, variant(1));
    expect((await tool(mom, spaceId, "add_photos", { photos: [{ blobId: photo, posterBlobId: video.posterBlobId }] })).body.error?.code).toBe("invalid_input");
    // The cover must be an image.
    const other = await upload(mom, spaceId, mp4({ mdatBytes: 999 }));
    expect((await tool(mom, spaceId, "add_photos", { photos: [{ blobId: video.blobId, posterBlobId: other }] })).body.error?.code).toBe("invalid_input");
    expect((await tool(mom, spaceId, "add_photos", { photos: [{ blobId: video.blobId, posterBlobId: video.blobId }] })).body.error?.code).toBe("invalid_input");
    expect((await tool(mom, spaceId, "add_photos", { photos: [video, { blobId: video.posterBlobId }] })).body.error?.code).toBe("invalid_input");
  });

  it("pushes the first video's cover when the upload has no photo", async () => {
    const { mom, spaceId } = await setup();
    const bare = await upload(mom, spaceId, mp4({ mdatBytes: 501 }));
    const video = await uploadVideo(mom, spaceId);
    await tool(mom, spaceId, "add_photos", { photos: [{ blobId: bare }, video] });
    const { data } = (await appEnv.DB.prepare("SELECT data FROM activity WHERE space_id = ? AND tool = 'add_photos'").bind(spaceId).first<{ data: string }>())!;
    expect(JSON.parse(data).push).toEqual({ imageBlobId: video.posterBlobId, path: `/spaces/${spaceId}/album` });
  });

  it("gives a video without a cover one from any member; replacing it needs the uploader or an admin", async () => {
    const { mom, spaceId } = await setup();
    const dad = await addMember(mom, spaceId, "member", "爸爸");
    const bare = await upload(mom, spaceId, mp4({ mdatBytes: 700 }));
    const [v] = (await tool(mom, spaceId, "add_photos", { photos: [{ blobId: bare }] })).body.result!.photos;

    // Dad plays it in the album: his browser takes the frame.
    const cover = await upload(dad, spaceId, variant(50));
    const set = await tool(dad, spaceId, "set_video_poster", { photoId: v.id, posterBlobId: cover });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.result!.photo).toMatchObject({ posterBlobId: cover, urls: { thumb: `/api/spaces/${spaceId}/blobs/${cover}/thumb` } });
    expect(await refOf(cover)).toMatchObject({ ref_type: "feeding.photo", ref_id: v.id, released_at: null });
    // Every member now sees the cover.
    expect((await request(`/api/spaces/${spaceId}/blobs/${cover}/thumb`, { headers: { cookie: mom.cookie } })).status).toBe(200);

    // A cover is there: Dad can't replace Mom's video's cover, Mom can; the old one is let go, the video stays.
    const other = await upload(dad, spaceId, variant(51));
    expect((await tool(dad, spaceId, "set_video_poster", { photoId: v.id, posterBlobId: other })).body.error?.code).toBe("forbidden");
    const mine = await upload(mom, spaceId, variant(52));
    expect((await tool(mom, spaceId, "set_video_poster", { photoId: v.id, posterBlobId: mine })).status).toBe(200);
    expect((await refOf(cover))!.released_at).toEqual(expect.any(Number));
    expect((await refOf(mine))!.released_at).toBeNull();
    expect((await refOf(bare))!.released_at).toBeNull();

    // Photos have no cover; a cover is not something undo_last takes back.
    const [photo] = await addTwo(mom, spaceId);
    expect((await tool(mom, spaceId, "set_video_poster", { photoId: photo!.id, posterBlobId: await upload(mom, spaceId, variant(53)) })).body.error?.code).toBe("invalid_input");
    expect((await tool(mom, spaceId, "undo_last")).body.result!.undid).toBe("妈妈 上传了 2 张照片");
    const { summary } = (await appEnv.DB.prepare("SELECT summary FROM activity WHERE space_id = ? AND tool = 'set_video_poster' ORDER BY seq LIMIT 1").bind(spaceId).first<{ summary: string }>())!;
    expect(summary).toBe("爸爸 给一段视频加了封面");
  });

  it("lets an agent add a short video inline with add_video", async () => {
    const { mom, spaceId } = await setup();
    const agent = await connectAgent(mom, spaceId);
    const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
    const added = await callTool(agent, `/mcp/spaces/${spaceId}`, "add_video", {
      video: { data: toBase64(mp4()), mimeType: "video/mp4" },
      poster: { data: JPEG_WITH_GPS_BASE64, mimeType: "image/jpeg" },
      caption: "第一次翻身",
      milestoneKey: "first_roll",
      clientRequestId: crypto.randomUUID(),
    });
    expect(added.isError, JSON.stringify(added.value)).toBe(false);
    expect(added.value.photos[0]).toMatchObject({ media: "video", caption: "第一次翻身", milestoneKey: "first_roll", durationMs: 12_500, uploadedVia: "Test Agent" });
    expect(added.value.photos[0].posterBlobId).toEqual(expect.any(String));
  });
});
