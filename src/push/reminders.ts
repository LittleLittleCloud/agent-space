import { and, asc, eq, gt, inArray, isNull, lt, lte, sql } from "drizzle-orm";

import { createDb } from "../db/client";
import { membership, notificationPref, pushSubscription, reminder, space } from "../db/schema";
import type { Env } from "../env";
import { inQuietHours, spaceMinuteOfDay } from "../lib/time";
import type { ReminderDue } from "../platform/space-type";
import { toRecord } from "../platform/spaces";
import { spaceTypes } from "../spaces/registry";
import { vapidKeys, type PushSender } from "./notify";
import { sendPush } from "./webpush";

/** Spaces handled per cron run; the least recently swept go first. */
export const SWEEP_BATCH = 200;
/** A space swept for the first time looks back this far, so a new space gets no backlog. */
const FIRST_WINDOW_MS = 10 * 60_000;
/** Reminders not delivered within this time are dropped: yesterday's to-dos are noise. */
export const REMINDER_TTL_MS = 24 * 3600_000;
const RETENTION_MS = 90 * 24 * 3600_000;

const enqueue = async (env: Env, spaceId: string, key: string) => {
  try {
    await env.NOTIFY_QUEUE.send({ kind: "reminder", spaceId, key });
  } catch (error) {
    // The row is stored; the next sweep re-enqueues it.
    console.error("reminder enqueue failed", error);
  }
};

/**
 * Cron: asks each space type for reminders due since the space was last swept,
 * stores new ones (the (space, key) primary key deduplicates) and queues them.
 * Also re-queues stuck rows, expires stale ones and prunes old ones.
 */
export async function sweepReminders(env: Env, now = new Date()) {
  const db = createDb(env);
  const types = [...spaceTypes.values()].filter((t) => t.reminders);
  let created = 0;
  if (types.length) {
    const rows = await db
      .select()
      .from(space)
      .where(inArray(space.type, types.map((t) => t.id)))
      .orderBy(sql`${space.remindersSweptAt} IS NOT NULL`, asc(space.remindersSweptAt))
      .limit(SWEEP_BATCH);
    for (const row of rows) {
      const type = spaceTypes.get(row.type)!;
      const from = row.remindersSweptAt ?? new Date(now.getTime() - FIRST_WINDOW_MS);
      if (from.getTime() >= now.getTime()) continue;
      try {
        const due: ReminderDue[] = await type.reminders!({ env, db, space: toRecord(row), now }, { from, to: now });
        for (const r of due) {
          if (r.dueAt.getTime() <= from.getTime() || r.dueAt.getTime() > now.getTime()) continue;
          const inserted = await env.DB.prepare(
            `INSERT OR IGNORE INTO reminder (space_id, key, kind, due_at, title, body, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING key`,
          )
            .bind(row.id, r.key, r.kind, r.dueAt.getTime(), r.title, r.body, r.url, now.getTime())
            .first<{ key: string }>();
          if (inserted) {
            created += 1;
            await enqueue(env, row.id, r.key);
          }
        }
        await db.update(space).set({ remindersSweptAt: now }).where(eq(space.id, row.id));
      } catch (error) {
        // One broken space must not stop the others; its window is retried next run.
        console.error("reminder sweep failed", row.id, error);
      }
    }
  }

  const stale = new Date(now.getTime() - REMINDER_TTL_MS);
  const stuck = await db
    .select({ spaceId: reminder.spaceId, key: reminder.key })
    .from(reminder)
    .where(and(isNull(reminder.sentAt), lte(reminder.dueAt, new Date(now.getTime() - 60_000)), gt(reminder.dueAt, stale)))
    .limit(500);
  for (const r of stuck) await enqueue(env, r.spaceId, r.key);
  await db.update(reminder).set({ sentAt: now }).where(and(isNull(reminder.sentAt), lte(reminder.dueAt, stale)));
  await db.delete(reminder).where(lt(reminder.createdAt, new Date(now.getTime() - RETENTION_MS)));
  return { created, requeued: stuck.length };
}

/**
 * Queue consumer: pushes one reminder to every member (no one is excluded,
 * unlike activity), skipping members who muted the space, turned the kind
 * off, or are in quiet hours. Idempotent through sent_at.
 */
export async function dispatchReminder(env: Env, message: { spaceId: string; key: string }, send: PushSender = sendPush, now = new Date()) {
  const db = createDb(env);
  const row = await db
    .select({ reminder, timezone: space.timezone })
    .from(reminder)
    .innerJoin(space, eq(space.id, reminder.spaceId))
    .where(and(eq(reminder.spaceId, message.spaceId), eq(reminder.key, message.key)))
    .get();
  if (!row || row.reminder.sentAt) return { sent: 0 };

  const keys = vapidKeys(env);
  let sent = 0;
  if (keys && now.getTime() - row.reminder.dueAt.getTime() < REMINDER_TTL_MS) {
    const minute = spaceMinuteOfDay(now, row.timezone);
    const members = await db
      .select({
        userId: membership.userId,
        enabled: notificationPref.enabled,
        quietStart: notificationPref.quietStart,
        quietEnd: notificationPref.quietEnd,
        kinds: notificationPref.reminderKinds,
      })
      .from(membership)
      .leftJoin(notificationPref, and(eq(notificationPref.userId, membership.userId), eq(notificationPref.spaceId, membership.spaceId)))
      .where(eq(membership.spaceId, message.spaceId));
    const userIds = members
      .filter((m) => m.enabled !== false)
      .filter((m) => (JSON.parse(m.kinds ?? "{}") as Record<string, boolean>)[row.reminder.kind] !== false)
      .filter((m) => !inQuietHours(minute, m.quietStart ?? null, m.quietEnd ?? null))
      .map((m) => m.userId);
    const subscriptions = userIds.length ? await db.select().from(pushSubscription).where(inArray(pushSubscription.userId, userIds)) : [];
    const payload = {
      title: row.reminder.title,
      body: row.reminder.body,
      url: row.reminder.url,
      // One tag per kind: a reminder never replaces a family member's log or a reminder of another kind.
      tag: `space-${message.spaceId}-reminder-${row.reminder.kind}`,
    };
    const results = await Promise.all(subscriptions.map(async (s) => ({ id: s.id, result: await send(s, payload, keys).catch(() => "failed" as const) })));
    const gone = results.filter((r) => r.result === "gone").map((r) => r.id);
    if (gone.length) await db.delete(pushSubscription).where(inArray(pushSubscription.id, gone));
    sent = results.filter((r) => r.result === "sent").length;
  }
  await db
    .update(reminder)
    .set({ sentAt: now })
    .where(and(eq(reminder.spaceId, message.spaceId), eq(reminder.key, message.key)));
  return { sent };
}
