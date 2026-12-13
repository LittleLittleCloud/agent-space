import { and, eq } from "drizzle-orm";

import { createDb } from "../../db/client";
import { blob, blobRef } from "../../db/schema";
import type { Env } from "../../env";
import { attachBlobs, releaseBlobs, restoreBlobs } from "../../platform/blobs";
import { type CodeFile, FilesHost } from "../../platform/code-runner";
import { SpaceError } from "../../platform/errors";

/** ctx.files calls one action may make. */
export const FILE_CALLS = 200;

/** An app's files are records of their own: the ref id is the file's id. */
const REF_TYPE = "app.file";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

type Standing = "staged" | "attached" | "released";
type Found = { file: CodeFile; standing: Standing; uploadedBy: string };

/**
 * ctx.files of one action call. Changes stay in memory until the action ends.
 * References live in D1 and state in the Durable Object, so there is no shared
 * transaction: keep() runs before the state is saved and drop() after it. What
 * can be left over is a file nothing mentions, never state naming a deleted file.
 */
export class FilesBuffer extends FilesHost {
  readonly #env: Env;
  readonly #spaceId: string;
  /** Null on a scheduled run. */
  readonly #userId: string | null;
  readonly #found = new Map<string, Found | null>();
  readonly #wanted = new Map<string, Standing>();
  #calls = 0;
  #closed = false;

  constructor(env: Env, spaceId: string, userId: string | null) {
    super();
    this.#env = env;
    this.#spaceId = spaceId;
    this.#userId = userId;
  }

  async #find(id: unknown): Promise<Found | null> {
    if (this.#closed) throw new Error("ctx.files: this action has already ended");
    if (typeof id !== "string" || !UUID.test(id)) throw new Error("ctx.files: use the id that the upload returned");
    if (++this.#calls > FILE_CALLS) throw new Error(`ctx.files: one action may make at most ${FILE_CALLS} calls`);
    const known = this.#found.get(id);
    if (known !== undefined) return known;
    const row = await createDb(this.#env)
      .select({ blob, ref: blobRef })
      .from(blob)
      .leftJoin(blobRef, eq(blobRef.blobId, blob.id))
      .where(and(eq(blob.id, id), eq(blob.spaceId, this.#spaceId)))
      .get();
    const standing: Standing = !row?.ref ? "staged" : row.ref.releasedAt ? "released" : "attached";
    // A file not in use yet is its uploader's alone, as everywhere else on the platform.
    const usable = row?.blob.readyAt && (standing !== "staged" || row.blob.uploadedBy === this.#userId);
    const found = usable
      ? {
          file: { id: row.blob.id, kind: row.blob.kind, mime: row.blob.mime, bytes: row.blob.bytes, width: row.blob.width, height: row.blob.height },
          standing,
          uploadedBy: row.blob.uploadedBy,
        }
      : null;
    this.#found.set(id, found);
    return found;
  }

  async get(id: string): Promise<CodeFile | null> {
    return (await this.#find(id))?.file ?? null;
  }

  async attach(id: string): Promise<CodeFile> {
    const found = await this.#find(id);
    if (!found) throw new Error(`ctx.files.attach: file ${id} is not in this space, was not uploaded by the person running this action, or is gone`);
    this.#want(id, "attached");
    return found.file;
  }

  async release(id: string): Promise<void> {
    const found = await this.#find(id);
    // Nothing to do for one that is gone or was never attached.
    if (found) this.#want(id, found.standing === "staged" ? "staged" : "released");
  }

  #want(id: string, standing: Standing) {
    if (this.#closed) throw new Error("ctx.files: this action has already ended");
    this.#wanted.set(id, standing);
  }

  close() {
    this.#closed = true;
  }

  #changes(to: Standing) {
    return [...this.#wanted].filter(([id, standing]) => standing === to && this.#found.get(id)!.standing !== to).map(([id]) => id);
  }

  get changed(): number {
    return this.#changes("attached").length + this.#changes("released").length;
  }

  #context() {
    return { env: this.#env, now: new Date(), space: { id: this.#spaceId } };
  }

  /** Attaches files. Returns what takes it back, for when the state then cannot be saved. */
  async keep(): Promise<() => Promise<void>> {
    const ids = this.#changes("attached");
    if (!ids.length) return async () => undefined;
    const ctx = this.#context();
    const ref = (id: string) => ({ type: REF_TYPE, id });
    const isNew = (id: string) => this.#found.get(id)!.standing === "staged";
    const statements = ids.flatMap((id) => (isNew(id) ? attachBlobs(ctx, [id], ref(id)) : restoreBlobs(ctx, ref(id))));
    const gone = () => new SpaceError("conflict", "A file this action uses was just deleted or used elsewhere; nothing was saved.");
    let results: D1Result[];
    try {
      results = await this.#env.DB.batch(statements);
    } catch (error) {
      // The batch is one transaction: nothing was attached.
      if (/blob_ref/.test(String(error))) throw gone();
      throw error;
    }
    const done = ids.filter((_, i) => results[i]!.meta.changes > 0);
    const takeBack = async () => {
      if (!done.length) return;
      await this.#env.DB.batch(
        done.flatMap((id) =>
          isNew(id) ? [this.#env.DB.prepare("DELETE FROM blob_ref WHERE blob_id = ? AND ref_type = ?").bind(id, REF_TYPE)] : releaseBlobs(ctx, ref(id)),
        ),
      );
    };
    if (done.length < ids.length) {
      await takeBack();
      throw gone();
    }
    return takeBack;
  }

  /** Lets go of files, after the state that no longer names them was saved. They are deleted 30 days later. */
  async drop(): Promise<void> {
    const ids = this.#changes("released");
    if (!ids.length) return;
    const ctx = this.#context();
    try {
      await this.#env.DB.batch(ids.flatMap((id) => releaseBlobs(ctx, { type: REF_TYPE, id })));
    } catch (error) {
      // The action did its work; at worst the files keep using the space's quota.
      console.error("app files not released", this.#spaceId, error);
    }
  }
}
