import { and, eq, isNull } from "drizzle-orm";

import { createDb } from "../db/client";
import { blobRef } from "../db/schema";
import type { Env } from "../env";
import { blobUrl, type BlobRefTarget } from "./blobs";

/**
 * A space's own icon, shown in place of its type's: the one image attached to
 * the space itself. Only app spaces have a tool that sets it (set_icon).
 */
export const ICON_REF_TYPE = "space.icon";

export const iconRef = (spaceId: string): BlobRefTarget => ({ type: ICON_REF_TYPE, id: spaceId });

/** Icons are drawn small, so the thumbnail is enough. */
export const iconUrl = (spaceId: string, blobId: string | null) => (blobId ? blobUrl(spaceId, blobId, "thumb") : null);

/** Where the space's icon is, or null when it uses its type's. */
export async function spaceIcon(env: Env, spaceId: string): Promise<string | null> {
  const row = await createDb(env)
    .select({ blobId: blobRef.blobId })
    .from(blobRef)
    .where(and(eq(blobRef.spaceId, spaceId), eq(blobRef.refType, ICON_REF_TYPE), eq(blobRef.refId, spaceId), isNull(blobRef.releasedAt)))
    .get();
  return iconUrl(spaceId, row?.blobId ?? null);
}
