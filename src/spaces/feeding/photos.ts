import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import * as z from "zod/v4";

import { blob, membership } from "../../db/schema";
import { formatSpaceTime, parseSpaceTime } from "../../lib/time";
import { SpaceError } from "../../platform/errors";
import { hasRole } from "../../platform/roles";
import {
  attachBlobs,
  blobInput,
  blobUrl,
  claimBlobs,
  releaseBlobs,
  restoreBlobs,
  type BlobRefTarget,
  type ReadContext,
  type ReadTool,
  type ToolContext,
  type WritePlan,
  type WriteTool,
  withImages,
} from "../../platform/space-type";
import { AGENT_BLOB_MAX_BYTES, BLOB_LIMITS, MAX_RESULT_IMAGES } from "../../platform/blobs";
import { AGENDA_BANDS } from "./guide/agenda";
import { daysBetween, monthAnniversary, monthsOld } from "./guide/age";
import { feedingPhoto } from "./schema";
import { feedingSettings } from "./settings";

export type Photo = typeof feedingPhoto.$inferSelect;

/** Photos and videos one add_photos call may create (the web app uploads up to this many at once). */
export const MAX_PHOTOS_PER_CALL = 20;
const MB = 1024 * 1024;
const MAX_CAPTION = 500;

/** One activity row per upload, however many photos it added. */
export const PHOTO_BATCH_ENTITY = "feeding_photos";
/** Edits and deletes of a single photo. */
export const PHOTO_ENTITY = "feeding_photo";
/** A cover added to a video. Not something undo_last reverts. */
export const POSTER_ENTITY = "feeding_video_poster";

export const photoRef = (photoId: string): BlobRefTarget => ({ type: "feeding.photo", id: photoId });

/** Growth-guide "first time" items a photo can belong to (first_smile, first_roll, ...). */
export const MILESTONE_KEYS: readonly string[] = [
  ...new Set(AGENDA_BANDS.flatMap((band) => band.items).filter((item) => item.cadence === "once" && item.key.startsWith("first_")).map((item) => item.key)),
];

type Media = Photo["media"];

const text = {
  "zh-CN": {
    added: (who: string, photos: number, videos: number) =>
      `${who} 上传了 ${[photos ? `${photos} 张照片` : "", videos ? `${videos} 段视频` : ""].filter(Boolean).join("和 ")}`,
    updated: (who: string, media: Media) => `${who} 修改了一${media === "video" ? "段视频" : "张照片"}`,
    poster: (who: string) => `${who} 给一段视频加了封面`,
    deleted: (who: string, media: Media) => `${who} 删除了一${media === "video" ? "段视频" : "张照片"}`,
    undone: (who: string, what: string) => `${who} 撤销了：${what}`,
  },
  en: {
    added: (who: string, photos: number, videos: number) =>
      `${who} added ${[photos ? `${photos} ${photos === 1 ? "photo" : "photos"}` : "", videos ? `${videos} ${videos === 1 ? "video" : "videos"}` : ""].filter(Boolean).join(" and ")}`,
    updated: (who: string, media: Media) => `${who} edited a ${media}`,
    poster: (who: string) => `${who} added a cover to a video`,
    deleted: (who: string, media: Media) => `${who} deleted a ${media}`,
    undone: (who: string, what: string) => `${who} undid: ${what}`,
  },
};

const t = (ctx: ToolContext) => text[ctx.space.locale];

function parseTakenAt(ctx: ToolContext, value: string): Date {
  const parsed = parseSpaceTime(value, ctx.space.timezone);
  if (!parsed) throw new SpaceError("invalid_input", 'takenAt must be ISO 8601 ("2026-11-23T15:30" in the space time zone, or with an offset).');
  if (parsed.getTime() > ctx.now.getTime() + 5 * 60_000) throw new SpaceError("invalid_input", "takenAt is in the future.");
  return parsed;
}

function milestone(key: string | null | undefined): string | null {
  if (key === undefined || key === null) return null;
  if (!MILESTONE_KEYS.includes(key)) throw new SpaceError("invalid_input", `milestoneKey must be one of ${MILESTONE_KEYS.join(", ")}.`);
  return key;
}

/** The baby's age on the day the photo was taken ("2 months 5 days"), counted from the real birth date. */
function ageAt(ctx: ToolContext, takenAt: Date) {
  const { birthDate } = feedingSettings.parse(ctx.space.settings);
  if (!birthDate) return null;
  const day = formatSpaceTime(takenAt, ctx.space.timezone).slice(0, 10);
  if (day < birthDate) return null;
  const months = monthsOld(birthDate, day);
  return { months, days: daysBetween(monthAnniversary(birthDate, months), day), totalDays: daysBetween(birthDate, day) };
}

/**
 * Same-origin URLs of an album item, for the web app (they need the member's
 * session). A video's thumb and display are its cover image, null without one.
 */
function photoUrls(spaceId: string, photo: Pick<Photo, "media" | "blobId" | "posterBlobId">) {
  if (photo.media === "photo") {
    const display = blobUrl(spaceId, photo.blobId, "display");
    return { thumb: blobUrl(spaceId, photo.blobId, "thumb"), display, video: null, download: `${display}?download=1` };
  }
  const video = blobUrl(spaceId, photo.blobId, "orig");
  const poster = photo.posterBlobId;
  return {
    thumb: poster ? blobUrl(spaceId, poster, "thumb") : null,
    display: poster ? blobUrl(spaceId, poster, "display") : null,
    video,
    download: `${video}?download=1`,
  };
}

/** A photo or video as tools return it: local times, the baby's age then, and the URLs. */
export function presentPhoto(ctx: ToolContext, photo: Photo, uploadedBy?: string | null) {
  return {
    id: photo.id,
    media: photo.media,
    blobId: photo.blobId,
    posterBlobId: photo.posterBlobId,
    durationMs: photo.durationMs,
    takenAt: formatSpaceTime(photo.takenAt, ctx.space.timezone),
    babyAge: ageAt(ctx, photo.takenAt),
    caption: photo.caption,
    milestoneKey: photo.milestoneKey,
    uploadedBy: uploadedBy ?? (photo.createdBy === ctx.actor.userId ? ctx.actor.displayName : null),
    uploadedByYou: photo.createdBy === ctx.actor.userId,
    uploadedVia: photo.createdVia,
    urls: photoUrls(ctx.space.id, photo),
    deleted: photo.deletedAt !== null,
  };
}

/** JSON-safe copy for activity.data, restorable by undo. */
function snapshot(p: Photo) {
  return { ...p, takenAt: p.takenAt.getTime(), recordedAt: p.recordedAt.getTime(), updatedAt: p.updatedAt?.getTime() ?? null, deletedAt: p.deletedAt?.getTime() ?? null };
}
type PhotoSnapshot = ReturnType<typeof snapshot>;

function fromSnapshot(s: PhotoSnapshot): Photo {
  return {
    ...s,
    takenAt: new Date(s.takenAt),
    recordedAt: new Date(s.recordedAt),
    updatedAt: s.updatedAt === null ? null : new Date(s.updatedAt),
    deletedAt: s.deletedAt === null ? null : new Date(s.deletedAt),
  };
}

const COLUMNS =
  "id, space_id, blob_id, media, poster_blob_id, duration_ms, taken_at, caption, milestone_key, created_by, created_via, recorded_at, updated_at, deleted_at";

function insertPhoto(ctx: ToolContext, p: Photo): D1PreparedStatement {
  return ctx.env.DB.prepare(`INSERT INTO feeding_photo (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
    p.id, p.spaceId, p.blobId, p.media, p.posterBlobId, p.durationMs, p.takenAt.getTime(), p.caption, p.milestoneKey, p.createdBy, p.createdVia,
    p.recordedAt.getTime(), p.updatedAt?.getTime() ?? null, p.deletedAt?.getTime() ?? null,
  );
}

/** Overwrites the editable columns, scoped to the space. */
function writePhoto(ctx: ToolContext, p: Photo): D1PreparedStatement {
  return ctx.env.DB.prepare(
    "UPDATE feeding_photo SET taken_at = ?, caption = ?, milestone_key = ?, updated_at = ?, deleted_at = ? WHERE id = ? AND space_id = ?",
  ).bind(p.takenAt.getTime(), p.caption, p.milestoneKey, p.updatedAt?.getTime() ?? null, p.deletedAt?.getTime() ?? null, p.id, p.spaceId);
}

async function loadPhoto(ctx: ToolContext, id: string): Promise<Photo> {
  const row = await ctx.db.select().from(feedingPhoto).where(and(eq(feedingPhoto.id, id), eq(feedingPhoto.spaceId, ctx.space.id))).get();
  if (!row) throw new SpaceError("not_found", "Photo or video not found in this space.");
  return row;
}

function assertCanEdit(ctx: ToolContext, photo: Photo) {
  if (photo.createdBy !== ctx.actor.userId && !hasRole(ctx.actor.role, "admin")) {
    throw new SpaceError("forbidden", "Only admins and the owner can change photos and videos someone else added.");
  }
}

type NewPhoto = {
  blobId: string;
  posterBlobId?: string | undefined;
  caption?: string | undefined;
  takenAt?: string | undefined;
  milestoneKey?: string | undefined;
};

/** Claims the uploaded files (and videos' cover images) and writes one album row per file, under one activity. */
async function addPlan(ctx: ToolContext, items: NewPhoto[]): Promise<WritePlan> {
  const posterIds = items.flatMap((i) => (i.posterBlobId ? [i.posterBlobId] : []));
  if (new Set([...items.map((i) => i.blobId), ...posterIds]).size !== items.length + posterIds.length) {
    throw new SpaceError("invalid_input", "The same file is listed twice.");
  }
  const views = await claimBlobs(ctx, items.map((i) => i.blobId), { kinds: ["image", "video"], max: MAX_PHOTOS_PER_CALL });
  await claimBlobs(ctx, posterIds, { kinds: ["image"], max: MAX_PHOTOS_PER_CALL });
  const photos = items.map((item, i): Photo => {
    const view = views[i]!;
    const media: Media = view.kind === "video" ? "video" : "photo";
    if (item.posterBlobId && media !== "video") throw new SpaceError("invalid_input", `File ${item.blobId} is a photo; only videos take a posterBlobId.`);
    const recorded = view.takenAt;
    return {
      id: crypto.randomUUID(),
      spaceId: ctx.space.id,
      blobId: item.blobId,
      media,
      posterBlobId: item.posterBlobId ?? null,
      durationMs: media === "video" ? view.durationMs : null,
      takenAt: item.takenAt !== undefined ? parseTakenAt(ctx, item.takenAt) : recorded ? new Date(recorded) : ctx.now,
      caption: item.caption || null,
      milestoneKey: milestone(item.milestoneKey),
      createdBy: ctx.actor.userId,
      createdVia: ctx.actor.via,
      recordedAt: ctx.now,
      updatedAt: null,
      deletedAt: null,
    };
  });
  const batchId = crypto.randomUUID();
  const videos = photos.filter((p) => p.media === "video").length;
  // The push shows the first photo (or video cover) and opens the album.
  const pushImage = photos.map((p) => (p.media === "photo" ? p.blobId : p.posterBlobId)).find(Boolean);
  return {
    statements: photos.flatMap((p) => [insertPhoto(ctx, p), ...attachBlobs(ctx, p.posterBlobId ? [p.blobId, p.posterBlobId] : [p.blobId], photoRef(p.id))]),
    result: { photos: photos.map((p) => presentPhoto(ctx, p)) },
    activity: {
      entityType: PHOTO_BATCH_ENTITY,
      entityId: batchId,
      action: "create",
      summary: t(ctx).added(ctx.actor.displayName, photos.length - videos, videos),
      data: {
        after: { photoIds: photos.map((p) => p.id) },
        push: { ...(pushImage ? { imageBlobId: pushImage } : {}), path: `/spaces/${ctx.space.id}/album` },
      },
      notify: true,
    },
  };
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

const caption = z.string().trim().max(MAX_CAPTION).optional().describe("What is in the photo or video, in the user's words");
const takenAt = z
  .string()
  .optional()
  .describe('When it was taken. ISO 8601: local "2026-11-23T15:30" in the space time zone, or with an offset. Defaults to the time recorded in the file, else now.');
const milestoneKey = z.string().optional().describe(`A growth-guide first time this photo or video shows: ${MILESTONE_KEYS.join(", ")}`);

const addPhotoShape = { photo: blobInput({ kinds: ["image"] }), caption, takenAt, milestoneKey };

const addPhoto: WriteTool<typeof addPhotoShape> = {
  kind: "write",
  name: "add_photo",
  title: "Add a photo to the album",
  description:
    "Add one small photo (JPEG, PNG, WebP or HEIC, at most 5 MB) to the family album, sent inline as base64. Most chat apps cannot pass a photo the user sent in chat as a tool argument: if you do not have the image bytes, give the user the album's upload page instead. The server shrinks the photo and removes its location data.",
  minRole: "member",
  input: addPhotoShape,
  async plan(ctx, input) {
    return addPlan(ctx, [{ blobId: input.photo, caption: input.caption, takenAt: input.takenAt, milestoneKey: input.milestoneKey }]);
  },
};

const addVideoShape = {
  video: blobInput({ kinds: ["video"] }),
  poster: blobInput({ kinds: ["image"] }).optional().describe("A frame of the video to show as its cover, passed inline. Without one the album shows a plain tile."),
  caption,
  takenAt,
  milestoneKey,
};

const addVideo: WriteTool<typeof addVideoShape> = {
  kind: "write",
  name: "add_video",
  title: "Add a video to the album",
  description: `Add one short video (MP4, MOV or WebM, at most ${AGENT_BLOB_MAX_BYTES / MB} MB) to the family album, sent inline as base64, optionally with a cover image. Most chat apps cannot pass a video the user sent in chat as a tool argument: give the user the album's upload page instead (get_upload_page), which takes videos up to ${BLOB_LIMITS.videoBytes / MB} MB.`,
  minRole: "member",
  input: addVideoShape,
  async plan(ctx, input) {
    return addPlan(ctx, [{ blobId: input.video, posterBlobId: input.poster, caption: input.caption, takenAt: input.takenAt, milestoneKey: input.milestoneKey }]);
  },
};

const addPhotosShape = {
  photos: z
    .array(
      z.strictObject({
        blobId: z.string().describe("Id returned by the upload (POST /api/spaces/:id/blobs, or .../blobs/uploads/:id/complete for a video in parts)"),
        posterBlobId: z.string().optional().describe("For a video: an uploaded image to show as its cover"),
        caption,
        takenAt,
        milestoneKey,
      }),
    )
    .min(1)
    .max(MAX_PHOTOS_PER_CALL),
};

const addPhotos: WriteTool<typeof addPhotosShape> = {
  kind: "write",
  name: "add_photos",
  title: "Add uploaded photos and videos to the album",
  description: `Turn up to ${MAX_PHOTOS_PER_CALL} files the caller already uploaded (the web app's upload), photos or videos, into album items, as one change in the activity feed.`,
  minRole: "member",
  input: addPhotosShape,
  async plan(ctx, input) {
    return addPlan(ctx, input.photos);
  },
};

const updatePhotoShape = {
  photoId: z.string(),
  caption: z.string().trim().max(MAX_CAPTION).nullable().optional(),
  takenAt: z.string().optional(),
  milestoneKey: z.string().nullable().optional(),
};

const updatePhoto: WriteTool<typeof updatePhotoShape> = {
  kind: "write",
  name: "update_photo",
  title: "Edit a photo or video",
  description:
    "Change the caption, date or milestone of an album photo or video (photoId is the id list_photos returns for either). Your own need member; someone else's need admin. Pass null to clear caption or milestoneKey.",
  minRole: "member",
  input: updatePhotoShape,
  async plan(ctx, input) {
    const before = await loadPhoto(ctx, input.photoId);
    if (before.deletedAt) throw new SpaceError("conflict", `That ${before.media} was deleted.`);
    assertCanEdit(ctx, before);
    const after: Photo = { ...before, updatedAt: ctx.now };
    if (input.caption !== undefined) after.caption = input.caption || null;
    if (input.takenAt !== undefined) after.takenAt = parseTakenAt(ctx, input.takenAt);
    if (input.milestoneKey !== undefined) after.milestoneKey = milestone(input.milestoneKey);
    return {
      statements: [writePhoto(ctx, after)],
      result: { photo: presentPhoto(ctx, after) },
      activity: {
        entityType: PHOTO_ENTITY,
        entityId: before.id,
        action: "update",
        summary: t(ctx).updated(ctx.actor.displayName, before.media),
        data: { before: snapshot(before), after: snapshot(after) },
      },
    };
  },
};

const deletePhoto: WriteTool<{ photoId: z.ZodString }> = {
  kind: "write",
  name: "delete_photo",
  title: "Delete a photo or video",
  description:
    "Remove a photo or video from the album. undo_last restores it for 30 days; after that the file is gone. Your own need member; someone else's need admin.",
  minRole: "member",
  destructive: true,
  input: { photoId: z.string() },
  async plan(ctx, input) {
    const before = await loadPhoto(ctx, input.photoId);
    if (before.deletedAt) throw new SpaceError("conflict", `That ${before.media} is already deleted.`);
    assertCanEdit(ctx, before);
    const after: Photo = { ...before, deletedAt: ctx.now };
    return {
      statements: [writePhoto(ctx, after), ...releaseBlobs(ctx, photoRef(before.id))],
      result: { deleted: presentPhoto(ctx, after) },
      activity: {
        entityType: PHOTO_ENTITY,
        entityId: before.id,
        action: "delete",
        summary: t(ctx).deleted(ctx.actor.displayName, before.media),
        data: { before: snapshot(before), after: snapshot(after) },
      },
    };
  },
};

const setVideoPosterShape = {
  photoId: z.string().describe("A video's id from list_photos"),
  posterBlobId: z.string().optional().describe("An uploaded image (the web app's upload)"),
  poster: blobInput({ kinds: ["image"] }).optional().describe("Or the image passed inline"),
};

const setVideoPoster: WriteTool<typeof setVideoPosterShape> = {
  kind: "write",
  name: "set_video_poster",
  title: "Set a video's cover",
  description:
    "Give an album video the image its tile, the home page and get_photo show. Any member may add one to a video without a cover (the album does it by itself when a video without one is played); replacing a cover needs the uploader or an admin. Pass posterBlobId or poster.",
  minRole: "member",
  input: setVideoPosterShape,
  async plan(ctx, input) {
    const posterId = input.posterBlobId ?? input.poster;
    if (!posterId || (input.posterBlobId && input.poster)) throw new SpaceError("invalid_input", "Pass posterBlobId or poster, not both.");
    const before = await loadPhoto(ctx, input.photoId);
    if (before.media !== "video") throw new SpaceError("invalid_input", "That is a photo; only videos have a cover.");
    if (before.deletedAt) throw new SpaceError("conflict", "That video was deleted.");
    if (before.posterBlobId) assertCanEdit(ctx, before);
    await claimBlobs(ctx, [posterId], { kinds: ["image"], max: 1 });
    const after: Photo = { ...before, posterBlobId: posterId, updatedAt: ctx.now };
    const statements = [
      ctx.env.DB.prepare("UPDATE feeding_photo SET poster_blob_id = ?, updated_at = ? WHERE id = ? AND space_id = ?").bind(posterId, ctx.now.getTime(), before.id, ctx.space.id),
      ...attachBlobs(ctx, [posterId], photoRef(before.id)),
    ];
    // The old cover is let go on its own; the video stays attached.
    if (before.posterBlobId) {
      statements.push(
        ctx.env.DB.prepare("UPDATE blob_ref SET released_at = ? WHERE blob_id = ? AND space_id = ? AND released_at IS NULL").bind(ctx.now.getTime(), before.posterBlobId, ctx.space.id),
      );
    }
    return {
      statements,
      result: { photo: presentPhoto(ctx, after) },
      activity: {
        entityType: POSTER_ENTITY,
        entityId: before.id,
        action: "update",
        summary: t(ctx).poster(ctx.actor.displayName),
        data: { before: { posterBlobId: before.posterBlobId }, after: { posterBlobId: posterId } },
      },
    };
  },
};

export const photoWriteTools = [addPhoto, addVideo, addPhotos, updatePhoto, deletePhoto, setVideoPoster];

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** Cursor for the next page: the last photo's time and id, newest-first order. */
const encodeCursor = (p: Photo) => `${p.takenAt.getTime()}_${p.id}`;
function decodeCursor(cursor: string) {
  const match = /^(\d+)_([\w-]+)$/.exec(cursor);
  if (!match) throw new SpaceError("invalid_input", "cursor is not one list_photos returned.");
  return { at: new Date(Number(match[1])), id: match[2]! };
}

function boundary(ctx: ToolContext, value: string, field: string): Date {
  const parsed = parseSpaceTime(value.length === 10 ? `${value}T00:00` : value, ctx.space.timezone);
  if (!parsed) throw new SpaceError("invalid_input", `${field} must be a date (YYYY-MM-DD) or ISO 8601 time.`);
  return parsed;
}

const listPhotosShape = {
  from: z.string().optional().describe("Earliest takenAt, inclusive: YYYY-MM-DD or local ISO time"),
  to: z.string().optional().describe("Latest takenAt, exclusive: YYYY-MM-DD or local ISO time"),
  milestoneKey: z.string().optional().describe(`Only photos of this first time: ${MILESTONE_KEYS.join(", ")}`),
  media: z.enum(["photo", "video"]).optional().describe("Only photos, or only videos. Default both."),
  limit: z.number().int().min(1).max(100).default(30),
  cursor: z.string().optional().describe("nextCursor from the previous page"),
};

const listPhotos: ReadTool<typeof listPhotosShape> = {
  kind: "read",
  name: "list_photos",
  title: "List album photos and videos",
  description:
    "Album photos and videos newest first (by when they were taken), with media (photo or video), caption, milestone, who added them, the baby's age then and a video's length. Metadata only, no images. Filter by date range, milestoneKey or media; page with nextCursor.",
  minRole: "viewer",
  input: listPhotosShape,
  async run(ctx, input) {
    const conditions = [eq(feedingPhoto.spaceId, ctx.space.id), isNull(feedingPhoto.deletedAt)];
    if (input.from) conditions.push(gte(feedingPhoto.takenAt, boundary(ctx, input.from, "from")));
    if (input.to) conditions.push(lt(feedingPhoto.takenAt, boundary(ctx, input.to, "to")));
    if (input.milestoneKey) conditions.push(eq(feedingPhoto.milestoneKey, milestone(input.milestoneKey)!));
    if (input.media) conditions.push(eq(feedingPhoto.media, input.media));
    if (input.cursor) {
      const { at, id } = decodeCursor(input.cursor);
      conditions.push(or(lt(feedingPhoto.takenAt, at), and(eq(feedingPhoto.takenAt, at), lt(feedingPhoto.id, id)))!);
    }
    const rows = await ctx.db
      .select({ photo: feedingPhoto, uploadedBy: membership.displayName })
      .from(feedingPhoto)
      .leftJoin(membership, and(eq(membership.spaceId, feedingPhoto.spaceId), eq(membership.userId, feedingPhoto.createdBy)))
      .where(and(...conditions))
      .orderBy(desc(feedingPhoto.takenAt), desc(feedingPhoto.id))
      .limit(input.limit + 1);
    const page = rows.slice(0, input.limit);
    return {
      photos: page.map((r) => presentPhoto(ctx, r.photo, r.uploadedBy ?? "former member")),
      nextCursor: rows.length > input.limit ? encodeCursor(page[page.length - 1]!.photo) : null,
      milestoneKeys: MILESTONE_KEYS,
    };
  },
};

const getPhotoShape = {
  photoIds: z.array(z.string()).min(1).max(MAX_RESULT_IMAGES).describe(`Ids from list_photos (photos or videos), at most ${MAX_RESULT_IMAGES}`),
};

const getPhoto: ReadTool<typeof getPhotoShape> = {
  kind: "read",
  name: "get_photo",
  title: "Look at album photos",
  description: `Returns up to ${MAX_RESULT_IMAGES} album photos as images (display size) with the same metadata as list_photos. A video comes as its cover image, if it has one; the video itself plays in the album. Use it when the user wants to see a photo or asks what is in one.`,
  minRole: "viewer",
  input: getPhotoShape,
  async run(ctx, input) {
    const ids = [...new Set(input.photoIds)];
    const rows = await ctx.db
      .select({ photo: feedingPhoto, uploadedBy: membership.displayName })
      .from(feedingPhoto)
      .leftJoin(membership, and(eq(membership.spaceId, feedingPhoto.spaceId), eq(membership.userId, feedingPhoto.createdBy)))
      .where(and(eq(feedingPhoto.spaceId, ctx.space.id), isNull(feedingPhoto.deletedAt), inArray(feedingPhoto.id, ids)));
    const byId = new Map(rows.map((r) => [r.photo.id, r]));
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length) throw new SpaceError("not_found", `Photo or video not found in this space: ${missing.join(", ")}.`);
    const found = ids.map((id) => byId.get(id)!);
    const image = (p: Photo) => (p.media === "photo" ? p.blobId : p.posterBlobId);
    return withImages(
      { photos: found.map((r) => presentPhoto(ctx, r.photo, r.uploadedBy ?? "former member")) },
      found.flatMap((r) => (image(r.photo) ? [{ blobId: image(r.photo)!, variant: "display" as const }] : [])),
    );
  },
};

const getUploadPage: ReadTool<Record<string, never>> = {
  kind: "read",
  name: "get_upload_page",
  title: "Link to upload photos and videos",
  description:
    "A link to the album's upload page. Give it to the user when they want to add photos or videos from their phone or computer, or when a file is too large to pass to add_photo or add_video. They pick them there; every family member sees them in the album.",
  minRole: "member",
  input: {},
  async run(ctx) {
    const url = new URL(`/spaces/${ctx.space.id}/album?upload=1`, ctx.env.APP_URL).toString();
    return { url, maxPhotosPerUpload: MAX_PHOTOS_PER_CALL, maxVideoMB: BLOB_LIMITS.videoBytes / MB };
  },
};

export const photoReadTools = [listPhotos, getPhoto, getUploadPage];

// ---------------------------------------------------------------------------
// Used by the to-dos and summarize
// ---------------------------------------------------------------------------

/** Photos shown on a first-time to-do (newest first). */
export const PHOTOS_PER_MILESTONE = 3;

/** Album photos linked to each of `keys`, newest first, at most PHOTOS_PER_MILESTONE per key. */
export async function milestonePhotos(ctx: ReadContext, keys: string[]) {
  const wanted = keys.filter((k) => MILESTONE_KEYS.includes(k));
  const byKey = new Map<string, { id: string; media: Media; takenAt: string; thumb: string | null }[]>();
  if (!wanted.length) return byKey;
  const rows = await ctx.db
    .select({
      id: feedingPhoto.id,
      blobId: feedingPhoto.blobId,
      media: feedingPhoto.media,
      posterBlobId: feedingPhoto.posterBlobId,
      takenAt: feedingPhoto.takenAt,
      key: feedingPhoto.milestoneKey,
    })
    .from(feedingPhoto)
    .where(and(eq(feedingPhoto.spaceId, ctx.space.id), isNull(feedingPhoto.deletedAt), inArray(feedingPhoto.milestoneKey, wanted)))
    .orderBy(desc(feedingPhoto.takenAt), desc(feedingPhoto.id));
  for (const r of rows) {
    const list = byKey.get(r.key!) ?? [];
    if (list.length < PHOTOS_PER_MILESTONE) {
      list.push({ id: r.id, media: r.media, takenAt: formatSpaceTime(r.takenAt, ctx.space.timezone), thumb: photoUrls(ctx.space.id, r).thumb });
    }
    byKey.set(r.key!, list);
  }
  return byKey;
}

/** For summarize: photos and videos added to the album in the last 7 days, with the newest ids for get_photo. */
export async function recentPhotos(ctx: ReadContext & { now: Date }) {
  const since = new Date(ctx.now.getTime() - 7 * 24 * 3_600_000);
  const rows = await ctx.db
    .select({ id: feedingPhoto.id, media: feedingPhoto.media, takenAt: feedingPhoto.takenAt, caption: feedingPhoto.caption, milestoneKey: feedingPhoto.milestoneKey })
    .from(feedingPhoto)
    .where(and(eq(feedingPhoto.spaceId, ctx.space.id), isNull(feedingPhoto.deletedAt), gte(feedingPhoto.recordedAt, since)))
    .orderBy(desc(feedingPhoto.recordedAt), desc(feedingPhoto.takenAt));
  return {
    addedLast7Days: rows.length,
    newest: rows.slice(0, MAX_RESULT_IMAGES).map((r) => ({ ...r, takenAt: formatSpaceTime(r.takenAt, ctx.space.timezone) })),
  };
}

// ---------------------------------------------------------------------------
// Undo (called by undo_last)
// ---------------------------------------------------------------------------

type UndoTarget = { seq: number; action: string; entityType: string; entityId: string; summary: string; data: string };

/** Reverts one album change: an upload is deleted again, a delete or edit is put back. */
export async function undoPhotoChange(ctx: ToolContext, target: UndoTarget): Promise<WritePlan> {
  const summary = t(ctx).undone(ctx.actor.displayName, target.summary);

  if (target.entityType === PHOTO_BATCH_ENTITY) {
    const { after } = JSON.parse(target.data) as { after?: { photoIds?: string[] } };
    const photoIds = after?.photoIds ?? [];
    return {
      statements: [
        ctx.env.DB.prepare(
          "UPDATE feeding_photo SET deleted_at = ?, updated_at = ? WHERE space_id = ? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))",
        ).bind(ctx.now.getTime(), ctx.now.getTime(), ctx.space.id, JSON.stringify(photoIds)),
        ...photoIds.flatMap((id) => releaseBlobs(ctx, photoRef(id))),
      ],
      result: { undid: target.summary, removed: photoIds.length },
      activity: { entityType: PHOTO_BATCH_ENTITY, entityId: target.entityId, action: "undo", summary, data: { undoesSeq: target.seq, after: { photoIds } } },
    };
  }

  const current = await loadPhoto(ctx, target.entityId);
  const { before } = JSON.parse(target.data) as { before?: PhotoSnapshot };
  if (!before) throw new SpaceError("nothing_to_undo", "That change cannot be undone.");
  assertCanEdit(ctx, current);
  const restored: Photo = { ...fromSnapshot(before), updatedAt: ctx.now };
  // Undoing an edit never brings back a photo deleted since.
  if (target.action !== "delete") restored.deletedAt = current.deletedAt;
  const statements = [writePhoto(ctx, restored)];
  if (target.action === "delete") {
    const file = await ctx.db
      .select({ id: blob.id })
      .from(blob)
      .where(and(eq(blob.id, current.blobId), eq(blob.spaceId, ctx.space.id), isNotNull(blob.readyAt)))
      .get();
    if (!file) throw new SpaceError("nothing_to_undo", `That ${current.media} was deleted too long ago; its file is gone.`);
    statements.push(...restoreBlobs(ctx, photoRef(current.id)));
  }
  return {
    statements,
    result: { undid: target.summary, photo: presentPhoto(ctx, restored) },
    activity: { entityType: PHOTO_ENTITY, entityId: current.id, action: "undo", summary, data: { before: snapshot(current), after: snapshot(restored), undoesSeq: target.seq } },
  };
}

/** Rows the album keeps for a space; the platform removes the files. */
export function deletePhotoRows(env: { DB: D1Database }, spaceId: string): D1PreparedStatement {
  return env.DB.prepare("DELETE FROM feeding_photo WHERE space_id = ?").bind(spaceId);
}
