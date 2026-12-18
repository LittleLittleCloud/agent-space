import { and, eq, inArray } from "drizzle-orm";
import * as z from "zod/v4";

import { type Connector, connectorById, type TokenResponse } from "../connectors";
import { createDb } from "../db/client";
import { pushSubscription, userConnection } from "../db/schema";
import type { Env } from "../env";
import { randomToken, sha256 } from "../lib/crypto";
import { vapidKeys } from "../push/notify";
import { sendPush } from "../push/webpush";
import { SpaceError } from "./errors";
import { CONNECTION_LIMITS, decryptSecret, encryptSecret } from "./service-connections";

/**
 * Signing in to a service for a connection (#129), and keeping its access token fresh.
 * The tokens are stored like an API key: encrypted, never shown, sent only to the connector's
 * hosts. The access token is refreshed by one run at a time per connection (a lease in D1):
 * a service that rotates refresh tokens may revoke them all when one is used twice.
 */

/** How long a sign-in may take. */
const STATE_TTL_S = 600;
/** Refresh this long before the access token expires. */
const EARLY_MS = 60_000;
/** One refresh may hold the lease this long. */
const LEASE_MS = 15_000;
/** How long a run waits for another run's refresh. */
const WAIT_MS = 8_000;

const stateKey = (state: string) => `connector-oauth:${state}`;
export const oauthCallbackUrl = (env: Env) => `${env.APP_URL.replace(/\/$/, "")}/connections/oauth/callback`;

type Pending = { userId: string; connector: string; name: string; scopes: string[]; verifier: string; connectionId: string | null };
type Tokens = { access_token: string; refresh_token: string | null };

const startInput = z.object({
  connector: z.string(),
  name: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "use 1–40 lowercase letters, digits and -").optional(),
  scopes: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  /** Sign in again for this connection: same name, same apps. */
  connectionId: z.string().optional(),
});

function configured(env: Env, connector: Connector) {
  const clientId = connector.clientId(env);
  const clientSecret = connector.clientSecret(env);
  if (!clientId || !clientSecret) throw new SpaceError("unavailable", `${connector.name} sign-in is not set up on this server.`);
  return { clientId, clientSecret };
}

/** Where to send the browser to sign in. The answer comes back to oauthCallbackUrl. */
export async function startOAuth(env: Env, userId: string, input: unknown): Promise<{ url: string }> {
  const parsed = startInput.safeParse(input);
  if (!parsed.success) throw new SpaceError("invalid_input", z.prettifyError(parsed.error));
  const data = parsed.data;
  let connector = connectorById(data.connector);
  let name = data.name ?? `${data.connector}-main`;
  let scopes = data.scopes;
  if (data.connectionId) {
    const row = await createDb(env).select().from(userConnection).where(and(eq(userConnection.id, data.connectionId), eq(userConnection.userId, userId))).get();
    if (!row || row.auth !== "oauth") throw new SpaceError("not_found", "No such connection.");
    connector = connectorById(row.connector);
    name = row.name;
    scopes ??= row.scopes?.split(" ").filter(Boolean);
  }
  if (!connector) throw new SpaceError("invalid_input", `Unknown service "${data.connector}".`);
  const { clientId } = configured(env, connector);
  const asked = [...new Set([...(scopes ?? connector.scopes), ...connector.requiredScopes])];
  const state = randomToken();
  const verifier = randomToken(48);
  const pending: Pending = { userId, connector: connector.id, name, scopes: asked, verifier, connectionId: data.connectionId ?? null };
  await env.OAUTH_KV.put(stateKey(state), JSON.stringify(pending), { expirationTtl: STATE_TTL_S });
  const url = new URL(connector.authorizeUrl);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: oauthCallbackUrl(env),
    scope: asked.join(" "),
    state,
    code_challenge: await sha256(verifier),
    code_challenge_method: "S256",
    ...connector.authorizeParams,
  }).toString();
  return { url: url.toString() };
}

async function tokenRequest(connector: Connector, env: Env, params: Record<string, string>): Promise<{ ok: true; token: TokenResponse } | { ok: false; status: number; error: string }> {
  const { clientId, clientSecret } = configured(env, connector);
  let response: Response;
  try {
    response = await fetch(connector.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ ...params, client_id: clientId, client_secret: clientSecret }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    return { ok: false, status: 0, error: error instanceof Error ? error.message : String(error) };
  }
  const body = (await response.json().catch(() => null)) as (TokenResponse & { error?: string }) | null;
  if (!response.ok || !body?.access_token) return { ok: false, status: response.status, error: body?.error ?? `HTTP ${response.status}` };
  return { ok: true, token: body };
}

const expiry = (token: TokenResponse, now: number) => (token.expires_in ? new Date(now + token.expires_in * 1000) : null);

/** The service sent the browser back: trade the code for tokens and save the connection. */
export async function finishOAuth(env: Env, userId: string, query: { code?: string | undefined; state?: string | undefined; error?: string | undefined }): Promise<{ name: string }> {
  if (!query.state) throw new SpaceError("invalid_input", "The sign-in answer has no state.");
  const key = stateKey(query.state);
  const raw = await env.OAUTH_KV.get(key);
  // One use only, and only by who started it.
  await env.OAUTH_KV.delete(key);
  const pending = raw ? (JSON.parse(raw) as Pending) : null;
  if (!pending || pending.userId !== userId) throw new SpaceError("invalid_input", "This sign-in expired or was started by someone else. Start it again.");
  if (query.error || !query.code) throw new SpaceError("invalid_input", `The service did not connect: ${query.error ?? "no code"}.`);
  const connector = connectorById(pending.connector)!;
  const now = Date.now();
  const exchanged = await tokenRequest(connector, env, {
    grant_type: "authorization_code",
    code: query.code,
    redirect_uri: oauthCallbackUrl(env),
    code_verifier: pending.verifier,
  });
  if (!exchanged.ok) throw new SpaceError("unavailable", `${connector.name} refused the sign-in: ${exchanged.error}.`);
  const token = exchanged.token;
  const tokens: Tokens = { access_token: token.access_token, refresh_token: token.refresh_token ?? null };
  const fields = {
    scopes: token.scope ?? pending.scopes.join(" "),
    account: connector.account?.(token) ?? null,
    expiresAt: expiry(token, now),
    status: "ok",
    refreshUntil: null,
    updatedAt: new Date(now),
  };
  const db = createDb(env);
  if (pending.connectionId) {
    const row = await db.select().from(userConnection).where(and(eq(userConnection.id, pending.connectionId), eq(userConnection.userId, userId))).get();
    if (!row) throw new SpaceError("not_found", "The connection was removed while you signed in.");
    await db
      .update(userConnection)
      .set({ ...fields, account: fields.account ?? row.account, secret: await encryptSecret(env, row.id, JSON.stringify(tokens)), secretVersion: row.secretVersion + 1 })
      .where(eq(userConnection.id, row.id));
    return { name: row.name };
  }
  const count = (await db.select({ id: userConnection.id }).from(userConnection).where(eq(userConnection.userId, userId))).length;
  if (count >= CONNECTION_LIMITS.perUser) throw new SpaceError("quota_exceeded", `You can have at most ${CONNECTION_LIMITS.perUser} connections.`);
  const id = crypto.randomUUID();
  try {
    await db.insert(userConnection).values({
      id,
      userId,
      name: pending.name,
      connector: connector.id,
      auth: "oauth",
      hosts: JSON.stringify(connector.hosts),
      secret: await encryptSecret(env, id, JSON.stringify(tokens)),
      secretVersion: 1,
      createdAt: new Date(now),
      ...fields,
    });
  } catch (error) {
    if (/UNIQUE|user_connection_name_idx/.test(`${String(error)} ${String((error as { cause?: unknown }).cause)}`)) {
      throw new SpaceError("conflict", `You already have a connection named "${pending.name}". Remove it or pick another name.`);
    }
    throw error;
  }
  return { name: pending.name };
}

const MESSAGES = {
  en: (name: string) => ({ title: "Connection needs you", body: `${name} has to be connected again. Apps that use it fail until then.` }),
  "zh-CN": (name: string) => ({ title: "连接需要处理", body: `${name} 需要重新连接，在此之前用到它的应用都会失败。` }),
};

/** Tells the owner of a connection, once, that it stopped working. Best effort. */
async function pushReconnect(env: Env, userId: string, name: string, locale: "en" | "zh-CN") {
  const keys = vapidKeys(env);
  if (!keys) return;
  const db = createDb(env);
  const subscriptions = await db.select().from(pushSubscription).where(eq(pushSubscription.userId, userId));
  const payload = { ...MESSAGES[locale](name), url: "/settings", tag: `connection-${name}` };
  const results = await Promise.all(subscriptions.map(async (s) => ({ id: s.id, result: await sendPush(s, payload, keys).catch(() => "failed" as const) })));
  const gone = results.filter((r) => r.result === "gone").map((r) => r.id);
  if (gone.length) await db.delete(pushSubscription).where(inArray(pushSubscription.id, gone));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A usable access token for an OAuth connection, refreshed if it is about to expire. Only the
 * run holding the lease refreshes; the others wait for its result. A refused refresh marks the
 * connection to reconnect and tells its owner.
 */
export async function oauthAccessToken(env: Env, connectionId: string, locale: "en" | "zh-CN"): Promise<string> {
  const db = createDb(env);
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const row = await db.select().from(userConnection).where(eq(userConnection.id, connectionId)).get();
    if (!row) throw new Error("the connection was removed");
    if (row.status !== "ok") throw new Error(`${row.name} needs to be connected again; its owner can do it under Settings → Connections`);
    const tokens = JSON.parse(await decryptSecret(env, row.id, row.secret)) as Tokens;
    const now = Date.now();
    const expires = row.expiresAt?.getTime() ?? Infinity;
    if (expires > now + EARLY_MS) return tokens.access_token;
    if (!tokens.refresh_token) {
      if (expires > now) return tokens.access_token;
      throw new Error(`${row.name} has expired and cannot renew itself; its owner can connect it again under Settings → Connections`);
    }

    const lease = await env.DB.prepare(
      "UPDATE user_connection SET refresh_until = ? WHERE id = ? AND secret_version = ? AND (refresh_until IS NULL OR refresh_until < ?)",
    )
      .bind(now + LEASE_MS, row.id, row.secretVersion, now)
      .run();
    if (!lease.meta.changes) {
      // Another run is refreshing. The current token may still be good for a few seconds.
      if (expires > now + 5_000) return tokens.access_token;
      if (Date.now() > deadline) throw new Error(`${row.name} is being renewed; try again in a moment`);
      await sleep(200);
      continue;
    }

    const connector = connectorById(row.connector);
    if (!connector) throw new Error(`${row.name}: unknown service ${row.connector}`);
    const refreshed = await tokenRequest(connector, env, { grant_type: "refresh_token", refresh_token: tokens.refresh_token });
    if (!refreshed.ok) {
      if (refreshed.status === 400 || refreshed.status === 401) {
        // The service will not renew it (revoked, expired, password changed): only the user can fix it.
        await env.DB.prepare("UPDATE user_connection SET status = 'reconnect', refresh_until = NULL, updated_at = ? WHERE id = ? AND secret_version = ?")
          .bind(Date.now(), row.id, row.secretVersion)
          .run();
        await pushReconnect(env, row.userId, row.name, locale).catch((error) => console.error("reconnect push failed", error));
        throw new Error(`${row.name} needs to be connected again (${refreshed.error}); its owner has been told`);
      }
      await env.DB.prepare("UPDATE user_connection SET refresh_until = NULL WHERE id = ?").bind(row.id).run();
      throw new Error(`${row.name} could not be renewed right now (${refreshed.error}); try again`);
    }
    const next: Tokens = { access_token: refreshed.token.access_token, refresh_token: refreshed.token.refresh_token ?? tokens.refresh_token };
    const saved = await env.DB.prepare(
      "UPDATE user_connection SET secret = ?, secret_version = secret_version + 1, expires_at = ?, refresh_until = NULL, updated_at = ? WHERE id = ? AND secret_version = ?",
    )
      .bind(await encryptSecret(env, row.id, JSON.stringify(next)), expiry(refreshed.token, Date.now())?.getTime() ?? null, Date.now(), row.id, row.secretVersion)
      .run();
    // Reconnected meanwhile: that newer sign-in wins; read it.
    if (!saved.meta.changes) continue;
    return next.access_token;
  }
}
