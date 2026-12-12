import { and, eq } from "drizzle-orm";
import * as z from "zod/v4";

import { createDb } from "../db/client";
import { idempotencyKey } from "../db/schema";
import type { Env } from "../env";
import { ingestBlobInputs, type ResultImage, splitImages } from "./blobs";
import { SpaceError } from "./errors";
import { hasRole } from "./roles";
import type { ActivityRecord, Actor, SpaceRecord, SpaceTool, ToolContext } from "./space-type";

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export type ToolOutcome = {
  result: unknown;
  /** Space seq after this write; absent for reads. */
  seq?: number;
  /** True when clientRequestId matched an earlier call and nothing was written. */
  replayed?: boolean;
  /** Images a read tool attached with withImages() or an action returned; MCP sends them as image content. */
  images?: ResultImage[];
};

export const clientRequestIdSchema = z
  .string()
  .min(1)
  .max(128)
  .describe(
    "Optional idempotency key you generate (e.g. a UUID). Retrying with the same key returns the first result and writes nothing.",
  );

function parseInput(tool: SpaceTool, input: unknown) {
  const parsed = z.object(tool.input).strict().safeParse(input ?? {});
  if (!parsed.success) {
    throw new SpaceError("invalid_input", z.prettifyError(parsed.error));
  }
  return parsed.data;
}

/**
 * Runs one space tool for one actor. The single place that enforces minRole,
 * idempotency, the seq counter, activity attribution and the notification
 * outbox. Types only describe what to read or write.
 */
export async function executeTool(
  env: Env,
  space: SpaceRecord,
  actor: Actor,
  tool: SpaceTool,
  input: unknown,
  clientRequestId?: string,
): Promise<ToolOutcome> {
  if (!hasRole(actor.role, tool.minRole)) {
    throw new SpaceError(
      "forbidden",
      `${tool.name} requires the ${tool.minRole} role; you are ${actor.role} in "${space.name}".`,
    );
  }
  const args = parseInput(tool, input);
  const db = createDb(env);
  const ctx: ToolContext = { env, db, space, actor, now: new Date() };

  if (tool.kind === "read") {
    const { result, images } = splitImages(await tool.run(ctx, args));
    return images.length ? { result, images } : { result };
  }

  if (clientRequestId) {
    const prior = await findReplay(env, space.id, clientRequestId, actor, tool.name);
    if (prior) return prior;
  }

  if (tool.kind === "action") {
    const outcome = await tool.run(ctx, args);
    const images = outcome.images?.length ? { images: outcome.images } : {};
    if (!outcome.activity) return { result: outcome.result, ...images };
    try {
      const seq = await commitActivity(env, space, actor, tool.name, outcome.activity, ctx.now, [], { clientRequestId, result: outcome.result });
      return { result: outcome.result, seq, ...images };
    } catch (error) {
      // The action itself already ran; a lost race on the key still returns its result.
      if (clientRequestId && /idempotency_key/.test(String(error))) return { result: outcome.result, ...images };
      throw error;
    }
  }

  // Files passed inline (blobInput fields) become staged blobs; plan() sees their ids.
  await ingestBlobInputs(env, space, actor, tool, args as Record<string, unknown>, ctx.now);
  const plan = await tool.plan(ctx, args);
  if ("noWrite" in plan) return { result: plan.result };
  try {
    const seq = await commitActivity(env, space, actor, tool.name, plan.activity, ctx.now, plan.statements, { clientRequestId, result: plan.result });
    return { result: plan.result, seq };
  } catch (error) {
    // A concurrent call with the same key won the race; the whole batch rolled back.
    if (clientRequestId && /idempotency_key/.test(String(error))) {
      const prior = await findReplay(env, space.id, clientRequestId, actor, tool.name);
      if (prior) return prior;
    }
    // Another write attached the same file first (blob_ref's primary key).
    if (/blob_ref/.test(String(error))) {
      throw new SpaceError("conflict", "A file in this request was just attached to another record.");
    }
    throw error;
  }
}

/**
 * Records one change atomically: the type's statements, the seq increment, the
 * activity row and (optionally) the idempotency record. Enqueues the push
 * notification when the activity asks for one. Returns the new seq.
 */
export async function commitActivity(
  env: Env,
  space: Pick<SpaceRecord, "id">,
  actor: Pick<Actor, "userId" | "connectionId" | "via">,
  toolName: string,
  activity: ActivityRecord,
  now: Date,
  statements: D1PreparedStatement[] = [],
  idempotency?: { clientRequestId: string | undefined; result: unknown },
): Promise<number> {
  const at = now.getTime();
  const batch: D1PreparedStatement[] = [
    env.DB.prepare("UPDATE space SET seq = seq + 1 WHERE id = ?").bind(space.id),
    ...statements,
    env.DB.prepare(
      `INSERT INTO activity (space_id, seq, actor_user_id, connection_id, via, tool, entity_type, entity_id, action, summary, data, notify, at)
       VALUES (?, (SELECT seq FROM space WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
    ).bind(
      space.id,
      space.id,
      actor.userId,
      actor.connectionId,
      actor.via,
      toolName,
      activity.entityType,
      activity.entityId,
      activity.action,
      activity.summary,
      JSON.stringify(activity.data ?? {}),
      activity.notify ? 1 : 0,
      at,
    ),
  ];
  if (idempotency?.clientRequestId) {
    batch.push(
      env.DB.prepare(
        "INSERT INTO idempotency_key (space_id, client_request_id, actor_user_id, tool, response, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(space.id, idempotency.clientRequestId, actor.userId, toolName, JSON.stringify(idempotency.result ?? null), at),
    );
  }
  const results = await env.DB.batch(batch);
  const seq = (results[statements.length + 1]?.results[0] as { seq: number } | undefined)?.seq;
  if (seq === undefined) throw new Error("Activity insert returned no seq");
  if (activity.notify) await enqueueNotification(env, space.id, seq);
  return seq;
}

async function findReplay(
  env: Env,
  spaceId: string,
  clientRequestId: string,
  actor: Actor,
  toolName: string,
): Promise<ToolOutcome | null> {
  const prior = await createDb(env)
    .select()
    .from(idempotencyKey)
    .where(and(eq(idempotencyKey.spaceId, spaceId), eq(idempotencyKey.clientRequestId, clientRequestId)))
    .get();
  if (!prior || prior.createdAt.getTime() < Date.now() - IDEMPOTENCY_TTL_MS) return null;
  if (prior.actorUserId !== actor.userId || prior.tool !== toolName) {
    throw new SpaceError("conflict", "clientRequestId was already used for a different call; generate a new one.");
  }
  return { result: JSON.parse(prior.response) as unknown, replayed: true };
}

export async function enqueueNotification(env: Env, spaceId: string, seq: number) {
  try {
    await env.NOTIFY_QUEUE.send({ spaceId, seq });
  } catch (error) {
    // The write already committed; the outbox sweep re-enqueues undelivered activity.
    console.error("notify enqueue failed", error);
  }
}
