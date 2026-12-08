import { and, eq, gt, isNull } from "drizzle-orm";
import { Hono } from "hono";
import * as z from "zod/v4";

import type { SessionUser } from "../../auth";
import { createDb } from "../../db/client";
import { space as spaceTable } from "../../db/schema";
import type { Env } from "../../env";
import { isLocale } from "../../i18n";
import { sha256, randomToken } from "../../lib/crypto";
import { SpaceError } from "../../platform/errors";
import { commitActivity } from "../../platform/executor";
import { loadMemberSpace } from "../../platform/spaces";
import { listActiveMachines, machineSettingsSchema, machineStub, mergeSettings, settingsOf } from ".";
import type { HostInfo } from "./protocol";
import { machine } from "./schema";
import { machineText } from "./text";

export const PAIRING_TTL_MS = 10 * 60_000;
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32: no I, L, O, U

/** 8 characters (40 bits), shown as XXXX-XXXX; single use and valid for 10 minutes. */
function newPairingCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % 32]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}
const normalizeCode = (code: string) => code.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");

const base = (env: Env) => env.APP_URL.replace(/\/$/, "");
/**
 * Installs the connector from the commit that is deployed, so it matches the server: the tag in
 * production ("v0.3.0"), the commit on preview and PR previews ("main@abc1234", "pr-67@abc1234").
 */
const connectorCommand = (env: Env) => {
  const version = env.APP_VERSION ?? "";
  const committish = version.startsWith("v") ? version : version.split("@")[1];
  const ref = committish && /^[\w.-]+$/.test(committish) ? `#${committish}` : "";
  return `npx --yes github:LittleLittleCloud/agent-space${ref}`;
};
const pairCommand = (env: Env, code: string) => `${connectorCommand(env)} pair ${code} --server ${base(env)}`;

function publicMachine(row: typeof machine.$inferSelect, live: { online: boolean; lastHeartbeatAt?: number | null }) {
  return {
    id: row.id,
    name: row.name,
    settings: settingsOf(row),
    paired: Boolean(row.pairedAt),
    pairedAt: row.pairedAt?.getTime() ?? null,
    pairingExpiresAt: row.pairedAt ? null : (row.pairingExpiresAt?.getTime() ?? null),
    host: row.hostInfo ? (JSON.parse(row.hostInfo) as HostInfo) : null,
    online: live.online,
    lastSeenAt: live.online ? Date.now() : (row.lastSeenAt?.getTime() ?? null),
  };
}

// ---------------------------------------------------------------------------
// Web app (session; mounted under /api by routes/api.ts)
// ---------------------------------------------------------------------------

type Vars = { user: SessionUser };
export const machineApi = new Hono<{ Bindings: Env; Variables: Vars }>();

/** The space, the caller, and a guard that the space is a machine space. */
async function machineSpaceOf(env: Env, spaceId: string, userId: string) {
  const loaded = await loadMemberSpace(env, spaceId, userId, "Web");
  if (loaded.space.type !== "machine") throw new SpaceError("not_found", "Not a machine space.");
  return loaded;
}

function requireOwner(role: string) {
  if (role !== "owner") throw new SpaceError("forbidden", "Only the space owner can manage its machines.");
}

async function loadMachine(env: Env, spaceId: string, machineId: string) {
  const row = await createDb(env)
    .select()
    .from(machine)
    .where(and(eq(machine.id, machineId), eq(machine.spaceId, spaceId), isNull(machine.revokedAt)))
    .get();
  if (!row) throw new SpaceError("not_found", "Machine not found.");
  return row;
}

machineApi.get("/spaces/:spaceId/machines", async (c) => {
  const { space } = await machineSpaceOf(c.env, c.req.param("spaceId"), c.get("user").id);
  const rows = await listActiveMachines(c.env, space.id);
  const machines = await Promise.all(rows.map(async (row) => publicMachine(row, row.pairedAt ? await machineStub(c.env, row.id).status() : { online: false })));
  return c.json({ machines, connector: connectorCommand(c.env) });
});

const nameInput = z.string().trim().min(1).max(40);

machineApi.post("/spaces/:spaceId/machines", async (c) => {
  const { space, actor } = await machineSpaceOf(c.env, c.req.param("spaceId"), c.get("user").id);
  requireOwner(actor.role);
  const parsed = z.object({ name: nameInput }).safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) throw new SpaceError("invalid_input", z.prettifyError(parsed.error));
  const taken = (await listActiveMachines(c.env, space.id)).some((m) => m.name.toLowerCase() === parsed.data.name.toLowerCase());
  if (taken) throw new SpaceError("conflict", "A machine with this name already exists in the space.");

  const id = crypto.randomUUID();
  const code = newPairingCode();
  const now = new Date();
  const insert = c.env.DB.prepare(
    "INSERT INTO machine (id, space_id, name, settings, pairing_code_hash, pairing_expires_at, created_by, created_via, recorded_at) VALUES (?, ?, ?, '{}', ?, ?, ?, 'Web', ?)",
  ).bind(id, space.id, parsed.data.name, await sha256(normalizeCode(code)), now.getTime() + PAIRING_TTL_MS, actor.userId, now.getTime());
  await commitActivity(
    c.env,
    space,
    actor,
    "add_machine",
    { entityType: "machine", entityId: id, action: "add", summary: machineText[space.locale].added(actor.displayName, parsed.data.name) },
    now,
    [insert],
  );
  return c.json({ id, pairingCode: code, expiresAt: now.getTime() + PAIRING_TTL_MS, command: pairCommand(c.env, code) }, 201);
});

/** A fresh one-time code, e.g. to move the machine to another computer or after losing its secret. */
machineApi.post("/spaces/:spaceId/machines/:machineId/pairing", async (c) => {
  const { space, actor } = await machineSpaceOf(c.env, c.req.param("spaceId"), c.get("user").id);
  requireOwner(actor.role);
  const row = await loadMachine(c.env, space.id, c.req.param("machineId"));
  const code = newPairingCode();
  const expiresAt = Date.now() + PAIRING_TTL_MS;
  await createDb(c.env).update(machine).set({ pairingCodeHash: await sha256(normalizeCode(code)), pairingExpiresAt: new Date(expiresAt) }).where(eq(machine.id, row.id));
  return c.json({ id: row.id, pairingCode: code, expiresAt, command: pairCommand(c.env, code) });
});

machineApi.patch("/spaces/:spaceId/machines/:machineId", async (c) => {
  const { space, actor } = await machineSpaceOf(c.env, c.req.param("spaceId"), c.get("user").id);
  requireOwner(actor.role);
  const row = await loadMachine(c.env, space.id, c.req.param("machineId"));
  const parsed = z.object({ name: nameInput.optional(), settings: machineSettingsSchema.optional() }).safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) throw new SpaceError("invalid_input", z.prettifyError(parsed.error));
  const patch: Partial<typeof machine.$inferInsert> = {};
  if (parsed.data.name) patch.name = parsed.data.name;
  const settings = parsed.data.settings ? mergeSettings(settingsOf(row), parsed.data.settings) : null;
  if (settings) patch.settings = JSON.stringify(settings);
  if (Object.keys(patch).length) await createDb(c.env).update(machine).set(patch).where(eq(machine.id, row.id));
  if (settings && row.pairedAt) await machineStub(c.env, row.id).configure(settings);
  return c.json({ ok: true });
});

machineApi.delete("/spaces/:spaceId/machines/:machineId", async (c) => {
  const { space, actor } = await machineSpaceOf(c.env, c.req.param("spaceId"), c.get("user").id);
  requireOwner(actor.role);
  const row = await loadMachine(c.env, space.id, c.req.param("machineId"));
  const now = new Date();
  await commitActivity(
    c.env,
    space,
    actor,
    "remove_machine",
    { entityType: "machine", entityId: row.id, action: "remove", summary: machineText[space.locale].removed(actor.displayName, row.name) },
    now,
    [c.env.DB.prepare("UPDATE machine SET revoked_at = ?, secret_hash = NULL, pairing_code_hash = NULL WHERE id = ?").bind(now.getTime(), row.id)],
  );
  await machineStub(c.env, row.id).disconnect("This machine was removed from the space.");
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Connector (no session; mounted at the root by index.tsx)
// ---------------------------------------------------------------------------

export const connectorRoutes = new Hono<{ Bindings: Env }>();

connectorRoutes.onError((error, c) => {
  if (error instanceof SpaceError) return c.json(error.toJSON(), error.httpStatus);
  console.error(error);
  return c.json({ error: { code: "internal_error", message: "Internal server error" } }, 500);
});

const hostInfoInput = z
  .object({ hostname: z.string().max(120), os: z.string().max(120), arch: z.string().max(40), connectorVersion: z.string().max(40), workspace: z.string().max(300) })
  .partial();

/** Trades a one-time pairing code for the machine's long-lived secret. */
connectorRoutes.post("/machines/pair", async (c) => {
  const parsed = z.object({ code: z.string().min(8).max(20), host: hostInfoInput.optional() }).safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) throw new SpaceError("invalid_input", "Send { code } from the space's web page.");
  const now = new Date();
  const db = createDb(c.env);
  const row = await db
    .select()
    .from(machine)
    .where(and(eq(machine.pairingCodeHash, await sha256(normalizeCode(parsed.data.code))), gt(machine.pairingExpiresAt, now), isNull(machine.revokedAt)))
    .get();
  if (!row) throw new SpaceError("not_found", "This pairing code is wrong, already used or expired. Create a new one on the space's web page.");

  const secret = randomToken(32);
  const host = parsed.data.host ?? {};
  const locale = await db.select({ locale: spaceTable.locale }).from(spaceTable).where(eq(spaceTable.id, row.spaceId)).get();
  const text = machineText[isLocale(locale?.locale) ? locale!.locale : "en"];
  // Single use: the update only succeeds while the code is still on the row.
  const claimed = await c.env.DB.prepare(
    "UPDATE machine SET secret_hash = ?, paired_at = ?, pairing_code_hash = NULL, pairing_expires_at = NULL, host_info = ? WHERE id = ? AND pairing_code_hash = ?",
  )
    .bind(await sha256(secret), now.getTime(), JSON.stringify(host), row.id, row.pairingCodeHash)
    .run();
  if (!claimed.meta.changes) throw new SpaceError("not_found", "This pairing code was just used. Create a new one on the space's web page.");
  await commitActivity(
    c.env,
    { id: row.spaceId },
    { userId: row.createdBy, connectionId: null, via: "Connector" },
    "pair_machine",
    { entityType: "machine", entityId: row.id, action: "pair", summary: text.paired(row.name, host.hostname ?? "?") },
    now,
  );
  // A previous computer paired to this machine loses its connection.
  await machineStub(c.env, row.id).disconnect("This machine was paired with another computer.");
  return c.json({ machineId: row.id, name: row.name, secret, server: base(c.env) });
});

/** The connector's WebSocket, authenticated by the machine secret and handed to the machine's Durable Object. */
connectorRoutes.get("/machines/:machineId/connect", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return c.json({ error: { code: "invalid_input", message: "Expected a WebSocket upgrade" } }, 426);
  const secret = c.req.header("authorization")?.match(/^Bearer (.+)$/)?.[1];
  const row = secret
    ? await createDb(c.env)
        .select()
        .from(machine)
        .where(and(eq(machine.id, c.req.param("machineId")), eq(machine.secretHash, await sha256(secret)), isNull(machine.revokedAt)))
        .get()
    : undefined;
  if (!row) return c.json({ error: { code: "unauthenticated", message: "Unknown machine or wrong secret. Pair again." } }, 401);
  const headers = new Headers(c.req.raw.headers);
  headers.set("x-machine-id", row.id);
  headers.set("x-space-id", row.spaceId);
  headers.set("x-machine-settings", JSON.stringify(settingsOf(row)));
  const upgraded = await machineStub(c.env, row.id).fetch(new Request(c.req.url, { headers }));
  // A fresh response: the DO's has immutable headers, and middleware adds security headers.
  return new Response(upgraded.body, { status: upgraded.status, headers: new Headers(upgraded.headers), webSocket: upgraded.webSocket });
});
