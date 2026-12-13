import type { Env } from "../env";
import { spaceTypes } from "../spaces/registry";
import { purgeSpaceBlobs } from "./blobs";

/**
 * Clears what a deleted space left outside D1: its type's Durable Objects and
 * its files. The tombstone (blob_purge) is dropped last, so anything that
 * fails is tried again by the cron sweep. Returns true once nothing is left.
 */
async function purgeOnce(env: Env, spaceId: string): Promise<boolean> {
  // The space row, and with it the type, is gone: every type's purge is safe on any space.
  for (const type of spaceTypes.values()) await type.purgeSpaceData?.(env, spaceId);
  return purgeSpaceBlobs(env, spaceId);
}

/** Queue consumer for { kind: "purge_space" }: purge right away; the cron sweep finishes what is left. */
export async function purgeSpace(env: Env, spaceId: string, maxRounds = 10) {
  for (let round = 0; round < maxRounds; round++) {
    if (await purgeOnce(env, spaceId)) return;
  }
}

/** Cron: deleted spaces that still have something to purge. Bounded per run; one failure does not stop the rest. */
export async function sweepPurges(env: Env, limit = 10): Promise<number> {
  const tombstones = await env.DB.prepare("SELECT space_id FROM blob_purge ORDER BY requested_at LIMIT ?").bind(limit).all<{ space_id: string }>();
  for (const { space_id } of tombstones.results) {
    try {
      await purgeOnce(env, space_id);
    } catch (error) {
      console.error("purging a deleted space failed; the next sweep retries", error);
    }
  }
  return tombstones.results.length;
}
