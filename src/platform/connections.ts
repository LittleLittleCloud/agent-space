import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";

import { createDb } from "../db/client";
import { agentConnection, space } from "../db/schema";
import type { Env } from "../env";
import { SpaceError } from "./errors";

/** Props carried inside every OAuth token the platform issues. */
export type McpAuthProps = {
  userId: string;
  connectionId: string;
  clientName: string;
  /** null = root grant: every space the user belongs to, now and later. */
  spaceId: string | null;
};

/** Enough to find a connection: its id, and whose it must be. */
type ConnectionKey = Pick<McpAuthProps, "userId" | "connectionId">;

const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export async function createConnection(
  env: Env,
  input: { userId: string; clientId: string; clientName: string; spaceId: string | null },
) {
  const id = crypto.randomUUID();
  await createDb(env).insert(agentConnection).values({ id, ...input, createdAt: new Date() });
  return id;
}

/**
 * Marks a connection used once its authorization code is exchanged. Until then it is only
 * an approved consent (the client may never redeem it) and is not listed.
 */
export async function activateConnection(env: Env, props: ConnectionKey) {
  await createDb(env)
    .update(agentConnection)
    .set({ lastUsedAt: new Date() })
    .where(and(eq(agentConnection.id, props.connectionId), eq(agentConnection.userId, props.userId), isNull(agentConnection.lastUsedAt)));
}

/** Returns the live connection, or null once revoked; refreshes last_used_at at most every 5 minutes. */
export async function checkConnection(env: Env, props: ConnectionKey) {
  const db = createDb(env);
  const row = await db
    .select()
    .from(agentConnection)
    .where(and(eq(agentConnection.id, props.connectionId), eq(agentConnection.userId, props.userId), isNull(agentConnection.revokedAt)))
    .get();
  if (!row) return null;
  const now = Date.now();
  if (!row.lastUsedAt || now - row.lastUsedAt.getTime() > TOUCH_INTERVAL_MS) {
    await db.update(agentConnection).set({ lastUsedAt: new Date(now) }).where(eq(agentConnection.id, row.id));
  }
  return row;
}

export async function listConnections(env: Env, userId: string) {
  return createDb(env)
    .select({
      id: agentConnection.id,
      clientName: agentConnection.clientName,
      spaceId: agentConnection.spaceId,
      spaceName: space.name,
      createdAt: agentConnection.createdAt,
      lastUsedAt: agentConnection.lastUsedAt,
    })
    .from(agentConnection)
    .leftJoin(space, eq(space.id, agentConnection.spaceId))
    // Never-used rows are consents whose code was never exchanged: nothing to revoke there.
    .where(and(eq(agentConnection.userId, userId), isNull(agentConnection.revokedAt), isNotNull(agentConnection.lastUsedAt)))
    .orderBy(desc(agentConnection.createdAt));
}

/** Revokes the connection row (checked on every MCP call) and its OAuth grants (so refresh fails too). */
export async function revokeConnection(env: Env, userId: string, connectionId: string) {
  const db = createDb(env);
  const updated = await db
    .update(agentConnection)
    .set({ revokedAt: new Date() })
    .where(and(eq(agentConnection.id, connectionId), eq(agentConnection.userId, userId), isNull(agentConnection.revokedAt)))
    .returning({ id: agentConnection.id });
  if (!updated.length) throw new SpaceError("not_found", "Connection not found");

  if (env.AUTH) {
    // The row above already ended access, so a failure here is not the user's problem.
    try {
      await env.AUTH.revokeGrants({ userId, resource: `${env.APP_URL.replace(/\/$/, "")}/mcp`, reference: connectionId });
    } catch (error) {
      console.error("revoking the grant at auth failed", error);
    }
    return;
  }

  let cursor: string | undefined;
  do {
    const page = await env.OAUTH_PROVIDER.listUserGrants(userId, cursor ? { cursor } : {});
    for (const grant of page.items) {
      if ((grant.metadata as { connectionId?: string } | null)?.connectionId === connectionId) {
        await env.OAUTH_PROVIDER.revokeGrant(grant.id, userId);
      }
    }
    cursor = page.cursor;
  } while (cursor);
}
