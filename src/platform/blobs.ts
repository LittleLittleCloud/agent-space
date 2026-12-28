import { and, asc, count, eq, gt, inArray, isNotNull, isNull, sum } from "drizzle-orm";
import exifr from "exifr";
import * as z from "zod/v4";

import { createDb } from "../db/client";
import { blob, type BlobKind, blobRef } from "../db/schema";
import type { Env } from "../env";
import { concatBytes } from "../lib/crypto";
import { parseSpaceTime } from "../lib/time";
import { SpaceError } from "./errors";
import { checkFiles } from "./plans";
import { recordMeters } from "./meter";
import { hasRole } from "./roles";
import type { Actor, SpaceRecord, SpaceTool, ToolContext } from "./space-type";

/**
 * Platform file storage. A blob is an immutable file in a space: uploaded
 * first (staged), then used by a record through a write tool (attached), and
 * released when that record is soft-deleted. The cron sweep deletes staged
 * blobs nobody used, released ones after 30 days, and every file of a deleted
 * space.
 *
 * Invariant: every R2 object has a `blob` row. Rows are written before their
 * objects and deleted after them, so a failure leaves at worst a row whose
 * objects are missing, which the sweep cleans up.
 */

type Bytes = Uint8Array<ArrayBuffer>;

const MB = 1024 * 1024;
const HOUR = 60 * 60 * 1000;

export const BLOB_LIMITS = {
  imageBytes: 20 * MB,
  audioBytes: 10 * MB,
  documentBytes: 10 * MB,
  /** A video uploaded in parts (startVideoUpload). */
  videoBytes: 500 * MB,
  /** A video sent in one request or inline by an agent; larger ones go in parts. */
  wholeVideoBytes: 20 * MB,
  /** Size of every part but the last. R2 wants at least 5 MB; a Worker reads each part into memory. */
  videoPartBytes: 16 * MB,
  /** Sum of stored variants per space. */
  spaceQuotaBytes: 5 * 1024 * MB,
  /** Per user, across spaces. */
  uploadsPerHour: 200,
  /** Re-uploading the same bytes within this window returns the earlier blob. */
  dedupWindowMs: 24 * HOUR,
  stagedTtlMs: 24 * HOUR,
  releasedTtlMs: 30 * 24 * HOUR,
};

/** Long edge in pixels of each stored image variant. Both are WebP. */
export const IMAGE_VARIANTS = { thumb: 400, display: 1600 } as const;

export type BlobVariant = keyof typeof IMAGE_VARIANTS | "orig";
/** What a read may ask for: see findReadableBlob for "full". */
export type ReadableVariant = BlobVariant | "full";

export function variantsOf(kind: BlobKind): BlobVariant[] {
  return kind === "image" ? ["thumb", "display"] : ["orig"];
}

export const blobKey = (spaceId: string, blobId: string, variant: BlobVariant) => `spaces/${spaceId}/${blobId}/${variant}`;
const spacePrefix = (spaceId: string) => `spaces/${spaceId}/`;

/** Same-origin read URL of one variant; the route checks membership. */
export const blobUrl = (spaceId: string, blobId: string, variant: ReadableVariant) => `/api/spaces/${spaceId}/blobs/${blobId}/${variant}`;

/** What clients see of a blob. URLs are same-origin paths that check membership. */
export type BlobView = {
  blobId: string;
  kind: BlobKind;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  takenAt: string | null;
  urls: Partial<Record<BlobVariant, string>>;
};

type BlobRow = typeof blob.$inferSelect;

function toView(row: BlobRow): BlobView {
  return {
    blobId: row.id,
    kind: row.kind,
    mime: row.mime,
    bytes: row.bytes,
    width: row.width,
    height: row.height,
    durationMs: row.durationMs,
    takenAt: row.takenAt?.toISOString() ?? null,
    urls: Object.fromEntries(variantsOf(row.kind).map((v) => [v, blobUrl(row.spaceId, row.id, v)])),
  };
}

// ---------------------------------------------------------------------------
// Content sniffing: the bytes decide the type, never the client's header.
// ---------------------------------------------------------------------------

const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);
const MP4_AUDIO_BRANDS = new Set(["M4A ", "M4B ", "M4P ", "F4A "]);
/** Brands only video files carry. */
const MP4_VIDEO_BRANDS = new Set(["qt  ", "M4V ", "M4VP", "M4VH", "avc1", "3gp4", "3gp5", "3gp6", "3g2a", "F4V "]);
/** Brands any ISO media file may carry: the tracks decide. */
const MP4_GENERIC_BRANDS = new Set(["mp41", "mp42", "isom", "iso2", "iso4", "iso5", "iso6", "dash", "mmp4", "MSNV"]);

const asciiAt = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));

function indexOfAscii(bytes: Uint8Array, text: string, from = 0): number {
  const first = text.charCodeAt(0);
  outer: for (let i = bytes.indexOf(first, from); i !== -1 && i + text.length <= bytes.length; i = bytes.indexOf(first, i + 1)) {
    for (let j = 1; j < text.length; j++) if (bytes[i + j] !== text.charCodeAt(j)) continue outer;
    return i;
  }
  return -1;
}

/** Handler types of the tracks found in these bytes ("vide", "soun"), from each hdlr box. */
function mp4Handlers(bytes: Uint8Array): Set<string> {
  const found = new Set<string>();
  for (let i = indexOfAscii(bytes, "hdlr"); i !== -1 && i + 16 <= bytes.length; i = indexOfAscii(bytes, "hdlr", i + 4)) found.add(asciiAt(bytes, i + 12, i + 16));
  return found;
}

/** A WebM file with a video track: its codec ids are plain text in the header. */
const webmHasVideo = (bytes: Uint8Array) => ["V_VP8", "V_VP9", "V_AV1", "V_MPEG4"].some((codec) => indexOfAscii(bytes.subarray(0, 4 * MB), codec) !== -1);

function ftypBrands(bytes: Uint8Array): string[] | null {
  if (bytes.length < 12 || asciiAt(bytes, 4, 8) !== "ftyp") return null;
  const boxSize = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
  const end = Math.min(boxSize, bytes.length, 256);
  const brands = [asciiAt(bytes, 8, 12)];
  for (let o = 16; o + 4 <= end; o += 4) brands.push(asciiAt(bytes, o, o + 4));
  return brands;
}

/** MIME type of an MP4 or QuickTime file. */
const mp4Mime = (brands: string[]) => (brands[0] === "qt  " ? "video/quicktime" : "video/mp4");

/**
 * The type of a whole file. An MP4 with only generic brands is a video when it
 * has a video track, else audio; a WebM likewise by its codecs.
 */
export function sniff(bytes: Uint8Array): { kind: BlobKind; mime: string } | null {
  const ascii = (from: number, to: number) => asciiAt(bytes, from, to);
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (bytes.length < 12) return null;
  if (starts(0xff, 0xd8, 0xff)) return { kind: "image", mime: "image/jpeg" };
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { kind: "image", mime: "image/png" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { kind: "image", mime: "image/webp" };
  const brands = ftypBrands(bytes);
  if (brands) {
    if (brands.some((b) => HEIC_BRANDS.has(b))) return { kind: "image", mime: "image/heic" };
    if (brands.some((b) => MP4_AUDIO_BRANDS.has(b))) return { kind: "audio", mime: "audio/mp4" };
    const video = { kind: "video" as const, mime: mp4Mime(brands) };
    if (brands.some((b) => MP4_VIDEO_BRANDS.has(b))) return video;
    if (brands.some((b) => MP4_GENERIC_BRANDS.has(b))) return mp4Handlers(bytes).has("vide") ? video : { kind: "audio", mime: "audio/mp4" };
    return null;
  }
  if (ascii(0, 3) === "ID3" || (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)) return { kind: "audio", mime: "audio/mpeg" };
  if (starts(0x1a, 0x45, 0xdf, 0xa3)) return webmHasVideo(bytes) ? { kind: "video", mime: "video/webm" } : { kind: "audio", mime: "audio/webm" };
  if (ascii(0, 4) === "OggS") return { kind: "audio", mime: "audio/ogg" };
  if (ascii(0, 5) === "%PDF-") return { kind: "document", mime: "application/pdf" };
  return null;
}

/**
 * The start of a video uploaded in parts: an MP4/QuickTime or WebM container
 * that is not an image or audio-only by its brands. Whether an MP4 has a video
 * track is checked once the whole file is in (its index may be at the end).
 */
export function sniffVideoStart(head: Uint8Array): { mime: string; container: "mp4" | "webm" } | null {
  const brands = ftypBrands(head);
  if (brands) {
    if (brands.some((b) => HEIC_BRANDS.has(b) || MP4_AUDIO_BRANDS.has(b))) return null;
    if (!brands.some((b) => MP4_VIDEO_BRANDS.has(b) || MP4_GENERIC_BRANDS.has(b))) return null;
    return { mime: mp4Mime(brands), container: "mp4" };
  }
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3 && webmHasVideo(head)) return { mime: "video/webm", container: "webm" };
  return null;
}

// ---------------------------------------------------------------------------
// Video metadata: size, length and creation time from an MP4/QuickTime index
// ---------------------------------------------------------------------------

/** Reads `length` bytes at `offset` (fewer at the end of the file). */
type ReadAt = (offset: number, length: number) => Promise<Uint8Array>;

export type VideoInfo = { hasVideo: boolean; width: number | null; height: number | null; durationMs: number | null; takenAt: Date | null };

/** The moov box (the index) is read whole; a bigger one is not worth reading for display metadata. */
const MAX_MOOV_BYTES = 16 * MB;
/** Seconds from 1904-01-01 (QuickTime's epoch) to 1970-01-01. */
const QT_EPOCH_OFFSET_S = 2_082_844_800;

type Box = { type: string; start: number; end: number };

/** The boxes directly inside bytes[from, to). */
function boxesIn(bytes: Uint8Array, from: number, to: number): Box[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const boxes: Box[] = [];
  for (let o = from; o + 8 <= to; ) {
    let size = dv.getUint32(o);
    let header = 8;
    if (size === 1) {
      if (o + 16 > to) break;
      size = Number(dv.getBigUint64(o + 8));
      header = 16;
    } else if (size === 0) size = to - o;
    if (size < header || o + size > to) break;
    boxes.push({ type: asciiAt(bytes, o + 4, o + 8), start: o + header, end: o + size });
    o += size;
  }
  return boxes;
}

/** Parses the moov box: the movie's length and creation time, and the first video track's display size. */
function parseMoov(moov: Uint8Array, header: number, now: Date): VideoInfo {
  const dv = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
  const top = boxesIn(moov, header, moov.length);
  const child = (box: Box, type: string) => boxesIn(moov, box.start, box.end).find((b) => b.type === type);
  const info: VideoInfo = { hasVideo: false, width: null, height: null, durationMs: null, takenAt: null };

  const mvhd = top.find((b) => b.type === "mvhd");
  if (mvhd && mvhd.end - mvhd.start >= 32) {
    const v1 = moov[mvhd.start] === 1;
    const created = v1 ? Number(dv.getBigUint64(mvhd.start + 4)) : dv.getUint32(mvhd.start + 4);
    const timescale = dv.getUint32(mvhd.start + (v1 ? 20 : 12));
    const duration = v1 ? Number(dv.getBigUint64(mvhd.start + 24)) : dv.getUint32(mvhd.start + 16);
    if (timescale > 0 && duration > 0) info.durationMs = Math.round((duration / timescale) * 1000);
    // QuickTime stores UTC. Cameras without a clock write 0 or a date in 1904/1970.
    const takenAt = new Date((created - QT_EPOCH_OFFSET_S) * 1000);
    if (takenAt.getUTCFullYear() >= 2000 && takenAt.getTime() <= now.getTime() + 24 * HOUR) info.takenAt = takenAt;
  }

  for (const trak of top.filter((b) => b.type === "trak")) {
    const mdia = child(trak, "mdia");
    const hdlr = mdia && child(mdia, "hdlr");
    if (!hdlr || hdlr.end - hdlr.start < 12 || asciiAt(moov, hdlr.start + 8, hdlr.start + 12) !== "vide") continue;
    info.hasVideo = true;
    const tkhd = child(trak, "tkhd");
    if (tkhd) {
      const v1 = moov[tkhd.start] === 1;
      const matrix = tkhd.start + (v1 ? 52 : 40);
      const size = matrix + 36;
      if (size + 8 <= tkhd.end) {
        const width = Math.round(dv.getUint32(size) / 65536);
        const height = Math.round(dv.getUint32(size + 4) / 65536);
        // A phone held upright records landscape frames and a 90° rotation in the matrix.
        const rotated = dv.getInt32(matrix) === 0 && dv.getInt32(matrix + 16) === 0;
        if (width && height) [info.width, info.height] = rotated ? [height, width] : [width, height];
      }
    }
    break;
  }
  return info;
}

/** Finds and parses the index of an MP4/QuickTime file of `size` bytes, wherever it is. Null when there is none to read. */
export async function readMp4Info(read: ReadAt, size: number, now = new Date()): Promise<VideoInfo | null> {
  let offset = 0;
  for (let boxes = 0; offset + 8 <= size && boxes < 64; boxes++) {
    const head = await read(offset, 16);
    if (head.length < 8) return null;
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const small = dv.getUint32(0);
    const boxSize = small === 1 ? (head.length >= 16 ? Number(dv.getBigUint64(8)) : 0) : small === 0 ? size - offset : small;
    if (boxSize < 8) return null;
    if (asciiAt(head, 4, 8) === "moov") {
      if (boxSize > MAX_MOOV_BYTES) return null;
      const moov = await read(offset, boxSize);
      if (moov.length < boxSize) return null;
      return parseMoov(moov, small === 1 ? 16 : 8, now);
    }
    offset += boxSize;
  }
  return null;
}

const readFromBytes =
  (bytes: Uint8Array): ReadAt =>
  async (offset, length) =>
    bytes.subarray(offset, offset + length);

/** Metadata of a whole video in memory. WebM has none the platform reads: its size and length stay unknown. */
async function wholeVideoInfo(bytes: Bytes, mime: string, now: Date) {
  if (mime === "video/webm") return { width: null, height: null, durationMs: null, takenAt: null };
  const info = await readMp4Info(readFromBytes(bytes), bytes.length, now);
  return { width: info?.width ?? null, height: info?.height ?? null, durationMs: info?.durationMs ?? null, takenAt: info?.takenAt ?? null };
}

// ---------------------------------------------------------------------------
// Image processing
// ---------------------------------------------------------------------------

/**
 * Removes the EXIF and XMP chunks from a WebP file and clears their VP8X
 * flags. The Images binding keeps GPS and camera metadata in its output
 * (tested 2026-11-26, the `metadata` option has no effect), so the platform
 * strips it itself.
 */
export function stripWebpMetadata(input: Bytes): Bytes {
  const dv = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const tag = (o: number) => String.fromCharCode(input[o]!, input[o + 1]!, input[o + 2]!, input[o + 3]!);
  if (input.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WEBP") throw new Error("Not a WebP file");
  const keep: Uint8Array[] = [input.subarray(0, 12)];
  for (let o = 12; o + 8 <= input.length; ) {
    const type = tag(o);
    const size = dv.getUint32(o + 4, true);
    const end = Math.min(o + 8 + size + (size & 1), input.length);
    if (type !== "EXIF" && type !== "XMP ") {
      const chunk = input.slice(o, end);
      if (type === "VP8X") chunk[8]! &= ~(0x08 | 0x04); // EXIF and XMP present flags
      keep.push(chunk);
    }
    o = end;
  }
  const out = concatBytes(...keep);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

/** When the photo was taken, from EXIF. A time without an offset is wall time in the space's zone. */
async function readTakenAt(bytes: Bytes, timeZone: string): Promise<Date | null> {
  try {
    const tags = (await exifr.parse(bytes, {
      pick: ["DateTimeOriginal", "OffsetTimeOriginal"],
      translateValues: false,
      reviveValues: false,
    })) as { DateTimeOriginal?: unknown; OffsetTimeOriginal?: unknown } | undefined;
    const m = typeof tags?.DateTimeOriginal === "string" ? /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(tags.DateTimeOriginal) : null;
    if (!m) return null;
    const local = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
    const offset = typeof tags?.OffsetTimeOriginal === "string" && /^[+-]\d{2}:\d{2}$/.test(tags.OffsetTimeOriginal) ? tags.OffsetTimeOriginal : "";
    return parseSpaceTime(local + offset, timeZone);
  } catch {
    return null;
  }
}

async function encodeVariant(env: Env, bytes: Bytes, longEdge: number): Promise<Bytes> {
  const result = await env.IMAGES.input(new Blob([bytes]).stream())
    .transform({ width: longEdge, height: longEdge, fit: "scale-down" })
    .output({ format: "image/webp", quality: 85 });
  return stripWebpMetadata(new Uint8Array(await result.response().arrayBuffer()));
}

async function processImage(env: Env, bytes: Bytes, spaceId: string) {
  try {
    const variants = [IMAGE_VARIANTS.thumb, IMAGE_VARIANTS.display];
    // Counted before they run: Cloudflare bills a transformation that then fails too.
    await recordMeters(env, spaceId, { add: { image_transforms: variants.length } });
    const [thumb, display] = await Promise.all(variants.map((edge) => encodeVariant(env, bytes, edge))) as [Bytes, Bytes];
    const info = await env.IMAGES.info(new Blob([display]).stream());
    const size = "width" in info ? { width: info.width, height: info.height } : { width: null, height: null };
    return { variants: { thumb, display } as Partial<Record<BlobVariant, Bytes>>, ...size };
  } catch (error) {
    const code = (error as { code?: number }).code;
    if (code === 9412) throw new SpaceError("unsupported_media_type", "The file could not be read as an image.");
    if (code === 9422) throw new SpaceError("quota_exceeded", "Image processing is unavailable this month (quota used up). Try again later.");
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

async function readCapped(body: ReadableStream<Uint8Array> | null, max: number, tooLarge = `Files may be at most ${max / MB} MB.`): Promise<Bytes> {
  if (!body) throw new SpaceError("invalid_input", "The request has no file.");
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new SpaceError("payload_too_large", tooLarge);
    }
    chunks.push(value);
  }
  if (!total) throw new SpaceError("invalid_input", "The file is empty.");
  return concatBytes(...chunks);
}

const UNSUPPORTED =
  "Unsupported file type. Images may be JPEG, PNG, WebP or HEIC; audio may be M4A, MP3, WebM or Ogg; documents may be PDF; videos may be MP4, MOV or WebM.";

async function checkUploadRate(env: Env, actor: Actor, now: Date) {
  const recent = await createDb(env)
    .select({ n: count() })
    .from(blob)
    .where(and(eq(blob.uploadedBy, actor.userId), gt(blob.createdAt, new Date(now.getTime() - HOUR))))
    .get();
  if ((recent?.n ?? 0) >= BLOB_LIMITS.uploadsPerHour) {
    throw new SpaceError("rate_limited", `At most ${BLOB_LIMITS.uploadsPerHour} uploads an hour. Try again later.`);
  }
}

/** Bytes a space's files take, counting videos still being uploaded at their announced size. */
async function spaceUsedBytes(env: Env, spaceId: string): Promise<number> {
  return Number((await createDb(env).select({ total: sum(blob.bytes) }).from(blob).where(eq(blob.spaceId, spaceId)).get())?.total ?? 0);
}

const quotaError = () => new SpaceError("quota_exceeded", `This space has used its ${BLOB_LIMITS.spaceQuotaBytes / (1024 * MB)} GB of file storage.`);

async function sha256Hex(bytes: Bytes): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Largest file of each kind sent whole (one request, or inline by an agent). Bigger videos: startVideoUpload. */
export function maxBytes(kind: BlobKind): number {
  return { image: BLOB_LIMITS.imageBytes, audio: BLOB_LIMITS.audioBytes, document: BLOB_LIMITS.documentBytes, video: BLOB_LIMITS.wholeVideoBytes }[kind];
}

function checkUploader(actor: Actor, accepts: readonly BlobKind[]) {
  if (!hasRole(actor.role, "member")) throw new SpaceError("forbidden", `Uploading files requires the member role; you are ${actor.role}.`);
  if (!accepts.length) throw new SpaceError("forbidden", "This space does not store files.");
}

/**
 * Web upload: reads the request body (capped) and stores it as a staged blob.
 * `accepts` is what the space type declared (SpaceType.blobs.kinds).
 */
export async function uploadBlob(
  env: Env,
  space: SpaceRecord,
  actor: Actor,
  accepts: readonly BlobKind[],
  input: { body: ReadableStream<Uint8Array> | null; contentLength: number | null },
  now = new Date(),
): Promise<BlobView> {
  checkUploader(actor, accepts);
  const max = Math.max(...accepts.map(maxBytes));
  const tooLarge = `Files may be at most ${max / MB} MB.${accepts.includes("video") ? " Bigger videos are uploaded in parts (POST /api/spaces/:id/blobs/uploads)." : ""}`;
  if (input.contentLength !== null && input.contentLength > max) throw new SpaceError("payload_too_large", tooLarge);
  return storeBlob(env, space, actor, accepts, await readCapped(input.body, max, tooLarge), now);
}

/**
 * Stores bytes as a staged blob: sniff, dedup, limits, re-encode, write. Used
 * by the web upload and by blobInput() fields in agent tool calls. Writes no
 * activity and does not bump seq: a file is not a change to the space until a
 * record uses it.
 */
export async function storeBlob(
  env: Env,
  space: SpaceRecord,
  actor: Actor,
  accepts: readonly BlobKind[],
  bytes: Bytes,
  now = new Date(),
): Promise<BlobView> {
  checkUploader(actor, accepts);
  if (!bytes.length) throw new SpaceError("invalid_input", "The file is empty.");
  const sniffed = sniff(bytes);
  if (!sniffed) throw new SpaceError("unsupported_media_type", UNSUPPORTED);
  if (!accepts.includes(sniffed.kind)) throw new SpaceError("unsupported_media_type", `This space does not accept ${sniffed.kind} files.`);
  if (bytes.length > maxBytes(sniffed.kind)) {
    if (sniffed.kind === "video") {
      throw new SpaceError("payload_too_large", `Videos over ${maxBytes("video") / MB} MB are uploaded in parts (POST /api/spaces/:id/blobs/uploads).`);
    }
    const what = { image: "Images", audio: "Audio files", document: "Documents" }[sniffed.kind];
    throw new SpaceError("payload_too_large", `${what} may be at most ${maxBytes(sniffed.kind) / MB} MB.`);
  }

  const db = createDb(env);
  const sha256 = await sha256Hex(bytes);
  // A retry of an upload not yet used by a record gets the same blob back.
  const earlier = await db
    .select({ blob })
    .from(blob)
    .leftJoin(blobRef, eq(blobRef.blobId, blob.id))
    .where(
      and(
        eq(blob.spaceId, space.id),
        eq(blob.sha256, sha256),
        eq(blob.uploadedBy, actor.userId),
        isNotNull(blob.readyAt),
        isNull(blobRef.blobId),
        gt(blob.createdAt, new Date(now.getTime() - BLOB_LIMITS.dedupWindowMs)),
      ),
    )
    .get();
  if (earlier) return toView(earlier.blob);

  await checkUploadRate(env, actor, now);
  const usedBytes = () => spaceUsedBytes(env, space.id);
  // Checked before processing too, so a full space spends no image transformations.
  if ((await usedBytes()) >= BLOB_LIMITS.spaceQuotaBytes) throw quotaError();
  if (space.type === "app") await checkFiles(env, space.id, 0);

  const orig = { orig: bytes } as Partial<Record<BlobVariant, Bytes>>;
  const processed =
    sniffed.kind === "image"
      ? { mime: "image/webp", ...(await processImage(env, bytes, space.id)), takenAt: await readTakenAt(bytes, space.timezone), durationMs: null }
      : sniffed.kind === "video"
        ? { mime: sniffed.mime, variants: orig, ...(await wholeVideoInfo(bytes, sniffed.mime, now)) }
        : { mime: sniffed.mime, variants: orig, width: null, height: null, takenAt: null, durationMs: null };
  const stored = Object.entries(processed.variants) as [BlobVariant, Bytes][];
  const size = stored.reduce((n, [, data]) => n + data.length, 0);

  if ((await usedBytes()) + size > BLOB_LIMITS.spaceQuotaBytes) throw quotaError();
  if (space.type === "app") await checkFiles(env, space.id, size);

  const row: BlobRow = {
    id: crypto.randomUUID(),
    spaceId: space.id,
    kind: sniffed.kind,
    mime: processed.mime,
    bytes: size,
    width: processed.width,
    height: processed.height,
    durationMs: processed.durationMs,
    takenAt: processed.takenAt,
    sha256,
    uploadedBy: actor.userId,
    uploadedVia: actor.via,
    createdAt: now,
    readyAt: null,
  };
  await db.insert(blob).values(row);
  await Promise.all(stored.map(([variant, data]) => env.BLOBS.put(blobKey(space.id, row.id, variant), data, { httpMetadata: { contentType: row.mime } })));
  row.readyAt = new Date();
  await db.update(blob).set({ readyAt: row.readyAt }).where(eq(blob.id, row.id));
  return toView(row);
}

// ---------------------------------------------------------------------------
// Videos uploaded in parts
// ---------------------------------------------------------------------------

/**
 * A video too big for one request goes up in parts, each its own request: a
 * Worker can take at most 100 MB in a request and holds it in memory.
 *
 * 1. startVideoUpload: the blob row (kind video, not ready) and an R2
 *    multipart upload. The announced size counts toward the quota from now on.
 * 2. putVideoPart for parts 1..n: every part but the last is exactly
 *    videoPartBytes, so the parts add up to the announced size. Part 1 must
 *    start like a video container.
 * 3. completeVideoUpload: joins the parts, checks the size, reads the MP4 index
 *    (a file without a video track is refused), and marks the blob ready. From
 *    then on it is a staged blob like any other upload.
 *
 * An upload never completed stays a row without ready_at: the sweep deletes it
 * after 24 hours, and R2 drops the unfinished parts on its own.
 */
export type VideoUpload = { blobId: string; uploadId: string; partBytes: number; parts: number };

const partCount = (bytes: number) => Math.ceil(bytes / BLOB_LIMITS.videoPartBytes);

export async function startVideoUpload(
  env: Env,
  space: SpaceRecord,
  actor: Actor,
  accepts: readonly BlobKind[],
  input: Record<string, unknown>,
  now = new Date(),
): Promise<VideoUpload> {
  checkUploader(actor, accepts);
  if (!accepts.includes("video")) throw new SpaceError("unsupported_media_type", "This space does not accept video files.");
  const bytes = input.bytes;
  if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes < 1) throw new SpaceError("invalid_input", "bytes must be the file's size.");
  if (bytes > BLOB_LIMITS.videoBytes) throw new SpaceError("payload_too_large", `Videos may be at most ${BLOB_LIMITS.videoBytes / MB} MB.`);
  await checkUploadRate(env, actor, now);
  if ((await spaceUsedBytes(env, space.id)) + bytes > BLOB_LIMITS.spaceQuotaBytes) throw quotaError();
  if (space.type === "app") await checkFiles(env, space.id, bytes);

  const id = crypto.randomUUID();
  const row: BlobRow = {
    id,
    spaceId: space.id,
    kind: "video",
    mime: "application/octet-stream",
    bytes,
    width: null,
    height: null,
    durationMs: null,
    takenAt: null,
    sha256: `parts:${id}`,
    uploadedBy: actor.userId,
    uploadedVia: actor.via,
    createdAt: now,
    readyAt: null,
  };
  await createDb(env).insert(blob).values(row);
  const upload = await env.BLOBS.createMultipartUpload(blobKey(space.id, id, "orig"));
  return { blobId: id, uploadId: upload.uploadId, partBytes: BLOB_LIMITS.videoPartBytes, parts: partCount(bytes) };
}

/** The caller's own unfinished video upload, or not_found. */
async function pendingVideo(env: Env, spaceId: string, actor: Actor, blobId: string, now: Date): Promise<BlobRow> {
  const row = await createDb(env)
    .select()
    .from(blob)
    .where(and(eq(blob.id, blobId), eq(blob.spaceId, spaceId), eq(blob.kind, "video"), isNull(blob.readyAt), eq(blob.uploadedBy, actor.userId)))
    .get();
  if (!row || !row.sha256.startsWith("parts:") || row.createdAt.getTime() < now.getTime() - BLOB_LIMITS.stagedTtlMs) {
    throw new SpaceError("not_found", "Upload not found. Start it again.");
  }
  return row;
}

function uploadIdOf(input: unknown): string {
  if (typeof input !== "string" || !input || input.length > 1024) throw new SpaceError("invalid_input", "uploadId must be the one the upload started with.");
  return input;
}

export async function putVideoPart(
  env: Env,
  space: SpaceRecord,
  actor: Actor,
  input: { blobId: string; uploadId: unknown; partNumber: string; body: ReadableStream<Uint8Array> | null; contentLength: number | null },
  now = new Date(),
): Promise<{ partNumber: number; etag: string }> {
  const row = await pendingVideo(env, space.id, actor, input.blobId, now);
  const parts = partCount(row.bytes);
  const n = Number(input.partNumber);
  if (!Number.isInteger(n) || n < 1 || n > parts) throw new SpaceError("invalid_input", `partNumber must be 1 to ${parts}.`);
  const expected = n < parts ? BLOB_LIMITS.videoPartBytes : row.bytes - (parts - 1) * BLOB_LIMITS.videoPartBytes;
  if (input.contentLength !== null && input.contentLength !== expected) throw new SpaceError("invalid_input", `Part ${n} must be ${expected} bytes.`);
  const data = await readCapped(input.body, expected);
  if (data.length !== expected) throw new SpaceError("invalid_input", `Part ${n} must be ${expected} bytes.`);
  if (n === 1 && !sniffVideoStart(data)) throw new SpaceError("unsupported_media_type", "That file is not a video. Videos may be MP4, MOV or WebM.");
  try {
    const part = await env.BLOBS.resumeMultipartUpload(blobKey(space.id, row.id, "orig"), uploadIdOf(input.uploadId)).uploadPart(n, data);
    return { partNumber: part.partNumber, etag: part.etag };
  } catch (error) {
    if (error instanceof SpaceError) throw error;
    console.error("video part not stored", row.id, error);
    throw new SpaceError("not_found", "Upload not found. Start it again.");
  }
}

export async function completeVideoUpload(
  env: Env,
  space: SpaceRecord,
  actor: Actor,
  input: { blobId: string; uploadId: unknown; parts: unknown },
  now = new Date(),
): Promise<BlobView> {
  const row = await pendingVideo(env, space.id, actor, input.blobId, now);
  const count = partCount(row.bytes);
  const parsed = z
    .array(z.object({ partNumber: z.number().int(), etag: z.string().min(1) }))
    .length(count)
    .safeParse(input.parts);
  if (!parsed.success || parsed.data.some((p, i) => p.partNumber !== i + 1)) {
    throw new SpaceError("invalid_input", `parts must list all ${count} parts in order, each with the etag its upload returned.`);
  }
  const key = blobKey(space.id, row.id, "orig");
  try {
    await env.BLOBS.resumeMultipartUpload(key, uploadIdOf(input.uploadId)).complete(parsed.data);
  } catch (error) {
    if (error instanceof SpaceError) throw error;
    console.error("video upload not completed", row.id, error);
    throw new SpaceError("invalid_input", "The parts could not be joined. Upload the video again.");
  }

  const refuse = async (error: SpaceError) => {
    await env.BLOBS.delete(key);
    await createDb(env).delete(blob).where(eq(blob.id, row.id));
    return error;
  };
  const read: ReadAt = async (offset, length) => {
    const object = await env.BLOBS.get(key, { range: { offset, length: Math.min(length, row.bytes - offset) } });
    return object ? new Uint8Array(await object.arrayBuffer()) : new Uint8Array();
  };
  const head = await env.BLOBS.head(key);
  if (!head || head.size !== row.bytes) throw await refuse(new SpaceError("invalid_input", "The parts do not add up to the announced size. Upload the video again."));
  const start = sniffVideoStart(await read(0, 4 * MB));
  if (!start) throw await refuse(new SpaceError("unsupported_media_type", "That file is not a video. Videos may be MP4, MOV or WebM."));
  let info: VideoInfo | null = null;
  if (start.container === "mp4") {
    info = await readMp4Info(read, row.bytes, now);
    if (info && !info.hasVideo) throw await refuse(new SpaceError("unsupported_media_type", "That file has no video track."));
  }
  const ready = {
    mime: start.mime,
    width: info?.width ?? null,
    height: info?.height ?? null,
    durationMs: info?.durationMs ?? null,
    takenAt: info?.takenAt ?? null,
    readyAt: new Date(),
  };
  await createDb(env).update(blob).set(ready).where(eq(blob.id, row.id));
  return toView({ ...row, ...ready });
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

/**
 * One stored variant, for a member of the space. A blob in use by a record is
 * visible to every member; a staged or released one only to its uploader.
 * Everything else is not_found, so ids from other spaces reveal nothing.
 * "full" is the largest stored variant of any kind, for callers that know only the id.
 */
export async function findReadableBlob(env: Env, spaceId: string, actor: Actor, blobId: string, requested: string) {
  const found = await createDb(env)
    .select({ blob, ref: blobRef })
    .from(blob)
    .leftJoin(blobRef, eq(blobRef.blobId, blob.id))
    .where(and(eq(blob.id, blobId), eq(blob.spaceId, spaceId), isNotNull(blob.readyAt)))
    .get();
  const visible = found && ((found.ref && !found.ref.releasedAt) || found.blob.uploadedBy === actor.userId);
  const variant = requested === "full" && found ? (found.blob.kind === "image" ? "display" : "orig") : requested;
  if (!found || !visible || !(variantsOf(found.blob.kind) as string[]).includes(variant)) throw new SpaceError("not_found", "File not found");
  return { key: blobKey(spaceId, blobId, variant as BlobVariant), mime: found.blob.mime, etag: `"${blobId}.${variant}"`, view: toView(found.blob) };
}

// ---------------------------------------------------------------------------
// Agents: files in tool arguments, images in tool results
// ---------------------------------------------------------------------------

/** Largest file an agent may pass inline as base64 (decoded size). */
export const AGENT_BLOB_MAX_BYTES = 5 * MB;

/** What an agent sends for a blobInput() field. */
export type BlobInputWire = { data: string; mimeType: string };

const blobInputKinds = new WeakMap<z.ZodType, readonly BlobKind[]>();

/**
 * A tool parameter that takes a file inline: the agent sends
 * `{ data: <base64>, mimeType }`, the executor stores it as a staged blob
 * before plan() runs, and plan() receives the blob id (a string). Then
 * claimBlobs() and attachBlobs() it like any other upload. Wrap in
 * `.optional()` or `z.array()` as needed.
 *
 * Most MCP clients cannot pass an image the user sent in chat as an argument,
 * so this suits small files an agent produced or fetched itself.
 */
export function blobInput(options: { kinds: readonly BlobKind[] }): z.ZodType<string, BlobInputWire> {
  const schema = z
    .object({
      data: z.string().min(1).describe(`The file, base64-encoded (at most ${AGENT_BLOB_MAX_BYTES / MB} MB decoded).`),
      mimeType: z.string().describe(`MIME type, e.g. ${options.kinds.includes("image") ? "image/jpeg" : options.kinds.includes("video") ? "video/mp4" : options.kinds.includes("document") ? "application/pdf" : "audio/mp4"}. The server checks the bytes.`),
    })
    .strict()
    .describe(`A ${options.kinds.join(" or ")} file passed inline.`);
  blobInputKinds.set(schema, options.kinds);
  // plan() sees the blob id the executor puts in its place.
  return schema as unknown as z.ZodType<string, BlobInputWire>;
}

type BlobField = { key: string; kinds: readonly BlobKind[]; shape: "one" | "many" };

/** The blobInput() fields of a tool, found by unwrapping optional/nullable/array. */
function blobFields(tool: SpaceTool): BlobField[] {
  const fields: BlobField[] = [];
  for (const [key, field] of Object.entries(tool.input as z.ZodRawShape)) {
    let schema = field as z.ZodType;
    let shape: BlobField["shape"] = "one";
    for (;;) {
      if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) schema = schema.unwrap() as z.ZodType;
      else if (schema instanceof z.ZodArray && shape === "one") {
        schema = schema.element as z.ZodType;
        shape = "many";
      } else break;
    }
    const kinds = blobInputKinds.get(schema);
    if (kinds) fields.push({ key, kinds, shape });
  }
  return fields;
}

function decodeBase64(data: string): Bytes {
  const clean = data.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
  if (Math.floor((clean.length * 3) / 4) > AGENT_BLOB_MAX_BYTES + 3) {
    throw new SpaceError("payload_too_large", `Inline files may be at most ${AGENT_BLOB_MAX_BYTES / MB} MB. Use the space's upload page for larger files.`);
  }
  let binary: string;
  try {
    binary = atob(clean.replaceAll("-", "+").replaceAll("_", "/"));
  } catch {
    throw new SpaceError("invalid_input", "data is not valid base64.");
  }
  if (binary.length > AGENT_BLOB_MAX_BYTES) {
    throw new SpaceError("payload_too_large", `Inline files may be at most ${AGENT_BLOB_MAX_BYTES / MB} MB. Use the space's upload page for larger files.`);
  }
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/**
 * Executor step between parsing and plan(): store every blobInput() field as a
 * staged blob and replace it with the blob id. A plan() that then fails leaves
 * staged blobs the sweep deletes after 24 hours; a retry of the same bytes
 * reuses them.
 */
export async function ingestBlobInputs(env: Env, space: SpaceRecord, actor: Actor, tool: SpaceTool, args: Record<string, unknown>, now: Date) {
  for (const field of blobFields(tool)) {
    const value = args[field.key];
    if (value === undefined || value === null) continue;
    const store = async (wire: BlobInputWire) => (await storeBlob(env, space, actor, field.kinds, decodeBase64(wire.data), now)).blobId;
    args[field.key] = field.shape === "many" ? await Promise.all((value as BlobInputWire[]).map(store)) : await store(value as BlobInputWire);
  }
  return args;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Images a read tool returns alongside its JSON result (MCP image content blocks). */
export const MAX_RESULT_IMAGES = 4;

/** A stored blob (checked against the caller like the web read route), or image bytes made just now (a machine's screenshot). */
export type ResultImage = { blobId: string; variant?: "display" | "thumb" } | { inline: { data: string; mimeType: string } };

const resultImages = Symbol("resultImages");

export type WithImages<R> = { [resultImages]: ResultImage[]; result: R };

/**
 * Wraps a read tool's result so MCP clients also get the images, as image
 * content blocks after the JSON text (display size by default, at most 4).
 * The web app gets the plain result and loads images by URL.
 */
export function withImages<R>(result: R, images: ResultImage[]): WithImages<R> {
  if (images.length > MAX_RESULT_IMAGES) throw new Error(`withImages: at most ${MAX_RESULT_IMAGES} images per result`);
  return { [resultImages]: images, result };
}

/** Splits a tool's return value into the JSON result and the images it asked for. */
export function splitImages(value: unknown): { result: unknown; images: ResultImage[] } {
  if (value && typeof value === "object" && resultImages in value) {
    const wrapped = value as WithImages<unknown>;
    return { result: wrapped.result, images: wrapped[resultImages] };
  }
  return { result: value, images: [] };
}

/**
 * Loads result images as MCP content blocks. Each goes through the same
 * visibility check as the web read route; one the caller may not see, or an
 * audio blob, is skipped rather than failing the whole result.
 */
export async function imageContent(env: Env, spaceId: string, actor: Actor, images: ResultImage[]) {
  const blocks: { type: "image"; data: string; mimeType: string }[] = [];
  for (const image of images.slice(0, MAX_RESULT_IMAGES)) {
    if ("inline" in image) {
      if (image.inline.mimeType.startsWith("image/")) blocks.push({ type: "image", data: image.inline.data, mimeType: image.inline.mimeType });
      continue;
    }
    try {
      const found = await findReadableBlob(env, spaceId, actor, image.blobId, image.variant ?? "display");
      if (!found.mime.startsWith("image/")) continue;
      const object = await env.BLOBS.get(found.key);
      if (!object) continue;
      blocks.push({ type: "image", data: toBase64(new Uint8Array(await object.arrayBuffer())), mimeType: found.mime });
    } catch (error) {
      if (!(error instanceof SpaceError)) throw error;
    }
  }
  return blocks;
}

// ---------------------------------------------------------------------------
// References: what a write tool's plan() calls
// ---------------------------------------------------------------------------

/** The record that uses a blob, e.g. { type: "feeding.photo", id: photoId }. */
export type BlobRefTarget = { type: string; id: string };

/**
 * Checks that the caller may attach these blobs: each is in this space, fully
 * uploaded, not used by any record, uploaded by the caller, and of an allowed
 * kind. Read-only; call it in plan() before attachBlobs().
 */
export async function claimBlobs(
  ctx: ToolContext,
  blobIds: readonly string[],
  options: { kinds: readonly BlobKind[]; max: number },
): Promise<BlobView[]> {
  if (new Set(blobIds).size !== blobIds.length) throw new SpaceError("invalid_input", "The same file is listed twice.");
  if (blobIds.length > options.max) throw new SpaceError("invalid_input", `At most ${options.max} files at a time.`);
  if (!blobIds.length) return [];
  const rows = await ctx.db
    .select({ blob, refId: blobRef.blobId })
    .from(blob)
    .leftJoin(blobRef, eq(blobRef.blobId, blob.id))
    .where(and(inArray(blob.id, [...blobIds]), eq(blob.spaceId, ctx.space.id)))
    .all();
  const byId = new Map(rows.map((r) => [r.blob.id, r]));
  return blobIds.map((id) => {
    const row = byId.get(id);
    if (!row || !row.blob.readyAt) throw new SpaceError("invalid_input", `File ${id} not found in this space. Upload it first.`);
    if (row.refId) throw new SpaceError("invalid_input", `File ${id} is already used by another record.`);
    if (row.blob.uploadedBy !== ctx.actor.userId) throw new SpaceError("invalid_input", `File ${id} was uploaded by someone else.`);
    if (!options.kinds.includes(row.blob.kind)) throw new SpaceError("invalid_input", `File ${id} is ${row.blob.kind}; expected ${options.kinds.join(" or ")}.`);
    return toView(row.blob);
  });
}

/** What the reference statements need: a tool context, or a Durable Object's own. */
export type BlobRefContext = { env: Env; now: Date; space: Pick<SpaceRecord, "id"> };

/**
 * Statements that attach blobs to a record; add them to plan.statements. A blob
 * can be attached once: a second attach fails the whole batch (blob_ref's
 * primary key), which the executor reports as a conflict.
 */
export function attachBlobs(ctx: BlobRefContext, blobIds: readonly string[], ref: BlobRefTarget): D1PreparedStatement[] {
  return blobIds.map((id) =>
    ctx.env.DB.prepare(
      `INSERT INTO blob_ref (blob_id, space_id, ref_type, ref_id, attached_at)
       SELECT id, space_id, ?, ?, ? FROM blob WHERE id = ? AND space_id = ? AND ready_at IS NOT NULL`,
    ).bind(ref.type, ref.id, ctx.now.getTime(), id, ctx.space.id),
  );
}

/** Statement for a soft delete: the record's blobs are purged 30 days later unless restored. */
export function releaseBlobs(ctx: BlobRefContext, ref: BlobRefTarget): D1PreparedStatement[] {
  return [
    ctx.env.DB.prepare("UPDATE blob_ref SET released_at = ? WHERE space_id = ? AND ref_type = ? AND ref_id = ? AND released_at IS NULL").bind(
      ctx.now.getTime(),
      ctx.space.id,
      ref.type,
      ref.id,
    ),
  ];
}

/** Statement for undo of a soft delete. Blobs already purged stay gone. */
export function restoreBlobs(ctx: BlobRefContext, ref: BlobRefTarget): D1PreparedStatement[] {
  return [
    ctx.env.DB.prepare(
      `UPDATE blob_ref SET released_at = NULL WHERE space_id = ? AND ref_type = ? AND ref_id = ?
       AND blob_id IN (SELECT id FROM blob WHERE ready_at IS NOT NULL)`,
    ).bind(ctx.space.id, ref.type, ref.id),
  ];
}

/** The blobs a record uses, oldest attachment first. */
export async function blobViews(ctx: Pick<ToolContext, "db" | "space">, ref: BlobRefTarget): Promise<BlobView[]> {
  const rows = await ctx.db
    .select({ blob })
    .from(blobRef)
    .innerJoin(blob, eq(blob.id, blobRef.blobId))
    .where(and(eq(blobRef.spaceId, ctx.space.id), eq(blobRef.refType, ref.type), eq(blobRef.refId, ref.id), isNotNull(blob.readyAt)))
    .orderBy(asc(blobRef.attachedAt), asc(blob.createdAt))
    .all();
  return rows.map((r) => toView(r.blob));
}

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------

/**
 * deleteSpace's part: drop the rows and leave a tombstone so the R2 objects get
 * purged (purge.ts). `always` leaves one even without files, for a type that
 * keeps data outside D1.
 */
export function deleteSpaceBlobStatements(env: Env, spaceId: string, now: Date, always = false): D1PreparedStatement[] {
  return [
    env.DB.prepare(
      "INSERT INTO blob_purge (space_id, requested_at) SELECT ?, ? WHERE ? OR EXISTS (SELECT 1 FROM blob WHERE space_id = ?) ON CONFLICT DO NOTHING",
    ).bind(spaceId, now.getTime(), always ? 1 : 0, spaceId),
    env.DB.prepare("DELETE FROM blob_ref WHERE space_id = ?").bind(spaceId),
    env.DB.prepare("DELETE FROM blob WHERE space_id = ?").bind(spaceId),
  ];
}

/** Deletes up to 1000 of a deleted space's objects; returns true once none are left (and drops the tombstone). */
export async function purgeSpaceBlobs(env: Env, spaceId: string): Promise<boolean> {
  const listed = await env.BLOBS.list({ prefix: spacePrefix(spaceId), limit: 1000 });
  if (listed.objects.length) await env.BLOBS.delete(listed.objects.map((o) => o.key));
  if (listed.truncated) return false;
  await env.DB.prepare("DELETE FROM blob_purge WHERE space_id = ?").bind(spaceId).run();
  return true;
}

type Doomed = { id: string; space_id: string; kind: BlobKind };

/**
 * Deletes the given blobs: first make them unusable (ready_at = NULL, so they
 * can no longer be claimed, restored or served), then delete the objects, then
 * the rows. `stillEligible` is re-checked in the first step so a blob restored
 * or attached since it was listed is left alone.
 */
async function deleteBlobs(env: Env, candidates: Doomed[], stillEligible: string, bind: unknown[]): Promise<number> {
  // D1 binds at most 100 parameters per statement.
  let deleted = 0;
  for (let i = 0; i < candidates.length; i += 50) deleted += await deleteBlobChunk(env, candidates.slice(i, i + 50), stillEligible, bind);
  return deleted;
}

async function deleteBlobChunk(env: Env, candidates: Doomed[], stillEligible: string, bind: unknown[]) {
  if (!candidates.length) return 0;
  const ids = candidates.map((c) => c.id);
  const marks = ids.map(() => "?").join(", ");
  const marked = await env.DB.prepare(`UPDATE blob SET ready_at = NULL WHERE id IN (${marks}) AND ${stillEligible} RETURNING id`)
    .bind(...ids, ...bind)
    .all<{ id: string }>();
  const doomed = new Set(marked.results.map((r) => r.id));
  const rows = candidates.filter((c) => doomed.has(c.id));
  if (!rows.length) return 0;
  await env.BLOBS.delete(rows.flatMap((r) => variantsOf(r.kind).map((v) => blobKey(r.space_id, r.id, v))));
  await env.DB.prepare(`DELETE FROM blob WHERE id IN (${rows.map(() => "?").join(", ")})`)
    .bind(...rows.map((r) => r.id))
    .run();
  return rows.length;
}

/** Cron: staged blobs nobody used and released blobs past retention. Bounded per run. Deleted spaces: purge.ts. */
export async function sweepBlobs(env: Env, now = new Date(), limit = 100) {
  const stagedBefore = now.getTime() - BLOB_LIMITS.stagedTtlMs;
  const releasedBefore = now.getTime() - BLOB_LIMITS.releasedTtlMs;

  const staged = await env.DB.prepare(
    "SELECT b.id, b.space_id, b.kind FROM blob b WHERE b.created_at < ? AND NOT EXISTS (SELECT 1 FROM blob_ref r WHERE r.blob_id = b.id) LIMIT ?",
  )
    .bind(stagedBefore, limit)
    .all<Doomed>();
  const stagedDeleted = await deleteBlobs(env, staged.results, "NOT EXISTS (SELECT 1 FROM blob_ref r WHERE r.blob_id = blob.id)", []);

  const released = await env.DB.prepare(
    "SELECT b.id, b.space_id, b.kind FROM blob b JOIN blob_ref r ON r.blob_id = b.id WHERE r.released_at IS NOT NULL AND r.released_at < ? LIMIT ?",
  )
    .bind(releasedBefore, limit)
    .all<Doomed>();
  const releasedDeleted = await deleteBlobs(
    env,
    released.results,
    "EXISTS (SELECT 1 FROM blob_ref r WHERE r.blob_id = blob.id AND r.released_at IS NOT NULL AND r.released_at < ?)",
    [releasedBefore],
  );

  return { stagedDeleted, releasedDeleted };
}
