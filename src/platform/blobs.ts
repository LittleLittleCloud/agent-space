import { and, asc, count, eq, gt, inArray, isNotNull, isNull, sum } from "drizzle-orm";
import exifr from "exifr";
import * as z from "zod/v4";

import { createDb } from "../db/client";
import { blob, type BlobKind, blobRef } from "../db/schema";
import type { Env } from "../env";
import { concatBytes } from "../lib/crypto";
import { parseSpaceTime } from "../lib/time";
import { SpaceError } from "./errors";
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
const MP4_AUDIO_BRANDS = new Set(["M4A ", "M4B ", "mp42", "isom", "iso5", "iso6", "dash"]);

export function sniff(bytes: Uint8Array): { kind: BlobKind; mime: string } | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (bytes.length < 12) return null;
  if (starts(0xff, 0xd8, 0xff)) return { kind: "image", mime: "image/jpeg" };
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { kind: "image", mime: "image/png" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { kind: "image", mime: "image/webp" };
  if (ascii(4, 8) === "ftyp") {
    const boxSize = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
    const end = Math.min(boxSize, bytes.length, 256);
    const brands = [ascii(8, 12)];
    for (let o = 16; o + 4 <= end; o += 4) brands.push(ascii(o, o + 4));
    if (brands.some((b) => HEIC_BRANDS.has(b))) return { kind: "image", mime: "image/heic" };
    if (brands.some((b) => MP4_AUDIO_BRANDS.has(b))) return { kind: "audio", mime: "audio/mp4" };
    return null;
  }
  if (ascii(0, 3) === "ID3" || (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)) return { kind: "audio", mime: "audio/mpeg" };
  if (starts(0x1a, 0x45, 0xdf, 0xa3)) return { kind: "audio", mime: "audio/webm" };
  if (ascii(0, 4) === "OggS") return { kind: "audio", mime: "audio/ogg" };
  if (ascii(0, 5) === "%PDF-") return { kind: "document", mime: "application/pdf" };
  return null;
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

async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<Bytes> {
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
      throw new SpaceError("payload_too_large", `Files may be at most ${max / MB} MB.`);
    }
    chunks.push(value);
  }
  if (!total) throw new SpaceError("invalid_input", "The file is empty.");
  return concatBytes(...chunks);
}

async function sha256Hex(bytes: Bytes): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Largest file of each kind. */
export function maxBytes(kind: BlobKind): number {
  return kind === "image" ? BLOB_LIMITS.imageBytes : kind === "audio" ? BLOB_LIMITS.audioBytes : BLOB_LIMITS.documentBytes;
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
  if (input.contentLength !== null && input.contentLength > max) throw new SpaceError("payload_too_large", `Files may be at most ${max / MB} MB.`);
  return storeBlob(env, space, actor, accepts, await readCapped(input.body, max), now);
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
  if (!sniffed) throw new SpaceError("unsupported_media_type", "Unsupported file type. Images may be JPEG, PNG, WebP or HEIC; audio may be M4A, MP3, WebM or Ogg; documents may be PDF.");
  if (!accepts.includes(sniffed.kind)) throw new SpaceError("unsupported_media_type", `This space does not accept ${sniffed.kind} files.`);
  if (bytes.length > maxBytes(sniffed.kind)) {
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

  const recent = await db
    .select({ n: count() })
    .from(blob)
    .where(and(eq(blob.uploadedBy, actor.userId), gt(blob.createdAt, new Date(now.getTime() - HOUR))))
    .get();
  if ((recent?.n ?? 0) >= BLOB_LIMITS.uploadsPerHour) {
    throw new SpaceError("rate_limited", `At most ${BLOB_LIMITS.uploadsPerHour} uploads an hour. Try again later.`);
  }

  const usedBytes = async () => Number((await db.select({ total: sum(blob.bytes) }).from(blob).where(eq(blob.spaceId, space.id)).get())?.total ?? 0);
  const quotaError = () => new SpaceError("quota_exceeded", `This space has used its ${BLOB_LIMITS.spaceQuotaBytes / (1024 * MB)} GB of file storage.`);
  // Checked before processing too, so a full space spends no image transformations.
  if ((await usedBytes()) >= BLOB_LIMITS.spaceQuotaBytes) throw quotaError();

  const processed =
    sniffed.kind === "image"
      ? { mime: "image/webp", ...(await processImage(env, bytes, space.id)), takenAt: await readTakenAt(bytes, space.timezone) }
      : { mime: sniffed.mime, variants: { orig: bytes } as Partial<Record<BlobVariant, Bytes>>, width: null, height: null, takenAt: null };
  const stored = Object.entries(processed.variants) as [BlobVariant, Bytes][];
  const size = stored.reduce((n, [, data]) => n + data.length, 0);

  if ((await usedBytes()) + size > BLOB_LIMITS.spaceQuotaBytes) throw quotaError();

  const row: BlobRow = {
    id: crypto.randomUUID(),
    spaceId: space.id,
    kind: sniffed.kind,
    mime: processed.mime,
    bytes: size,
    width: processed.width,
    height: processed.height,
    durationMs: null,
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
      mimeType: z.string().describe(`MIME type, e.g. ${options.kinds.includes("image") ? "image/jpeg" : options.kinds.includes("document") ? "application/pdf" : "audio/mp4"}. The server checks the bytes.`),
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
