import { and, eq, inArray, isNull, lt, gt, ne } from "drizzle-orm";

import { createDb } from "../db/client";
import { activity, blobRef, idempotencyKey, membership, notificationPref, pushSubscription, space } from "../db/schema";
import type { Env } from "../env";
import { inQuietHours, spaceMinuteOfDay } from "../lib/time";
import { blobUrl } from "../platform/blobs";
import { IDEMPOTENCY_TTL_MS, enqueueNotification } from "../platform/executor";
import { sendPush, type PushResult, type PushTarget, type VapidKeys } from "./webpush";

export type PushSender = (target: PushTarget, payload: unknown, keys: VapidKeys) => Promise<PushResult>;

export function vapidKeys(env: Env): VapidKeys | null {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return null;
  return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT };
}

/**
 * Fans one activity out to the other members' browsers. Idempotent: an
 * activity is marked notified once; redelivered messages are skipped.
 */
export async function dispatchNotification(env: Env, message: { spaceId: string; seq: number }, send: PushSender = sendPush) {
  const db = createDb(env);
  const row = await db
    .select({ activity, spaceName: space.name, timezone: space.timezone })
    .from(activity)
    .innerJoin(space, eq(space.id, activity.spaceId))
    .where(and(eq(activity.spaceId, message.spaceId), eq(activity.seq, message.seq)))
    .get();
  if (!row || !row.activity.notify || row.activity.notifiedAt) return { sent: 0 };

  const keys = vapidKeys(env);
  let sent = 0;
  if (keys) {
    const now = new Date();
    const minute = spaceMinuteOfDay(now, row.timezone);
    const recipients = await db
      .select({ userId: membership.userId, enabled: notificationPref.enabled, quietStart: notificationPref.quietStart, quietEnd: notificationPref.quietEnd })
      .from(membership)
      .leftJoin(notificationPref, and(eq(notificationPref.userId, membership.userId), eq(notificationPref.spaceId, membership.spaceId)))
      // The person who made the change already knows about it.
      .where(and(eq(membership.spaceId, message.spaceId), ne(membership.userId, row.activity.actorUserId)));
    const userIds = recipients
      .filter((r) => r.enabled !== false && !inQuietHours(minute, r.quietStart ?? null, r.quietEnd ?? null))
      .map((r) => r.userId);
    const subscriptions = userIds.length
      ? await db.select().from(pushSubscription).where(inArray(pushSubscription.userId, userIds))
      : [];
    const extras = await pushExtras(env, message.spaceId, row.activity.data);
    const payload = {
      title: row.spaceName,
      body: row.activity.summary,
      url: extras.path ?? `/spaces/${message.spaceId}`,
      ...(extras.image ? { image: extras.image } : {}),
      // One notification per space: a newer one replaces the older (coalescing).
      tag: `space-${message.spaceId}`,
    };
    const results = await Promise.all(subscriptions.map(async (s) => ({ id: s.id, result: await send(s, payload, keys).catch(() => "failed" as const) })));
    const gone = results.filter((r) => r.result === "gone").map((r) => r.id);
    if (gone.length) await db.delete(pushSubscription).where(inArray(pushSubscription.id, gone));
    sent = results.filter((r) => r.result === "sent").length;
  }
  // Delivery is best effort per device; the activity is done once fanned out.
  await db
    .update(activity)
    .set({ notifiedAt: new Date() })
    .where(and(eq(activity.spaceId, message.spaceId), eq(activity.seq, message.seq)));
  return { sent };
}

/**
 * The activity's optional push extras (data.push): the page to open, kept
 * inside the space, and a thumbnail URL for an image that is still attached
 * (one released since, e.g. by undo, is left out). The URL is same-origin and
 * checks membership like any blob read.
 */
async function pushExtras(env: Env, spaceId: string, data: string): Promise<{ path?: string; image?: string }> {
  let push: { imageBlobId?: unknown; path?: unknown } | undefined;
  try {
    push = (JSON.parse(data) as { push?: typeof push }).push;
  } catch {
    return {};
  }
  if (!push) return {};
  const extras: { path?: string; image?: string } = {};
  if (typeof push.path === "string" && /^[/?]?$/.test(push.path.slice(`/spaces/${spaceId}`.length, `/spaces/${spaceId}`.length + 1)) && push.path.startsWith(`/spaces/${spaceId}`)) extras.path = push.path;
  if (typeof push.imageBlobId === "string") {
    const ref = await createDb(env)
      .select({ blobId: blobRef.blobId })
      .from(blobRef)
      .where(and(eq(blobRef.blobId, push.imageBlobId), eq(blobRef.spaceId, spaceId), isNull(blobRef.releasedAt)))
      .get();
    if (ref) extras.image = blobUrl(spaceId, ref.blobId, "thumb");
  }
  return extras;
}

/** Outbox sweep: re-enqueue activity whose enqueue failed, and expire idempotency keys. */
export async function sweepOutbox(env: Env) {
  const db = createDb(env);
  const now = Date.now();
  const stuck = await db
    .select({ spaceId: activity.spaceId, seq: activity.seq })
    .from(activity)
    .where(and(eq(activity.notify, true), isNull(activity.notifiedAt), lt(activity.at, new Date(now - 60_000)), gt(activity.at, new Date(now - 24 * 3600_000))))
    .limit(500);
  for (const item of stuck) await enqueueNotification(env, item.spaceId, item.seq);
  await db.delete(idempotencyKey).where(lt(idempotencyKey.createdAt, new Date(now - IDEMPOTENCY_TTL_MS)));
  return { requeued: stuck.length };
}
