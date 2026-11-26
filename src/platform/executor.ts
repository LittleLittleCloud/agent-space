import { and, eq } from "drizzle-orm";
import * as z from "zod/v4";

import { createDb } from "../db/client";
import { idempotencyKey } from "../db/schema";
import type { Env } from "../env";
import { ingestBlobInputs, type ResultImage, splitImages } from "./blobs";
import { SpaceError } from "./errors";
import { hasRole } from "./roles";
import type { Actor, SpaceRecord, SpaceTool, ToolContext } from "./space-type";

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export type ToolOutcome = {
  result: unknown;
  /** Space seq after this write; absent for reads. */
  seq?: number;
  /** True when clientRequestId matched an earlier call and nothing was written. */
  replayed?: boolean;
  /** Images a read tool attached with withImages(); MCP sends them as image content. */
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

  // Files passed inline (blobInput fields) become staged blobs; plan() sees their ids.
  await ingestBlobInputs(env, space, actor, tool, args as Record<string, unknown>, ctx.now);
  const plan = await tool.plan(ctx, args);
  if ("noWrite" in plan) return { result: plan.result };
  const at = ctx.now.getTime();
  const statements: D1PreparedStatement[] = [
    env.DB.prepare("UPDATE space SET seq = seq + 1 WHERE id = ?").bind(space.id),
    ...plan.statements,
    env.DB.prepare(
      `INSERT INTO activity (space_id, seq, actor_user_id, connection_id, via, tool, entity_type, entity_id, action, summary, data, notify, at)
       VALUES (?, (SELECT seq FROM space WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
    ).bind(
      space.id,
      space.id,
      actor.userId,
      actor.connectionId,
      actor.via,
      tool.name,
      plan.activity.entityType,
      plan.activity.entityId,
      plan.activity.action,
      plan.activity.summary,
      JSON.stringify(plan.activity.data ?? {}),
      plan.activity.notify ? 1 : 0,
      at,
    ),
  ];
  if (clientRequestId) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO idempotency_key (space_id, client_request_id, actor_user_id, tool, response, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(space.id, clientRequestId, actor.userId, tool.name, JSON.stringify(plan.result ?? null), at),
    );
  }

  let results: D1Result[];
  try {
    results = await env.DB.batch(statements);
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
  const seq = (results[plan.statements.length + 1]?.results[0] as { seq: number } | undefined)?.seq;
  if (seq === undefined) throw new Error("Activity insert returned no seq");

  if (plan.activity.notify) await enqueueNotification(env, space.id, seq);
  return { result: plan.result, seq };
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
