import { and, asc, eq, inArray } from "drizzle-orm";
import * as z from "zod/v4";

import { createDb } from "../db/client";
import { membership, space, spaceConnection, userConnection } from "../db/schema";
import type { Env } from "../env";
import { base64UrlDecode, base64UrlEncode } from "../lib/crypto";
import { SpaceError } from "./errors";
import { FETCH_LIMITS, hostProblem, type OutboundSecrets } from "./outbound";
import type { Actor } from "./space-type";

/**
 * Connections to outside services (#129). A user adds an account once under Settings →
 * Connections; the owner of an app space picks which of their connections the app may use.
 * App code asks for one with ctx.secret(name) and gets a placeholder; Outbound puts the real
 * secret in a request header only for that connection's hosts. The secret never reaches app
 * code, the page, an agent or the web app after it was saved.
 */

export const CONNECTION_LIMITS = { perUser: 50, perSpace: 20, secretChars: 8 * 1024 } as const;

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** A connection as the user who owns it sees it. Never the secret. */
export type ConnectionView = {
  id: string;
  name: string;
  connector: string;
  auth: string;
  hosts: string[];
  account: string | null;
  scopes: string | null;
  status: string;
  createdAt: number;
};

const view = (row: typeof userConnection.$inferSelect): ConnectionView => ({
  id: row.id,
  name: row.name,
  connector: row.connector,
  auth: row.auth,
  hosts: JSON.parse(row.hosts) as string[],
  account: row.account,
  scopes: row.scopes,
  status: row.status,
  createdAt: row.createdAt.getTime(),
});

// ---------------------------------------------------------------------------
// Encryption at rest: AES-GCM with a key derived from CONNECTIONS_SECRET, bound to the row's id.
// ---------------------------------------------------------------------------

const keys = new Map<string, Promise<CryptoKey>>();

function secretKey(env: Env): Promise<CryptoKey> {
  const material = env.CONNECTIONS_SECRET;
  if (!material || material.length < 32) {
    throw new SpaceError("unavailable", "Connections are not set up on this server (CONNECTIONS_SECRET is missing).");
  }
  let key = keys.get(material);
  if (!key) {
    key = (async () => {
      const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(material), "HKDF", false, ["deriveKey"]);
      return crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: new TextEncoder().encode("agent-space connections v1") },
        base,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
    })();
    keys.set(material, key);
  }
  return key;
}

export async function encryptSecret(env: Env, connectionId: string, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(connectionId) },
    await secretKey(env),
    new TextEncoder().encode(plain),
  );
  return `v1.${base64UrlEncode(iv)}.${base64UrlEncode(sealed)}`;
}

export async function decryptSecret(env: Env, connectionId: string, stored: string): Promise<string> {
  const [version, iv, sealed] = stored.split(".");
  if (version !== "v1" || !iv || !sealed) throw new Error("Unknown secret format");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64UrlDecode(iv), additionalData: new TextEncoder().encode(connectionId) },
    await secretKey(env),
    base64UrlDecode(sealed),
  );
  return new TextDecoder().decode(plain);
}

// ---------------------------------------------------------------------------
// A user's connections (Settings → Connections)
// ---------------------------------------------------------------------------

const secretInput = z
  .string()
  .min(1)
  .max(CONNECTION_LIMITS.secretChars)
  // It goes into a header: a line break would start another one.
  .refine((s) => !/[\r\n\0]/.test(s), "must be one line");

const hostsInput = (appUrl: string) =>
  z
    .array(z.string().trim().toLowerCase())
    .min(1)
    .max(FETCH_LIMITS.hosts)
    .superRefine((hosts, ctx) => {
      for (const host of hosts) {
        const problem = hostProblem(host, appUrl);
        if (problem) ctx.addIssue({ code: "custom", message: `"${host}": ${problem}` });
      }
    });

const createInput = (appUrl: string) =>
  z.object({
    name: z.string().trim().regex(NAME, "use 1–40 lowercase letters, digits and -, starting with a letter or digit"),
    hosts: hostsInput(appUrl),
    account: z.string().trim().max(200).optional(),
    secret: secretInput,
  });

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new SpaceError("invalid_input", z.prettifyError(parsed.error));
  return parsed.data;
}

export async function listUserConnections(env: Env, userId: string): Promise<ConnectionView[]> {
  const rows = await createDb(env).select().from(userConnection).where(eq(userConnection.userId, userId)).orderBy(asc(userConnection.name));
  return rows.map(view);
}

/** Adds an API key the user pasted. Its hosts are the only ones it is ever sent to. */
export async function createApiKeyConnection(env: Env, userId: string, input: unknown): Promise<ConnectionView> {
  const data = parse(createInput(env.APP_URL), input);
  const db = createDb(env);
  const count = (await db.select({ id: userConnection.id }).from(userConnection).where(eq(userConnection.userId, userId))).length;
  if (count >= CONNECTION_LIMITS.perUser) throw new SpaceError("quota_exceeded", `You can have at most ${CONNECTION_LIMITS.perUser} connections.`);
  const id = crypto.randomUUID();
  const now = new Date();
  const row = {
    id,
    userId,
    name: data.name,
    connector: "custom",
    auth: "api_key",
    hosts: JSON.stringify([...new Set(data.hosts)]),
    account: data.account || null,
    scopes: null,
    secret: await encryptSecret(env, id, data.secret),
    secretVersion: 1,
    expiresAt: null,
    refreshUntil: null,
    status: "ok",
    createdAt: now,
    updatedAt: now,
  };
  try {
    await db.insert(userConnection).values(row);
  } catch (error) {
    // Drizzle wraps the driver's error; the constraint is named in its cause.
    if (/UNIQUE|user_connection_name_idx/.test(`${String(error)} ${String((error as { cause?: unknown }).cause)}`)) throw new SpaceError("conflict", `You already have a connection named "${data.name}".`);
    throw error;
  }
  return view(row);
}

async function ownConnection(env: Env, userId: string, id: string) {
  const row = await createDb(env).select().from(userConnection).where(and(eq(userConnection.id, id), eq(userConnection.userId, userId))).get();
  if (!row) throw new SpaceError("not_found", "No such connection.");
  return row;
}

/** Replaces a pasted API key, e.g. after rotating it at the service. */
export async function replaceApiKey(env: Env, userId: string, id: string, input: unknown): Promise<ConnectionView> {
  const row = await ownConnection(env, userId, id);
  if (row.auth !== "api_key") throw new SpaceError("invalid_input", "This connection signs in with the service; connect it again instead.");
  const { secret } = parse(z.object({ secret: secretInput }), input);
  const updated = { secret: await encryptSecret(env, id, secret), secretVersion: row.secretVersion + 1, status: "ok", updatedAt: new Date() };
  await createDb(env).update(userConnection).set(updated).where(eq(userConnection.id, id));
  return view({ ...row, ...updated });
}

/** Deletes the connection; every app that was allowed to use it loses it at once. */
export async function deleteUserConnection(env: Env, userId: string, id: string) {
  await ownConnection(env, userId, id);
  await createDb(env).delete(userConnection).where(eq(userConnection.id, id));
}

// ---------------------------------------------------------------------------
// An app's allowed list
// ---------------------------------------------------------------------------

async function ownerOf(env: Env, spaceId: string): Promise<string | null> {
  const row = await createDb(env)
    .select({ userId: membership.userId })
    .from(membership)
    .where(and(eq(membership.spaceId, spaceId), eq(membership.role, "owner")))
    .get();
  return row?.userId ?? null;
}

/** The owner's connections this space may use. Only the current owner's count: the list is theirs. */
export async function allowedConnections(env: Env, spaceId: string) {
  const owner = await ownerOf(env, spaceId);
  if (!owner) return [];
  return createDb(env)
    .select({ connection: userConnection })
    .from(spaceConnection)
    .innerJoin(userConnection, eq(userConnection.id, spaceConnection.connectionId))
    .where(and(eq(spaceConnection.spaceId, spaceId), eq(userConnection.userId, owner)))
    .orderBy(asc(userConnection.name))
    .then((rows) => rows.map((r) => r.connection));
}

/** For the owner's settings: their connections, and which of them the app may use. */
export async function spaceConnectionSettings(env: Env, actor: Actor, spaceId: string) {
  if (actor.role !== "owner") throw new SpaceError("forbidden", "Only the owner chooses the app's connections.");
  const [mine, allowed] = await Promise.all([listUserConnections(env, actor.userId), allowedConnections(env, spaceId)]);
  return { connections: mine, allowed: allowed.map((c) => c.id) };
}

/** Replaces the allowed list. Only the owner's own connections can be on it. */
export async function setSpaceConnections(env: Env, actor: Actor, spaceId: string, input: unknown) {
  if (actor.role !== "owner") throw new SpaceError("forbidden", "Only the owner chooses the app's connections.");
  const { ids } = parse(z.object({ ids: z.array(z.string()).max(CONNECTION_LIMITS.perSpace) }), input);
  const unique = [...new Set(ids)];
  const db = createDb(env);
  const typeRow = await db.select({ type: space.type }).from(space).where(eq(space.id, spaceId)).get();
  if (typeRow?.type !== "app") throw new SpaceError("invalid_input", "Only app spaces use connections.");
  const owned = unique.length
    ? await db.select({ id: userConnection.id }).from(userConnection).where(and(eq(userConnection.userId, actor.userId), inArray(userConnection.id, unique)))
    : [];
  if (owned.length !== unique.length) throw new SpaceError("not_found", "One of these is not a connection of yours.");
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM space_connection WHERE space_id = ?").bind(spaceId),
    ...unique.map((id) => env.DB.prepare("INSERT INTO space_connection (space_id, connection_id, created_at) VALUES (?, ?, ?)").bind(spaceId, id, now)),
  ]);
  return { allowed: unique };
}

/** Statement for transferOwnership: the new owner did not choose these, and the code may change hands. */
export const clearSpaceConnectionsStatement = (env: Env, spaceId: string) => env.DB.prepare("DELETE FROM space_connection WHERE space_id = ?").bind(spaceId);

/** What the owner's agent needs to write code against the allowed connections. Never the secret. */
export async function connectionsForCode(env: Env, spaceId: string) {
  return (await allowedConnections(env, spaceId)).map((c) => {
    const v = view(c);
    return { name: v.name, connector: v.connector, hosts: v.hosts, account: v.account, scopes: v.scopes, status: v.status };
  });
}

/**
 * The allowed connections for one run, keyed by name. A secret is decrypted only when a request
 * uses it, and at most once per run.
 */
export async function secretsForRun(env: Env, spaceId: string, nonce: string): Promise<OutboundSecrets | null> {
  const rows = await allowedConnections(env, spaceId);
  if (!rows.length) return null;
  const spaceRow = await createDb(env).select({ locale: space.locale }).from(space).where(eq(space.id, spaceId)).get();
  const locale = spaceRow?.locale ?? "en";
  const byName = new Map(
    rows.map((row) => {
      let plain: Promise<string> | undefined;
      const value = () => {
        if (row.status !== "ok") {
          return Promise.reject(new Error(`ctx.secret("${row.name}"): the connection needs to be connected again; its owner can do it under Settings → Connections`));
        }
        plain ??=
          row.auth === "oauth"
            ? import("./service-oauth").then((m) => m.oauthAccessToken(env, row.id, locale)).catch((error: unknown) => {
                throw new Error(`ctx.secret("${row.name}"): ${error instanceof Error ? error.message : String(error)}`);
              })
            : decryptSecret(env, row.id, row.secret).catch(() => {
                throw new Error(`ctx.secret("${row.name}"): the secret could not be read; its owner can paste it again under Settings → Connections`);
              });
        return plain;
      };
      return [row.name, { name: row.name, hosts: JSON.parse(row.hosts) as string[], value }];
    }),
  );
  return { nonce, byName };
}
