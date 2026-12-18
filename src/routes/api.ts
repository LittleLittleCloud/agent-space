import { and, eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import * as z from "zod/v4";

import { getSessionUser, type SessionUser } from "../auth";
import { createDb } from "../db/client";
import { pushSubscription } from "../db/schema";
import { invitationEmail, sendEmail } from "../email";
import { localeFromHeaders } from "../i18n";
import type { Env } from "../env";
import { completeVideoUpload, findReadableBlob, putVideoPart, startVideoUpload, uploadBlob } from "../platform/blobs";
import { listConnections, revokeConnection } from "../platform/connections";
import { SpaceError } from "../platform/errors";
import { executeTool } from "../platform/executor";
import { spaceIcon } from "../platform/icon";
import { hasRole, ROLES } from "../platform/roles";
import {
  createApiKeyConnection,
  deleteUserConnection,
  listUserConnections,
  replaceApiKey,
  setSpaceConnections,
  spaceConnectionSettings,
} from "../platform/service-connections";
import { startOAuth } from "../platform/service-oauth";
import { availableConnectors } from "../connectors";
import {
  acceptInvitation,
  changeMemberRole,
  createInvitation,
  createSpace,
  deleteSpace,
  getActivity,
  getNotificationPref,
  listInvitations,
  listMembers,
  listSpacesForUser,
  loadMemberSpace,
  removeMember,
  renameMember,
  requireSpaceType,
  revokeInvitation,
  setDefaultSpace,
  setNotificationPref,
  transferOwnership,
  updateSpace,
} from "../platform/spaces";
import { appApi } from "../spaces/app/routes";
import { machineApi } from "../spaces/machine/routes";
import { spaceTypes, ROOT_SPACE_TYPES } from "../spaces/registry";

type Vars = { user: SessionUser };
type ApiContext = Context<{ Bindings: Env; Variables: Vars }>;

export const api = new Hono<{ Bindings: Env; Variables: Vars }>();

api.onError((error, c) => {
  if (error instanceof SpaceError) return c.json(error.toJSON(), error.httpStatus);
  console.error(error);
  return c.json({ error: { code: "internal_error", message: "Internal server error" } }, 500);
});

const UPLOAD_PATH = /^\/api\/spaces\/[^/]+\/blobs$/;
/** One part of a video uploaded in parts: raw bytes too. */
const PART_PATH = /^\/api\/spaces\/[^/]+\/blobs\/uploads\/[^/]+\/parts\/\d+$/;

// Session required; state-changing requests must be same-origin JSON (no form-based CSRF).
// File uploads cannot be JSON, so they must carry a matching Origin instead.
api.use("*", async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const origin = c.req.header("origin");
    const sameOrigin = origin === new URL(c.env.APP_URL).origin;
    const upload = (c.req.method === "POST" && UPLOAD_PATH.test(c.req.path)) || (c.req.method === "PUT" && PART_PATH.test(c.req.path));
    const json = c.req.header("content-type")?.startsWith("application/json");
    if (upload ? !sameOrigin : !json || (origin && !sameOrigin)) {
      return c.json({ error: { code: "forbidden", message: upload ? "Same-origin uploads only" : "Same-origin JSON requests only" } }, 403);
    }
  }
  const user = await getSessionUser(c.env, c.req.raw.headers);
  if (!user) return c.json({ error: { code: "unauthenticated", message: "Sign in required" } }, 401);
  c.set("user", user);
  await next();
});

const body = async (c: ApiContext) => (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
const member = (c: ApiContext) => loadMemberSpace(c.env, c.req.param("spaceId")!, c.get("user").id, "Web");

api.get("/me", (c) => c.json({ user: c.get("user") }));

api.get("/space-types", (c) =>
  c.json({
    types: [...spaceTypes.values()].map((t) => {
      const locale = localeFromHeaders(c.req.raw.headers);
      return { id: t.id, displayName: t.displayName[locale], description: t.description[locale] };
    }),
  }),
);

api.get("/spaces", async (c) => c.json({ spaces: await listSpacesForUser(c.env, c.get("user").id) }));

api.post("/spaces", async (c) => {
  const user = c.get("user");
  const input = await body(c);
  const id = await createSpace(
    c.env,
    user.id,
    {
      ...(input as { type: string; name: string; timezone: string }),
      displayName: typeof input.displayName === "string" && input.displayName.trim() ? input.displayName : user.name || user.email,
    },
    localeFromHeaders(c.req.raw.headers),
  );
  return c.json({ id }, 201);
});

api.get("/spaces/:spaceId", async (c) => {
  const { space, actor } = await member(c);
  const type = requireSpaceType(space.type);
  const isAdmin = hasRole(actor.role, "admin");
  const base = c.env.APP_URL.replace(/\/$/, "");
  return c.json({
    space,
    icon: await spaceIcon(c.env, space.id),
    type: {
      id: type.id,
      displayName: type.displayName[localeFromHeaders(c.req.raw.headers)],
      tools: type.tools.map((t) => ({ name: t.name, kind: t.kind, minRole: t.minRole })),
      reminderKinds: (type.reminderKinds ?? []).map((k) => ({ id: k.id, label: k.label[localeFromHeaders(c.req.raw.headers)] })),
    },
    you: actor,
    members: await listMembers(c.env, space.id),
    invitations: isAdmin ? await listInvitations(c.env, space.id) : [],
    notifications: await getNotificationPref(c.env, actor.userId, space.id),
    // The root endpoint serves only some types; for the others, a space's own URL is the one to connect.
    mcp: { space: `${base}/mcp/spaces/${space.id}`, root: ROOT_SPACE_TYPES.has(space.type) ? `${base}/mcp` : null },
  });
});

api.patch("/spaces/:spaceId", async (c) => {
  const { space, actor } = await member(c);
  await updateSpace(c.env, actor, space, await body(c));
  return c.json({ ok: true });
});

api.delete("/spaces/:spaceId", async (c) => {
  const { space, actor } = await member(c);
  await deleteSpace(c.env, actor, space);
  return c.json({ ok: true });
});

api.put("/spaces/:spaceId/default", async (c) => {
  const chosen = await setDefaultSpace(c.env, c.get("user").id, c.req.param("spaceId"));
  return c.json({ defaultSpace: { id: chosen.id, type: chosen.type } });
});

api.put("/spaces/:spaceId/notifications", async (c) => {
  const { space, actor } = await member(c);
  await setNotificationPref(c.env, actor.userId, space.id, await body(c));
  return c.json({ ok: true });
});

api.get("/spaces/:spaceId/activity", async (c) => {
  const { space } = await member(c);
  const since = c.req.query("sinceSeq");
  return c.json(await getActivity(c.env, space.id, since === undefined ? {} : { sinceSeq: Number(since) }));
});

/** The web app is just another client: it calls the same type tools, attributed to "Web". */
api.post("/spaces/:spaceId/tools/:tool", async (c) => {
  const { space, actor } = await member(c);
  const tool = requireSpaceType(space.type).tools.find((t) => t.name === c.req.param("tool"));
  if (!tool) throw new SpaceError("not_found", "Unknown tool");
  const input = await body(c);
  const outcome = await executeTool(
    c.env,
    space,
    actor,
    tool,
    input.input ?? {},
    typeof input.clientRequestId === "string" ? input.clientRequestId : undefined,
  );
  // The web app loads images by URL; withImages() is for MCP clients.
  const { images: _images, ...rest } = outcome;
  return c.json(rest);
});

// Files --------------------------------------------------------------------------

/** Raw bytes in, a staged blob out. A write tool then attaches it to a record. */
api.post("/spaces/:spaceId/blobs", async (c) => {
  const { space, actor } = await member(c);
  const length = c.req.header("content-length");
  const view = await uploadBlob(c.env, space, actor, requireSpaceType(space.type).blobs?.kinds ?? [], {
    body: c.req.raw.body,
    contentLength: length === undefined ? null : Number(length),
  });
  return c.json(view, 201);
});

/** A video too big for one request: see startVideoUpload. JSON { bytes } in, { blobId, uploadId, partBytes, parts } out. */
api.post("/spaces/:spaceId/blobs/uploads", async (c) => {
  const { space, actor } = await member(c);
  return c.json(await startVideoUpload(c.env, space, actor, requireSpaceType(space.type).blobs?.kinds ?? [], await body(c)), 201);
});

api.put("/spaces/:spaceId/blobs/uploads/:blobId/parts/:partNumber", async (c) => {
  const { space, actor } = await member(c);
  const length = c.req.header("content-length");
  const part = await putVideoPart(c.env, space, actor, {
    blobId: c.req.param("blobId"),
    uploadId: c.req.query("uploadId"),
    partNumber: c.req.param("partNumber"),
    body: c.req.raw.body,
    contentLength: length === undefined ? null : Number(length),
  });
  return c.json(part);
});

/** JSON { uploadId, parts: [{ partNumber, etag }] } in, the staged blob out. */
api.post("/spaces/:spaceId/blobs/uploads/:blobId/complete", async (c) => {
  const { space, actor } = await member(c);
  const input = await body(c);
  return c.json(await completeVideoUpload(c.env, space, actor, { blobId: c.req.param("blobId"), uploadId: input.uploadId, parts: input.parts }), 201);
});

/** "bytes=a-b", "bytes=a-" or "bytes=-n" of a file of `size` bytes; null for none or one this route does not serve (several ranges). */
function parseRange(header: string | undefined, size: number): { offset: number; length: number } | "unsatisfiable" | null {
  const m = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!m || (!m[1] && !m[2])) return null;
  let start: number;
  let end: number;
  if (!m[1]) {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (start >= size || end < start) return "unsatisfiable";
  return { offset: start, length: end - start + 1 };
}

const EXTENSIONS: Record<string, string> = {
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "application/pdf": "pdf",
};

api.get("/spaces/:spaceId/blobs/:blobId/:variant", async (c) => {
  const { space, actor } = await member(c);
  const found = await findReadableBlob(c.env, space.id, actor, c.req.param("blobId"), c.req.param("variant"));
  // ?download=1 saves the file instead of showing it.
  const disposition =
    c.req.query("download") === undefined ? "inline" : `attachment; filename="${found.view.blobId.slice(0, 8)}.${EXTENSIONS[found.mime] ?? "bin"}"`;
  // A blob never changes, so only the viewer's own browser may cache it, for good.
  const headers = new Headers({
    "content-type": found.mime,
    "cache-control": "private, max-age=31536000, immutable",
    etag: found.etag,
    "content-disposition": disposition,
    "accept-ranges": "bytes",
  });
  if (c.req.header("if-none-match") === found.etag) return new Response(null, { status: 304, headers });
  // Video players (Safari's above all) read in ranges.
  const rangeHeader = c.req.header("range");
  if (rangeHeader) {
    const head = await c.env.BLOBS.head(found.key);
    if (!head) throw new SpaceError("not_found", "File not found");
    const range = parseRange(rangeHeader, head.size);
    if (range === "unsatisfiable") {
      headers.set("content-range", `bytes */${head.size}`);
      return new Response(null, { status: 416, headers });
    }
    if (range) {
      const object = await c.env.BLOBS.get(found.key, { range });
      if (!object) throw new SpaceError("not_found", "File not found");
      headers.set("content-length", String(range.length));
      headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`);
      return new Response(object.body, { status: 206, headers });
    }
  }
  const object = await c.env.BLOBS.get(found.key);
  if (!object) throw new SpaceError("not_found", "File not found");
  headers.set("content-length", String(object.size));
  return new Response(object.body, { headers });
});

// Machine spaces: adding, pairing and removing computers (owner, web only) ------

if (spaceTypes.has("machine")) api.route("/", machineApi);

// App spaces: the owner's page, for the sandboxed frame ------------------------------------------

api.route("/", appApi);

// Members and invitations -----------------------------------------------------

api.post("/spaces/:spaceId/invitations", async (c) => {
  const { space, actor } = await member(c);
  const input = await body(c);
  const created = await createInvitation(c.env, actor, space.id, input);
  if (typeof input.email === "string") {
    await sendEmail(c.env, invitationEmail(input.email, actor.displayName, space.name, created.url, space.locale));
  }
  return c.json(created, 201);
});

api.delete("/spaces/:spaceId/invitations/:invitationId", async (c) => {
  const { space, actor } = await member(c);
  await revokeInvitation(c.env, actor, space.id, c.req.param("invitationId"));
  return c.json({ ok: true });
});

const memberPatch = z.object({ role: z.enum(ROLES).optional(), displayName: z.string().optional() });

api.patch("/spaces/:spaceId/members/:userId", async (c) => {
  const { space, actor } = await member(c);
  const parsed = memberPatch.safeParse(await body(c));
  if (!parsed.success) throw new SpaceError("invalid_input", z.prettifyError(parsed.error));
  const target = c.req.param("userId");
  if (parsed.data.role) await changeMemberRole(c.env, actor, space.id, target, parsed.data.role);
  if (parsed.data.displayName !== undefined) await renameMember(c.env, actor, space.id, target, parsed.data.displayName);
  return c.json({ ok: true });
});

api.delete("/spaces/:spaceId/members/:userId", async (c) => {
  const { space, actor } = await member(c);
  await removeMember(c.env, actor, space.id, c.req.param("userId"));
  return c.json({ ok: true });
});

api.post("/spaces/:spaceId/transfer", async (c) => {
  const { space, actor } = await member(c);
  const input = await body(c);
  await transferOwnership(c.env, actor, space.id, String(input.userId ?? ""));
  return c.json({ ok: true });
});

api.post("/invitations/:token/accept", async (c) => {
  const input = await body(c);
  const spaceId = await acceptInvitation(
    c.env,
    c.get("user"),
    c.req.param("token"),
    typeof input.displayName === "string" ? input.displayName : undefined,
  );
  return c.json({ spaceId });
});

// Agent connections ------------------------------------------------------------

api.get("/connections", async (c) => c.json({ connections: await listConnections(c.env, c.get("user").id) }));

api.delete("/connections/:connectionId", async (c) => {
  await revokeConnection(c.env, c.get("user").id, c.req.param("connectionId"));
  return c.json({ ok: true });
});

// Outside services (#129) -------------------------------------------------------
// A user's own accounts; secrets go in and never come back out.

api.get("/service-connections/connectors", (c) =>
  c.json({ connectors: availableConnectors(c.env).map((k) => ({ id: k.id, name: k.name, hosts: k.hosts, scopes: k.scopes })) }),
);

// Sign in to a service: the browser goes to the returned URL and comes back to /connections/oauth/callback.
api.post("/service-connections/oauth/start", async (c) => c.json(await startOAuth(c.env, c.get("user").id, await body(c))));

api.get("/service-connections", async (c) => c.json({ connections: await listUserConnections(c.env, c.get("user").id) }));

api.post("/service-connections", async (c) => c.json({ connection: await createApiKeyConnection(c.env, c.get("user").id, await body(c)) }, 201));

api.put("/service-connections/:connectionId/secret", async (c) =>
  c.json({ connection: await replaceApiKey(c.env, c.get("user").id, c.req.param("connectionId"), await body(c)) }),
);

api.delete("/service-connections/:connectionId", async (c) => {
  await deleteUserConnection(c.env, c.get("user").id, c.req.param("connectionId"));
  return c.json({ ok: true });
});

// Which of the owner's connections an app space may use.
api.get("/spaces/:spaceId/service-connections", async (c) => {
  const { actor } = await member(c);
  return c.json(await spaceConnectionSettings(c.env, actor, c.req.param("spaceId")));
});

api.put("/spaces/:spaceId/service-connections", async (c) => {
  const { actor } = await member(c);
  return c.json(await setSpaceConnections(c.env, actor, c.req.param("spaceId"), await body(c)));
});

// Web Push ---------------------------------------------------------------------

api.get("/push/key", (c) => c.json({ publicKey: c.env.VAPID_PUBLIC_KEY || null }));

const subscriptionInput = z.object({
  endpoint: z.url().refine((u) => u.startsWith("https://"), "Push endpoints must be HTTPS"),
  keys: z.object({ p256dh: z.string().min(80).max(100), auth: z.string().min(16).max(32) }),
});

api.post("/push/subscriptions", async (c) => {
  const parsed = subscriptionInput.safeParse(await body(c));
  if (!parsed.success) throw new SpaceError("invalid_input", z.prettifyError(parsed.error));
  const now = new Date();
  const { endpoint, keys } = parsed.data;
  await createDb(c.env)
    .insert(pushSubscription)
    .values({ id: crypto.randomUUID(), userId: c.get("user").id, endpoint, p256dh: keys.p256dh, auth: keys.auth, userAgent: c.req.header("user-agent") ?? null, createdAt: now, lastSeenAt: now })
    // A browser endpoint belongs to whoever subscribed it last on that device.
    .onConflictDoUpdate({ target: pushSubscription.endpoint, set: { userId: c.get("user").id, p256dh: keys.p256dh, auth: keys.auth, lastSeenAt: now } });
  return c.json({ ok: true }, 201);
});

api.delete("/push/subscriptions", async (c) => {
  const input = await body(c);
  await createDb(c.env)
    .delete(pushSubscription)
    .where(and(eq(pushSubscription.endpoint, String(input.endpoint ?? "")), eq(pushSubscription.userId, c.get("user").id)));
  return c.json({ ok: true });
});
