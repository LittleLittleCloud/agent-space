import type { Env } from "../env";
import type { ReminderDue } from "../platform/space-type";

export async function enqueueReminder(env: Env, spaceId: string, key: string) {
  try {
    await env.NOTIFY_QUEUE.send({ kind: "reminder", spaceId, key });
  } catch (error) {
    // The row is stored; the next sweep re-enqueues it.
    console.error("reminder enqueue failed", error);
  }
}

/** Stores a reminder and queues its push, once per (space, key). Returns false if it was stored before. */
export async function addReminder(env: Env, spaceId: string, r: ReminderDue, now: Date): Promise<boolean> {
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO reminder (space_id, key, kind, due_at, title, body, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING key`,
  )
    .bind(spaceId, r.key, r.kind, r.dueAt.getTime(), r.title, r.body, r.url, now.getTime())
    .first<{ key: string }>();
  if (!inserted) return false;
  await enqueueReminder(env, spaceId, r.key);
  return true;
}
