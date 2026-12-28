import { and, eq, gt, isNull } from "drizzle-orm";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import * as z from "zod/v4";

import type { SessionUser } from "../../auth";
import { hasRole, type Role } from "../../platform/roles";
import { createDb } from "../../db/client";
import { space as spaceTable } from "../../db/schema";
import type { Env } from "../../env";
import { isLocale } from "../../i18n";
import { sha256, randomToken } from "../../lib/crypto";
import { SpaceError } from "../../platform/errors";
import { commitActivity } from "../../platform/executor";
import { checkDesktop, checkNewMachine } from "../../platform/plans";
import { loadMemberSpace } from "../../platform/spaces";
import { listActiveMachines, machineStub, settingsOf } from ".";
import { tokenFromProtocols } from "./desktop-relay";
import type { HostInfo } from "./protocol";
import { installPs1, installSh } from "./install-scripts";
import { machine, machineRequest } from "./schema";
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

// ---------------------------------------------------------------------------
// Connector distribution: msc has its own version (msc/VERSION). .github/workflows/msc.yml puts each
// new version's native binaries in the MSC bucket (agent-space-blobs) under msc/ as msc/<version>/msc-<target>, then points msc/latest.json
// at it; this site serves them through its /connector/* links.
// ---------------------------------------------------------------------------

export const CONNECTOR_TARGETS = [
  { target: "osx-arm64", os: "macos", label: "macOS (Apple silicon)" },
  { target: "osx-x64", os: "macos", label: "macOS (Intel)" },
  { target: "win-x64", os: "windows", label: "Windows (x64)" },
  { target: "win-arm64", os: "windows", label: "Windows (ARM)" },
  { target: "linux-x64", os: "linux", label: "Linux (x64)" },
  { target: "linux-arm64", os: "linux", label: "Linux (ARM64)" },
] as const;

/** msc keeps its files in their own folder of the shared bucket. */
const MSC_PREFIX = "msc/";

const assetName = (target: string) => `msc-${target}${target.startsWith("win") ? ".exe" : ""}`;

/** The newest published msc version ("0.20.1"), or null before the first one is published. */
export async function latestConnectorVersion(env: Env): Promise<string | null> {
  const latest = await env.MSC.get(`${MSC_PREFIX}latest.json`);
  if (!latest) return null;
  const { version } = await latest.json<{ version?: unknown }>();
  return typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version) ? version : null;
}

/** One-line installs: download the binary into ~/.agent-space/bin and run it with `args`. */
export const installCommands = (env: Env, args: string) => ({
  unix: `curl -fsSL ${base(env)}/connector/install.sh | sh -s -- ${args}`.trim(),
  windows: `& ([scriptblock]::Create((irm ${base(env)}/connector/install.ps1))) ${args}`.trim(),
});

const pairCommands = (env: Env, code: string) => installCommands(env, `pair ${code} --server ${base(env)}`);

/** What the space page shows to get the connector onto a computer. */
export const connectorInfo = async (env: Env) => ({
  latestVersion: await latestConnectorVersion(env),
  /** Pairing from the computer: it shows a code that the owner enters on the space page. */
  install: installCommands(env, `pair --server ${base(env)}`),
  downloads: CONNECTOR_TARGETS.map((t) => ({ ...t, url: `${base(env)}/connector/download/${t.target}` })),
  command: "msc",
});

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
// Rate limits: Cloudflare's Workers Rate Limiting binding (PAIRING_LIMIT, 10 per 60 s per key and
// location). Codes are 40 bits and live 10 minutes, so this mainly stops brute force and floods.
// ---------------------------------------------------------------------------

export const RETRY_AFTER_S = 60;

type LimitKey = (c: Context<{ Bindings: Env; Variables: any }>) => string | null;

/** By client address; Cloudflare always sets cf-connecting-ip in production (local tests don't, and aren't limited). */
const byIp = (scope: string): LimitKey => (c) => {
  const ip = c.req.header("cf-connecting-ip");
  return ip ? `${scope}:ip:${ip}` : null;
};

/** By signed-in user. */
const byUser = (scope: string): LimitKey => (c) => {
  const user = c.get("user") as SessionUser | undefined;
  return user ? `${scope}:user:${user.id}` : null;
};

/** Hono middleware: answers 429 with Retry-After once the key is over the limit. */
function pairingLimit(keyOf: LimitKey): MiddlewareHandler<{ Bindings: Env; Variables: any }> {
  return async (c, next) => {
    const key = keyOf(c);
    if (key && c.env.PAIRING_LIMIT) {
      const { success } = await c.env.PAIRING_LIMIT.limit({ key });
      if (!success) {
        c.header("retry-after", String(RETRY_AFTER_S));
        return c.json(new SpaceError("rate_limited", `Too many pairing attempts. Wait a minute and try again.`, { retryAfter: RETRY_AFTER_S }).toJSON(), 429);
      }
    }
    await next();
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

/** Managing computers (add, pair, settings, remove): owners and admins. */
function requireAdmin(role: Role) {
  if (!hasRole(role, "admin")) throw new SpaceError("forbidden", "Only the space owner or an admin can manage its computers.");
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
  return c.json({ machines, connector: await connectorInfo(c.env) });
});

const nameInput = z.string().trim().min(1).max(40);

machineApi.post("/spaces/:spaceId/machines", async (c) => {
  const { space, actor } = await machineSpaceOf(c.env, c.req.param("spaceId"), c.get("user").id);
  requireAdmin(actor.role);
  const parsed = z.object({ name: nameInput }).safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) throw new SpaceError("invalid_input", z.prettifyError(parsed.error));
  const taken = (await listActiveMachines(c.env, space.id)).some((m) => m.name.toLowerCase() === parsed.data.name.toLowerCase());
  if (taken) throw new SpaceError("conflict", "A machine with this name already exists in the space.");
  await checkNewMachine(c.env, space.id);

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
  const commands = pairCommands(c.env, code);
  return c.json({ id, pairingCode: code, expiresAt: now.getTime() + PAIRING_TTL_MS, command: commands.unix, commands, connector: await connectorInfo(c.env) }, 201);
});

/** A fresh one-time code, e.g. to move the machine to another computer or after losing its secret. */
machineApi.post("/spaces/:spaceId/machines/:machineId/pairing", async (c) => {
  const { space, actor } = await machineSpaceOf(c.env, c.req.param("spaceId"), c.get("user").id);
  requireAdmin(actor.role);
  const row = await loadMachine(c.env, space.id, c.req.param("machineId"));
  const code = newPairingCode();
  const expiresAt = Date.now() + PAIRING_TTL_MS;
  await createDb(c.env).update(machine).set({ pairingCodeHash: await sha256(normalizeCode(code)), pairingExpiresAt: new Date(expiresAt) }).where(eq(machine.id, row.id));
  const commands = pairCommands(c.env, code);
  return c.json({ id: row.id, pairingCode: code, expiresAt, command: commands.unix, commands, connector: await connectorInfo(c.env) });
});

/**
 * Pairing that started on the computer: the owner enters the code the connector shows. This creates
 * the machine; the connector's next poll receives its secret (see POST /machines/requests).
 */
machineApi.post("/spaces/:spaceId/machines/claim", pairingLimit(byUser("claim")), async (c) => {
  const { space, actor } = await machineSpaceOf(c.env, c.req.param("spaceId"), c.get("user").id);
  requireAdmin(actor.role);
  const parsed = z.object({ code: z.string().min(8).max(20), name: nameInput.optional() }).safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) throw new SpaceError("invalid_input", "Send { code } as shown by the connector, and optionally a name.");
  const now = new Date();
  const db = createDb(c.env);
  const request = await db
    .select()
    .from(machineRequest)
    .where(and(eq(machineRequest.codeHash, await sha256(normalizeCode(parsed.data.code))), gt(machineRequest.expiresAt, now), isNull(machineRequest.machineId)))
    .get();
  if (!request) throw new SpaceError("not_found", "This code is wrong, already used or expired. Run the pairing command on the computer again for a new one.");
  const host = JSON.parse(request.hostInfo) as HostInfo;
  const name = (parsed.data.name ?? host.hostname ?? "Computer").trim().slice(0, 40) || "Computer";
  const taken = (await listActiveMachines(c.env, space.id)).some((m) => m.name.toLowerCase() === name.toLowerCase());
  if (taken) throw new SpaceError("conflict", "A machine with this name already exists in the space. Give this one another name.");
  await checkNewMachine(c.env, space.id);

  const id = crypto.randomUUID();
  const insert = c.env.DB.prepare(
    "INSERT INTO machine (id, space_id, name, settings, host_info, created_by, created_via, recorded_at) VALUES (?, ?, ?, '{}', ?, ?, 'Web', ?)",
  ).bind(id, space.id, name, request.hostInfo, actor.userId, now.getTime());
  // Single use: only claims a request no one claimed yet.
  const claimed = await c.env.DB.prepare("UPDATE machine_request SET machine_id = ? WHERE id = ? AND machine_id IS NULL").bind(id, request.id).run();
  if (!claimed.meta.changes) throw new SpaceError("not_found", "This code was just used. Run the pairing command on the computer again for a new one.");
  await commitActivity(
    c.env,
    space,
    actor,
    "add_machine",
    { entityType: "machine", entityId: id, action: "add", summary: machineText[space.locale].added(actor.displayName, name) },
    now,
    [insert],
  );
  return c.json({ id, name, host }, 201);
});

machineApi.patch("/spaces/:spaceId/machines/:machineId", async (c) => {
  const { space, actor } = await machineSpaceOf(c.env, c.req.param("spaceId"), c.get("user").id);
  requireAdmin(actor.role);
  const row = await loadMachine(c.env, space.id, c.req.param("machineId"));
  const body = await c.req.json().catch(() => ({}));
  // Network, GPU and where commands run are chosen at the computer (msc set); the space only shows them.
  if (body && typeof body === "object" && "settings" in body) {
    throw new SpaceError("invalid_input", "A computer's settings are chosen at that computer: msc set mode container|host, msc set network|gpu on|off (container mode), msc set shell|computer|browser on|off (host mode).");
  }
  const parsed = z.object({ name: nameInput.optional() }).safeParse(body);
  if (!parsed.success) throw new SpaceError("invalid_input", z.prettifyError(parsed.error));
  if (parsed.data.name) await createDb(c.env).update(machine).set({ name: parsed.data.name }).where(eq(machine.id, row.id));
  return c.json({ ok: true });
});

/**
 * A remote desktop session: every member may watch (viewers too); owners and admins may also take over the
 * mouse and keyboard. Returns a single-use token for the viewer's WebSocket (GET /machines/:id/desktop/view).
 */
machineApi.post("/spaces/:spaceId/machines/:machineId/desktop", async (c) => {
  const { space, actor } = await machineSpaceOf(c.env, c.req.param("spaceId"), c.get("user").id);
  const row = await loadMachine(c.env, space.id, c.req.param("machineId"));
  const host = row.hostInfo ? (JSON.parse(row.hostInfo) as HostInfo) : null;
  if (host?.desktop !== "container") {
    throw new SpaceError("unavailable", "This computer has no remote desktop. It comes with container mode (msc set mode container at the computer; needs Docker and msc 0.24+).");
  }
  await checkDesktop(c.env, space.id, row.id);
  const mode = hasRole(actor.role, "admin") ? "control" : "view";
  const ticket = await machineStub(c.env, row.id).desktopTicket({ userId: actor.userId, displayName: actor.displayName, via: "Web", mode, spaceId: space.id, machineId: row.id });
  if (!ticket.ok) throw new SpaceError("unavailable", ticket.error.message);
  await commitActivity(
    c.env,
    space,
    actor,
    "desktop",
    { entityType: "machine", entityId: row.id, action: "desktop_opened", summary: machineText[space.locale].desktopOpened(actor.displayName, row.name), data: { after: { machineId: row.id, sid: ticket.sid, mode } } },
    new Date(),
  );
  return c.json({ sid: ticket.sid, token: ticket.token, mode, machine: { id: row.id, name: row.name }, socket: `/machines/${row.id}/desktop/view` }, 201);
});

/** Take over ({ on: true }) or hand back the desktop's mouse and keyboard; the computer tool waits meanwhile. */
machineApi.post("/spaces/:spaceId/machines/:machineId/desktop/:sid/control", async (c) => {
  const { space, actor } = await machineSpaceOf(c.env, c.req.param("spaceId"), c.get("user").id);
  if (!hasRole(actor.role, "admin")) throw new SpaceError("forbidden", "Only the space owner or an admin can take over the desktop.");
  const row = await loadMachine(c.env, space.id, c.req.param("machineId"));
  const parsed = z.object({ on: z.boolean() }).safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) throw new SpaceError("invalid_input", "Send { on: true } to take over, { on: false } to hand back.");
  const result = await machineStub(c.env, row.id).desktopControl(c.req.param("sid"), actor.userId, parsed.data.on);
  if (!result.ok) throw new SpaceError("conflict", result.message);
  if (result.changed) {
    const text = machineText[space.locale];
    await commitActivity(
      c.env,
      space,
      actor,
      "desktop",
      {
        entityType: "machine",
        entityId: row.id,
        action: parsed.data.on ? "desktop_takeover" : "desktop_handback",
        summary: parsed.data.on ? text.desktopTakeover(actor.displayName, row.name) : text.desktopHandback(actor.displayName, row.name),
      },
      new Date(),
    );
  }
  return c.json({ on: parsed.data.on });
});

machineApi.delete("/spaces/:spaceId/machines/:machineId", async (c) => {
  const { space, actor } = await machineSpaceOf(c.env, c.req.param("spaceId"), c.get("user").id);
  requireAdmin(actor.role);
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
connectorRoutes.post("/machines/pair", pairingLimit(byIp("pair")), async (c) => {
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
  const locale = await db.select({ locale: spaceTable.locale, name: spaceTable.name }).from(spaceTable).where(eq(spaceTable.id, row.spaceId)).get();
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
  return c.json({ machineId: row.id, name: row.name, spaceName: locale?.name ?? null, secret, server: base(c.env) });
});

/** Pairing from the computer, step 1: a code for the connector to show. No session: anyone may ask; only an owner can claim it. */
connectorRoutes.post("/machines/requests", pairingLimit(byIp("request")), async (c) => {
  const parsed = z.object({ host: hostInfoInput.optional() }).safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) throw new SpaceError("invalid_input", "Send { host }.");
  const now = Date.now();
  await c.env.DB.prepare("DELETE FROM machine_request WHERE expires_at < ?").bind(now).run();
  const id = crypto.randomUUID();
  const code = newPairingCode();
  const token = randomToken(32);
  const expiresAt = now + PAIRING_TTL_MS;
  await createDb(c.env)
    .insert(machineRequest)
    .values({ id, codeHash: await sha256(normalizeCode(code)), tokenHash: await sha256(token), hostInfo: JSON.stringify(parsed.data.host ?? {}), expiresAt: new Date(expiresAt), createdAt: new Date(now) });
  return c.json({ requestId: id, code, token, expiresAt, interval: 3, url: `${base(c.env)}/spaces` }, 201);
});

/** Pairing from the computer, step 2: polled until the owner entered the code; then the machine secret, once. */
connectorRoutes.post("/machines/requests/:requestId/poll", async (c) => {
  const parsed = z.object({ token: z.string().min(10).max(200) }).safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) throw new SpaceError("invalid_input", "Send { token }.");
  const db = createDb(c.env);
  const request = await db
    .select()
    .from(machineRequest)
    .where(and(eq(machineRequest.id, c.req.param("requestId")), eq(machineRequest.tokenHash, await sha256(parsed.data.token))))
    .get();
  if (!request || (!request.machineId && request.expiresAt.getTime() < Date.now())) {
    throw new SpaceError("not_found", "This pairing code expired. Run the pairing command again for a new one.");
  }
  if (!request.machineId) return c.json({ status: "pending", expiresAt: request.expiresAt.getTime() });

  const row = await db.select().from(machine).where(and(eq(machine.id, request.machineId), isNull(machine.revokedAt))).get();
  if (!row) {
    await c.env.DB.prepare("DELETE FROM machine_request WHERE id = ?").bind(request.id).run();
    throw new SpaceError("not_found", "The machine was removed from its space before this computer connected.");
  }
  const secret = randomToken(32);
  const now = new Date();
  const results = await c.env.DB.batch([
    c.env.DB.prepare("UPDATE machine SET secret_hash = ?, paired_at = ? WHERE id = ? AND paired_at IS NULL").bind(await sha256(secret), now.getTime(), row.id),
    c.env.DB.prepare("DELETE FROM machine_request WHERE id = ?").bind(request.id),
  ]);
  if (!results[0]!.meta.changes) throw new SpaceError("not_found", "This pairing was already completed.");
  const space = await db.select({ locale: spaceTable.locale, name: spaceTable.name }).from(spaceTable).where(eq(spaceTable.id, row.spaceId)).get();
  const text = machineText[isLocale(space?.locale) ? space!.locale : "en"];
  const host = JSON.parse(request.hostInfo) as HostInfo;
  await commitActivity(
    c.env,
    { id: row.spaceId },
    { userId: row.createdBy, connectionId: null, via: "Connector" },
    "pair_machine",
    { entityType: "machine", entityId: row.id, action: "pair", summary: text.paired(row.name, host.hostname ?? "?") },
    now,
  );
  return c.json({ status: "approved", machineId: row.id, name: row.name, spaceName: space?.name ?? null, secret, server: base(c.env) });
});

/** Lets `msc doctor` check the secret without taking over the live WebSocket. */
connectorRoutes.get("/machines/:machineId/check", async (c) => {
  const secret = c.req.header("authorization")?.match(/^Bearer (.+)$/)?.[1];
  const row = secret
    ? await createDb(c.env)
        .select()
        .from(machine)
        .where(and(eq(machine.id, c.req.param("machineId")), eq(machine.secretHash, await sha256(secret)), isNull(machine.revokedAt)))
        .get()
    : undefined;
  if (!row) return c.json({ error: { code: "unauthenticated", message: "The server doesn't accept this machine's secret: it was removed from its space or paired with another computer." } }, 401);
  return c.json({ machineId: row.id, name: row.name, settings: settingsOf(row) });
});

/** What `msc update` and the TUI compare their version with. */
connectorRoutes.get("/connector/latest", async (c) =>
  c.json({ version: await latestConnectorVersion(c.env) }, 200, { "cache-control": "no-cache" }),
);

/**
 * The newest msc binary for one platform, from the MSC bucket; `?version=` asks for one release instead (msc puts
 * the Linux build of its own version into the Docker work image, so jobs run with `msc jobrun` there too).
 */
connectorRoutes.get("/connector/download/:target", async (c) => {
  const target = CONNECTOR_TARGETS.find((t) => t.target === c.req.param("target"));
  if (!target) return c.json({ error: { code: "not_found", message: `Unknown platform. Use one of: ${CONNECTOR_TARGETS.map((t) => t.target).join(", ")}.` } }, 404);
  const wanted = c.req.query("version");
  if (wanted !== undefined && !/^\d+\.\d+\.\d+$/.test(wanted)) return c.json({ error: { code: "invalid_input", message: "version must look like 1.2.3" } }, 400);
  const version = wanted ?? (await latestConnectorVersion(c.env));
  const file = version ? await c.env.MSC.get(`${MSC_PREFIX}${version}/${assetName(target.target)}`) : null;
  if (!file && wanted) return c.json({ error: { code: "not_found", message: `msc ${wanted} has no ${target.target} build.` } }, 404);
  if (!file) return c.json({ error: { code: "unavailable", message: "No msc release has been published yet. Try again later." } }, 503);
  return new Response(file.body, {
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(file.size),
      "content-disposition": `attachment; filename="${assetName(target.target)}"`,
      "x-msc-version": version!,
      "cache-control": "no-cache",
    },
  });
});

connectorRoutes.get("/connector/install.sh", (c) =>
  c.body(installSh(base(c.env)), 200, { "content-type": "text/x-shellscript; charset=utf-8", "cache-control": "no-cache" }),
);

connectorRoutes.get("/connector/install.ps1", (c) =>
  c.body(installPs1(base(c.env)), 200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache" }),
);

/** The machine whose secret the request carries (Authorization: Bearer), or undefined. */
async function machineBySecret(c: Context<{ Bindings: Env }>) {
  const secret = c.req.header("authorization")?.match(/^Bearer (.+)$/)?.[1];
  return secret
    ? await createDb(c.env)
        .select()
        .from(machine)
        .where(and(eq(machine.id, c.req.param("machineId")!), eq(machine.secretHash, await sha256(secret)), isNull(machine.revokedAt)))
        .get()
    : undefined;
}

/** Hands an upgrade to the machine's Durable Object, with these headers added. */
async function toMachine(c: Context<{ Bindings: Env }>, machineId: string, add: Record<string, string>) {
  const headers = new Headers(c.req.raw.headers);
  for (const [name, value] of Object.entries(add)) headers.set(name, value);
  const upgraded = await machineStub(c.env, machineId).fetch(new Request(c.req.url, { headers }));
  // A fresh response: the DO's has immutable headers, and middleware adds security headers.
  return new Response(upgraded.body, { status: upgraded.status, headers: new Headers(upgraded.headers), webSocket: upgraded.webSocket });
}

const notUpgrade = (c: Context<{ Bindings: Env }>) =>
  c.req.header("upgrade")?.toLowerCase() !== "websocket" ? c.json({ error: { code: "invalid_input", message: "Expected a WebSocket upgrade" } }, 426) : null;

/** The connector's WebSocket, authenticated by the machine secret and handed to the machine's Durable Object. */
connectorRoutes.get("/machines/:machineId/connect", async (c) => {
  const refused = notUpgrade(c);
  if (refused) return refused;
  const row = await machineBySecret(c);
  if (!row) return c.json({ error: { code: "unauthenticated", message: "Unknown machine or wrong secret. Pair again." } }, 401);
  return toMachine(c, row.id, { "x-machine-id": row.id, "x-space-id": row.spaceId, "x-machine-settings": JSON.stringify(settingsOf(row)) });
});

/**
 * A remote desktop viewer's WebSocket. No session: the single-use token from POST …/desktop comes as a
 * subprotocol (Sec-WebSocket-Protocol: binary, <token>), so it stays out of URLs and logs.
 */
connectorRoutes.get("/machines/:machineId/desktop/view", async (c) => {
  const refused = notUpgrade(c);
  if (refused) return refused;
  const token = tokenFromProtocols(c.req.header("sec-websocket-protocol") ?? null);
  if (!token) return c.json({ error: { code: "unauthenticated", message: "Open the remote desktop from the space page." } }, 401);
  return toMachine(c, c.req.param("machineId"), { "x-desk": "view", "x-desk-token": token });
});

/** msc's stream for one remote desktop session, authenticated by the machine secret. */
connectorRoutes.get("/machines/:machineId/desktop/:sid/connect", async (c) => {
  const refused = notUpgrade(c);
  if (refused) return refused;
  const row = await machineBySecret(c);
  if (!row) return c.json({ error: { code: "unauthenticated", message: "Unknown machine or wrong secret. Pair again." } }, 401);
  return toMachine(c, row.id, { "x-desk": "msc", "x-desk-sid": c.req.param("sid") });
});
