import { and, asc, desc, eq, gt, isNull } from "drizzle-orm";
import * as z from "zod/v4";

import { createDb } from "../db/client";
import {
  activity,
  blobRef,
  invitation,
  membership,
  notificationPref,
  space,
  user,
  userSpaceDefault,
} from "../db/schema";
import { checkNewApp } from "./plans";
import type { Env } from "../env";
import { isLocale, LOCALES, type Locale } from "../i18n";
import { randomToken, sha256 } from "../lib/crypto";
import { deleteSpaceBlobStatements } from "./blobs";
import { spaceTypes } from "../spaces/registry";
import { SpaceError } from "./errors";
import { ICON_REF_TYPE, iconUrl } from "./icon";
import { canGrantRole, canManageMember, hasRole, type Role } from "./roles";
import type { Actor, SpaceRecord, SpaceType } from "./space-type";

export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function requireSpaceType(typeId: string): SpaceType {
  const type = spaceTypes.get(typeId);
  if (!type) throw new SpaceError("invalid_input", `Unknown space type "${typeId}"`);
  return type;
}

export function isValidTimeZone(timezone: string): boolean {
  return canonicalTimeZone(timezone) !== null;
}

/**
 * The runtime's canonical IANA name for `timezone` ("PST" → "America/Los_Angeles"), or null if unknown.
 * Browsers differ on what they accept (Safari rejects abbreviations like "PST"), so only canonical names
 * are stored and handed to clients.
 */
export function canonicalTimeZone(timezone: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: timezone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

const timeZoneInput = z.string().transform((value, ctx) => {
  const canonical = canonicalTimeZone(value);
  if (canonical) return canonical;
  ctx.addIssue({ code: "custom", message: "Unknown time zone" });
  return z.NEVER;
});

export function toRecord(row: typeof space.$inferSelect): SpaceRecord {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    timezone: canonicalTimeZone(row.timezone) ?? row.timezone,
    locale: row.locale,
    settings: JSON.parse(row.settings) as Record<string, unknown>,
    seq: row.seq,
  };
}

export type SpaceSummary = {
  id: string;
  type: string;
  name: string;
  role: Role;
  timezone: string;
  isDefault: boolean;
  /** Path of the space's own icon (members only); null: its type's. */
  icon: string | null;
};

export async function listSpacesForUser(env: Env, userId: string): Promise<SpaceSummary[]> {
  const db = createDb(env);
  const [rows, defaults] = await Promise.all([
    db
      .select({ id: space.id, type: space.type, name: space.name, timezone: space.timezone, role: membership.role, iconId: blobRef.blobId })
      .from(membership)
      .innerJoin(space, eq(space.id, membership.spaceId))
      .leftJoin(blobRef, and(eq(blobRef.spaceId, space.id), eq(blobRef.refType, ICON_REF_TYPE), eq(blobRef.refId, space.id), isNull(blobRef.releasedAt)))
      .where(eq(membership.userId, userId))
      .orderBy(asc(space.createdAt)),
    db.select().from(userSpaceDefault).where(eq(userSpaceDefault.userId, userId)),
  ]);
  const defaultIds = new Set(defaults.map((d) => d.spaceId));
  return rows.map(({ iconId, ...row }) => ({
    ...row,
    timezone: canonicalTimeZone(row.timezone) ?? row.timezone,
    isDefault: defaultIds.has(row.id),
    icon: iconUrl(row.id, iconId),
  }));
}

/** The space plus the caller's membership; throws not_found for non-members so space ids don't leak. */
export async function loadMemberSpace(
  env: Env,
  spaceId: string,
  userId: string,
  via: string,
  connectionId: string | null = null,
): Promise<{ space: SpaceRecord; actor: Actor }> {
  const row = await createDb(env)
    .select({ space, role: membership.role, displayName: membership.displayName })
    .from(membership)
    .innerJoin(space, eq(space.id, membership.spaceId))
    .where(and(eq(membership.spaceId, spaceId), eq(membership.userId, userId)))
    .get();
  if (!row) throw new SpaceError("not_found", "Space not found, or you are not a member of it.");
  return {
    space: toRecord(row.space),
    actor: { userId, role: row.role, displayName: row.displayName, via, connectionId },
  };
}

export const createSpaceInput = z.object({
  type: z.string(),
  name: z.string().trim().min(1).max(80),
  timezone: timeZoneInput,
  displayName: z.string().trim().min(1).max(40),
  locale: z.enum(LOCALES).optional(),
  settings: z.record(z.string(), z.unknown()).default({}),
});

/** `fallbackLocale` is the creator's viewer locale, used when the input names none. */
export async function createSpace(env: Env, userId: string, input: z.input<typeof createSpaceInput>, fallbackLocale: Locale = "zh-CN") {
  const parsed = createSpaceInput.safeParse(input);
  if (!parsed.success) throw new SpaceError("invalid_input", z.prettifyError(parsed.error));
  const { type: typeId, name, timezone, displayName } = parsed.data;
  // Older clients sent the language as a feeding setting.
  const legacy = parsed.data.settings.locale;
  const locale = parsed.data.locale ?? (isLocale(legacy) ? legacy : fallbackLocale);
  const type = requireSpaceType(typeId);
  const settings = type.settingsSchema.safeParse(parsed.data.settings);
  if (!settings.success) throw new SpaceError("invalid_input", z.prettifyError(settings.error));
  if (typeId === "app") await checkNewApp(env, userId);

  const id = crypto.randomUUID();
  const now = new Date();
  const record: SpaceRecord = { id, type: typeId, name, timezone, locale, settings: settings.data, seq: 0 };
  await env.DB.batch([
    env.DB.prepare("INSERT INTO space (id, type, name, timezone, locale, settings, seq, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)").bind(
      id, typeId, name, timezone, locale, JSON.stringify(settings.data), userId, now.getTime(),
    ),
    env.DB.prepare("INSERT INTO membership (space_id, user_id, role, display_name, joined_at) VALUES (?, ?, 'owner', ?, ?)").bind(id, userId, displayName, now.getTime()),
    // The type's starter rows land in the same batch: a space never exists without them.
    ...(type.initSpaceData?.(env, record, userId) ?? []),
  ]);
  return id;
}

export const updateSpaceInput = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  timezone: timeZoneInput.optional(),
  locale: z.enum(LOCALES).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

export async function updateSpace(env: Env, actor: Actor, target: SpaceRecord, input: unknown) {
  if (!hasRole(actor.role, "admin")) throw new SpaceError("forbidden", "Only admins and the owner can change space settings.");
  const parsed = updateSpaceInput.safeParse(input);
  if (!parsed.success) throw new SpaceError("invalid_input", z.prettifyError(parsed.error));
  const patch: Partial<typeof space.$inferInsert> = {};
  if (parsed.data.name) patch.name = parsed.data.name;
  if (parsed.data.timezone) patch.timezone = parsed.data.timezone;
  if (parsed.data.locale) patch.locale = parsed.data.locale;
  if (parsed.data.settings) {
    const settings = requireSpaceType(target.type).settingsSchema.safeParse({ ...target.settings, ...parsed.data.settings });
    if (!settings.success) throw new SpaceError("invalid_input", z.prettifyError(settings.error));
    patch.settings = JSON.stringify(settings.data);
  }
  if (Object.keys(patch).length) await createDb(env).update(space).set(patch).where(eq(space.id, target.id));
  if (patch.timezone && patch.timezone !== target.timezone) await requireSpaceType(target.type).onTimezoneChange?.(env, { ...target, timezone: patch.timezone });
}

export async function deleteSpace(env: Env, actor: Actor, target: SpaceRecord) {
  if (actor.role !== "owner") throw new SpaceError("forbidden", "Only the owner can delete a space.");
  const type = requireSpaceType(target.type);
  const blobStatements = deleteSpaceBlobStatements(env, target.id, new Date(), Boolean(type.purgeSpaceData));
  const results = await env.DB.batch([
    ...blobStatements,
    ...type.deleteSpaceData(env, target.id),
    env.DB.prepare("DELETE FROM space WHERE id = ?").bind(target.id),
  ]);
  // A tombstone was written: start purging files and the type's data outside D1 now; the cron sweep retries.
  if (results[0]?.meta.changes) {
    try {
      await env.NOTIFY_QUEUE.send({ kind: "purge_space", spaceId: target.id });
    } catch (error) {
      console.error("purge_space enqueue failed; the sweep will pick it up", error);
    }
  }
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

export async function listMembers(env: Env, spaceId: string) {
  return createDb(env)
    .select({ userId: membership.userId, displayName: membership.displayName, role: membership.role, email: user.email, joinedAt: membership.joinedAt })
    .from(membership)
    .innerJoin(user, eq(user.id, membership.userId))
    .where(eq(membership.spaceId, spaceId))
    .orderBy(asc(membership.joinedAt));
}

async function loadMembership(env: Env, spaceId: string, userId: string) {
  const row = await createDb(env)
    .select()
    .from(membership)
    .where(and(eq(membership.spaceId, spaceId), eq(membership.userId, userId)))
    .get();
  if (!row) throw new SpaceError("not_found", "Member not found");
  return row;
}

export async function changeMemberRole(env: Env, actor: Actor, spaceId: string, targetUserId: string, role: Role) {
  const target = await loadMembership(env, spaceId, targetUserId);
  if (targetUserId === actor.userId) throw new SpaceError("forbidden", "You cannot change your own role.");
  if (!canManageMember(actor.role, target.role) || !canGrantRole(actor.role, role)) {
    throw new SpaceError("forbidden", "You cannot give this member that role.");
  }
  await createDb(env)
    .update(membership)
    .set({ role })
    .where(and(eq(membership.spaceId, spaceId), eq(membership.userId, targetUserId)));
}

export async function renameMember(env: Env, actor: Actor, spaceId: string, targetUserId: string, displayName: string) {
  const name = displayName.trim();
  if (!name || name.length > 40) throw new SpaceError("invalid_input", "Display name must be 1–40 characters.");
  const target = await loadMembership(env, spaceId, targetUserId);
  if (targetUserId !== actor.userId && !canManageMember(actor.role, target.role)) {
    throw new SpaceError("forbidden", "You cannot rename this member.");
  }
  await createDb(env)
    .update(membership)
    .set({ displayName: name })
    .where(and(eq(membership.spaceId, spaceId), eq(membership.userId, targetUserId)));
}

/** Remove a member (or leave, when target is the actor). Their agents lose access immediately. */
export async function removeMember(env: Env, actor: Actor, spaceId: string, targetUserId: string) {
  const target = await loadMembership(env, spaceId, targetUserId);
  const leaving = targetUserId === actor.userId;
  if (leaving && target.role === "owner") {
    throw new SpaceError("forbidden", "Transfer ownership before leaving the space.");
  }
  if (!leaving && !canManageMember(actor.role, target.role)) {
    throw new SpaceError("forbidden", "You cannot remove this member.");
  }
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM membership WHERE space_id = ? AND user_id = ?").bind(spaceId, targetUserId),
    env.DB.prepare("DELETE FROM user_space_default WHERE space_id = ? AND user_id = ?").bind(spaceId, targetUserId),
    env.DB.prepare("DELETE FROM notification_pref WHERE space_id = ? AND user_id = ?").bind(spaceId, targetUserId),
    env.DB.prepare("UPDATE agent_connection SET revoked_at = ? WHERE space_id = ? AND user_id = ? AND revoked_at IS NULL").bind(now, spaceId, targetUserId),
  ]);
  const row = await createDb(env).select({ type: space.type }).from(space).where(eq(space.id, spaceId)).get();
  try {
    await spaceTypes.get(row?.type ?? "")?.onMemberRemoved?.(env, spaceId, targetUserId);
  } catch (error) {
    console.error("onMemberRemoved failed", error);
  }
}

export async function transferOwnership(env: Env, actor: Actor, spaceId: string, targetUserId: string) {
  if (actor.role !== "owner") throw new SpaceError("forbidden", "Only the owner can transfer ownership.");
  if (targetUserId === actor.userId) throw new SpaceError("invalid_input", "You already own this space.");
  await loadMembership(env, spaceId, targetUserId);
  // Demote first: the partial unique index allows only one owner at a time.
  await env.DB.batch([
    env.DB.prepare("UPDATE membership SET role = 'admin', kept_at = NULL WHERE space_id = ? AND user_id = ?").bind(spaceId, actor.userId),
    env.DB.prepare("UPDATE membership SET role = 'owner' WHERE space_id = ? AND user_id = ?").bind(spaceId, targetUserId),
    env.DB.prepare("UPDATE machine SET kept_at = NULL WHERE space_id = ?").bind(spaceId),
  ]);
}

// ---------------------------------------------------------------------------
// Invitations
// ---------------------------------------------------------------------------

export const createInvitationInput = z.object({
  role: z.enum(["viewer", "member", "admin"]),
  email: z.email().optional(),
  displayName: z.string().trim().min(1).max(40).optional(),
});

export async function createInvitation(env: Env, actor: Actor, spaceId: string, input: unknown) {
  const parsed = createInvitationInput.safeParse(input);
  if (!parsed.success) throw new SpaceError("invalid_input", z.prettifyError(parsed.error));
  if (!canGrantRole(actor.role, parsed.data.role)) {
    throw new SpaceError("forbidden", "Only admins and the owner can invite, and never above their own role.");
  }
  const token = randomToken();
  const now = Date.now();
  const id = crypto.randomUUID();
  await createDb(env)
    .insert(invitation)
    .values({
      id,
      spaceId,
      role: parsed.data.role,
      email: parsed.data.email?.toLowerCase() ?? null,
      displayName: parsed.data.displayName ?? null,
      tokenHash: await sha256(token),
      invitedBy: actor.userId,
      expiresAt: new Date(now + INVITATION_TTL_MS),
      createdAt: new Date(now),
    });
  return { id, token, url: `${env.APP_URL}/invite/${token}` };
}

export async function listInvitations(env: Env, spaceId: string) {
  return createDb(env)
    .select({ id: invitation.id, email: invitation.email, role: invitation.role, displayName: invitation.displayName, expiresAt: invitation.expiresAt })
    .from(invitation)
    .where(and(eq(invitation.spaceId, spaceId), isNull(invitation.acceptedAt), isNull(invitation.revokedAt), gt(invitation.expiresAt, new Date())))
    .orderBy(desc(invitation.createdAt));
}

export async function revokeInvitation(env: Env, actor: Actor, spaceId: string, invitationId: string) {
  if (!hasRole(actor.role, "admin")) throw new SpaceError("forbidden", "Only admins and the owner can revoke invitations.");
  await createDb(env)
    .update(invitation)
    .set({ revokedAt: new Date() })
    .where(and(eq(invitation.id, invitationId), eq(invitation.spaceId, spaceId)));
}

export async function previewInvitation(env: Env, token: string) {
  const row = await createDb(env)
    .select({ invitation, spaceName: space.name, spaceType: space.type })
    .from(invitation)
    .innerJoin(space, eq(space.id, invitation.spaceId))
    .where(eq(invitation.tokenHash, await sha256(token)))
    .get();
  if (!row || row.invitation.acceptedAt || row.invitation.revokedAt || row.invitation.expiresAt.getTime() < Date.now()) {
    throw new SpaceError("not_found", "This invitation is invalid, used or expired.");
  }
  return row;
}

export async function acceptInvitation(
  env: Env,
  current: { id: string; email: string; name: string },
  token: string,
  displayName?: string,
) {
  const { invitation: invite } = await previewInvitation(env, token);
  if (invite.email && invite.email !== current.email.toLowerCase()) {
    throw new SpaceError("forbidden", `This invitation is for ${invite.email}. Sign in with that address to accept it.`);
  }
  const existing = await createDb(env)
    .select({ role: membership.role })
    .from(membership)
    .where(and(eq(membership.spaceId, invite.spaceId), eq(membership.userId, current.id)))
    .get();
  if (existing) throw new SpaceError("conflict", "You are already a member of this space.");
  const now = Date.now();
  const name = (displayName?.trim() || invite.displayName || current.name || current.email).slice(0, 40);
  // The accepted_at guard makes acceptance single-use even under concurrent requests.
  const [claimed] = await env.DB.batch([
    env.DB.prepare("UPDATE invitation SET accepted_at = ?, accepted_by = ? WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL").bind(now, current.id, invite.id),
    env.DB.prepare(
      "INSERT INTO membership (space_id, user_id, role, display_name, joined_at) SELECT ?, ?, ?, ?, ? WHERE changes() = 1",
    ).bind(invite.spaceId, current.id, invite.role, name, now),
  ]);
  if (!claimed?.meta.changes) throw new SpaceError("not_found", "This invitation is invalid, used or expired.");
  return invite.spaceId;
}

// ---------------------------------------------------------------------------
// Default space per type (root MCP resolution)
// ---------------------------------------------------------------------------

export async function setDefaultSpace(env: Env, userId: string, spaceId: string) {
  const { space: target } = await loadMemberSpace(env, spaceId, userId, "Web");
  await createDb(env)
    .insert(userSpaceDefault)
    .values({ userId, spaceType: target.type, spaceId })
    .onConflictDoUpdate({ target: [userSpaceDefault.userId, userSpaceDefault.spaceType], set: { spaceId } });
  return target;
}

/**
 * Root MCP: which space a type tool targets when the agent omits spaceId.
 * Explicit id → default for the type → the only space of the type → error listing candidates.
 */
/** Explicit id, else the default space, else the only match. `allowed` limits a type-less lookup to those types. */
export async function resolveSpaceId(env: Env, userId: string, typeId: string | null, spaceId?: string, allowed?: ReadonlySet<string>): Promise<string> {
  if (spaceId) return spaceId;
  const spaces = (await listSpacesForUser(env, userId)).filter((s) => (typeId ? s.type === typeId : !allowed || allowed.has(s.type)));
  const fallback = spaces.find((s) => s.isDefault) ?? (spaces.length === 1 ? spaces[0] : undefined);
  if (fallback) return fallback.id;
  if (!spaces.length) {
    throw new SpaceError("not_found", typeId ? `You are not a member of any ${typeId} space.` : "You are not a member of any space.");
  }
  throw new SpaceError(
    "space_required",
    "You belong to several matching spaces and none is the default. Ask the user which one, then pass spaceId (or call set_default_space).",
    { candidates: spaces.map(({ id, name, type }) => ({ id, name, type })) },
  );
}

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------

export async function getActivity(env: Env, spaceId: string, options: { sinceSeq?: number; limit?: number } = {}) {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const db = createDb(env);
  const where = options.sinceSeq === undefined
    ? eq(activity.spaceId, spaceId)
    : and(eq(activity.spaceId, spaceId), gt(activity.seq, options.sinceSeq));
  const rows = await db
    .select({
      seq: activity.seq,
      at: activity.at,
      actorUserId: activity.actorUserId,
      actor: membership.displayName,
      via: activity.via,
      tool: activity.tool,
      action: activity.action,
      entityType: activity.entityType,
      entityId: activity.entityId,
      summary: activity.summary,
    })
    .from(activity)
    .leftJoin(membership, and(eq(membership.spaceId, activity.spaceId), eq(membership.userId, activity.actorUserId)))
    .where(where)
    // With a cursor read forward from it; without one return the latest entries.
    .orderBy(options.sinceSeq === undefined ? desc(activity.seq) : asc(activity.seq))
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  if (options.sinceSeq === undefined) page.reverse();
  const items = page.map((row) => ({ ...row, actor: row.actor ?? "former member", at: row.at.toISOString() }));
  const cursor = items.at(-1)?.seq ?? options.sinceSeq ?? 0;
  return { items, cursor, hasMore: options.sinceSeq === undefined ? false : hasMore };
}

export async function getNotificationPref(env: Env, userId: string, spaceId: string) {
  const row = await createDb(env)
    .select()
    .from(notificationPref)
    .where(and(eq(notificationPref.userId, userId), eq(notificationPref.spaceId, spaceId)))
    .get();
  if (!row) return { userId, spaceId, enabled: true, quietStart: null, quietEnd: null, reminderKinds: {} as Record<string, boolean> };
  return { ...row, reminderKinds: JSON.parse(row.reminderKinds) as Record<string, boolean> };
}

export const notificationPrefInput = z.object({
  enabled: z.boolean(),
  quietStart: z.number().int().min(0).max(1439).nullable(),
  quietEnd: z.number().int().min(0).max(1439).nullable(),
  /** Reminder kind → on/off; omitted = keep what is stored. */
  reminderKinds: z.record(z.string().max(32), z.boolean()).optional(),
}).refine((v) => (v.quietStart === null) === (v.quietEnd === null), "Set both quiet-hour bounds or neither");

export async function setNotificationPref(env: Env, userId: string, spaceId: string, input: unknown) {
  const parsed = notificationPrefInput.safeParse(input);
  if (!parsed.success) throw new SpaceError("invalid_input", z.prettifyError(parsed.error));
  const { reminderKinds, ...rest } = parsed.data;
  const set = reminderKinds === undefined ? rest : { ...rest, reminderKinds: JSON.stringify(reminderKinds) };
  await createDb(env)
    .insert(notificationPref)
    .values({ userId, spaceId, ...set })
    .onConflictDoUpdate({ target: [notificationPref.userId, notificationPref.spaceId], set });
}
