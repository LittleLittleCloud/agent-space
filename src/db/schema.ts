import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// ---------------------------------------------------------------------------
// Better Auth core tables
// ---------------------------------------------------------------------------

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index("session_user_id_idx").on(t.userId)],
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp" }),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp" }),
    scope: text("scope"),
    password: text("password"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  },
  (t) => [
    index("account_user_id_idx").on(t.userId),
    uniqueIndex("account_provider_account_idx").on(t.providerId, t.accountId),
  ],
);

export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }),
    updatedAt: integer("updated_at", { mode: "timestamp" }),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

// ---------------------------------------------------------------------------
// Platform tables (shared by every space type)
// ---------------------------------------------------------------------------

export const ROLES = ["viewer", "member", "admin", "owner"] as const;
export type Role = (typeof ROLES)[number];

export const space = sqliteTable(
  "space",
  {
    id: text("id").primaryKey(),
    /** Space type id (e.g. "feeding"). Immutable after creation. */
    type: text("type").notNull(),
    name: text("name").notNull(),
    /** IANA time zone used to interpret "today", "just now", quiet hours. */
    timezone: text("timezone").notNull(),
    /** Language of text the whole space shares: activity lines, push notifications, invitation emails. */
    locale: text("locale", { enum: ["zh-CN", "en"] }).notNull().default("zh-CN"),
    /** Type-specific settings, validated by the type's settings schema. */
    settings: text("settings").notNull().default("{}"),
    /** Monotonic write counter; every write increments it and stamps an activity row. */
    seq: integer("seq").notNull().default(0),
    /** Upper end of the last reminder sweep window (see push/reminders.ts). */
    remindersSweptAt: integer("reminders_swept_at", { mode: "timestamp_ms" }),
    createdBy: text("created_by").notNull().references(() => user.id),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("space_type_idx").on(t.type)],
);

export const membership = sqliteTable(
  "membership",
  {
    spaceId: text("space_id").notNull().references(() => space.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    role: text("role", { enum: ROLES }).notNull(),
    /** How this member is called inside the space ("Mom", "Grandma"). */
    displayName: text("display_name").notNull(),
    joinedAt: integer("joined_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.spaceId, t.userId] }),
    index("membership_user_idx").on(t.userId),
    // Exactly one owner per space (at most one enforced here; at least one by the service).
    uniqueIndex("membership_single_owner_idx").on(t.spaceId).where(sql`role = 'owner'`),
  ],
);

export const invitation = sqliteTable(
  "invitation",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").notNull().references(() => space.id, { onDelete: "cascade" }),
    /** Optional: when set, only this email may accept. */
    email: text("email"),
    role: text("role", { enum: ["viewer", "member", "admin"] }).notNull(),
    displayName: text("display_name"),
    tokenHash: text("token_hash").notNull().unique(),
    invitedBy: text("invited_by").notNull().references(() => user.id),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    acceptedAt: integer("accepted_at", { mode: "timestamp_ms" }),
    acceptedBy: text("accepted_by").references(() => user.id),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("invitation_space_idx").on(t.spaceId)],
);

/** One OAuth grant: a user authorized an agent client to act for them. */
export const agentConnection = sqliteTable(
  "agent_connection",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    clientId: text("client_id").notNull(),
    clientName: text("client_name").notNull(),
    /** null = root grant (every space the user belongs to, now and later). */
    spaceId: text("space_id").references(() => space.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("agent_connection_user_idx").on(t.userId)],
);

/**
 * One account of an outside service a user added under Settings → Connections (#129). Apps send
 * its secret in request headers through ctx.secret; the secret itself never leaves the platform.
 */
export const userConnection = sqliteTable(
  "user_connection",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    /** What app code passes to ctx.secret, e.g. "cloudflare-main". Unique per user. */
    name: text("name").notNull(),
    /** A connector id from src/connectors, or "custom" for a pasted API key. */
    connector: text("connector").notNull(),
    /** "api_key" or "oauth". */
    auth: text("auth").notNull(),
    /** JSON array: the only hosts the secret is sent to. */
    hosts: text("hosts").notNull(),
    /** A non-secret label of the account, such as a store domain. Shown to the user only. */
    account: text("account"),
    /** OAuth: the scopes granted, space-separated. */
    scopes: text("scopes"),
    /** Encrypted (src/platform/service-connections.ts): the key, or the OAuth tokens as JSON. */
    secret: text("secret").notNull(),
    /** Raised on every change of the secret; a token refresh saves only if it is unchanged. */
    secretVersion: integer("secret_version").notNull().default(1),
    /** OAuth: when the access token expires. */
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    /** OAuth: while set and in the future, one run is refreshing the token; the others wait for it. */
    refreshUntil: integer("refresh_until", { mode: "timestamp_ms" }),
    /** "ok", or "reconnect" once a refresh failed: requests fail until the user connects again. */
    status: text("status").notNull().default("ok"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("user_connection_name_idx").on(t.userId, t.name)],
);

/** The owner's connections an app space may use. Cleared when ownership changes: only the owner writes the code. */
export const spaceConnection = sqliteTable(
  "space_connection",
  {
    spaceId: text("space_id").notNull().references(() => space.id, { onDelete: "cascade" }),
    connectionId: text("connection_id").notNull().references(() => userConnection.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.connectionId] }), index("space_connection_connection_idx").on(t.connectionId)],
);

/** Every write in a space. Doubles as the sync cursor (seq) and the notification outbox (notified_at). */
export const activity = sqliteTable(
  "activity",
  {
    spaceId: text("space_id").notNull().references(() => space.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    actorUserId: text("actor_user_id").notNull().references(() => user.id),
    connectionId: text("connection_id"),
    /** Agent client name or "Web". */
    via: text("via").notNull(),
    tool: text("tool").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    action: text("action").notNull(),
    /** Human-readable one-liner, also used as the notification body. */
    summary: text("summary").notNull(),
    /** JSON: { before?, after?, undoesSeq? } */
    data: text("data").notNull().default("{}"),
    notify: integer("notify", { mode: "boolean" }).notNull().default(false),
    notifiedAt: integer("notified_at", { mode: "timestamp_ms" }),
    at: integer("at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.spaceId, t.seq] }),
    index("activity_actor_idx").on(t.spaceId, t.actorUserId, t.seq),
    index("activity_outbox_idx").on(t.notify, t.notifiedAt),
  ],
);

export const idempotencyKey = sqliteTable(
  "idempotency_key",
  {
    spaceId: text("space_id").notNull().references(() => space.id, { onDelete: "cascade" }),
    clientRequestId: text("client_request_id").notNull(),
    actorUserId: text("actor_user_id").notNull(),
    tool: text("tool").notNull(),
    response: text("response").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.clientRequestId] })],
);

export const userSpaceDefault = sqliteTable(
  "user_space_default",
  {
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    spaceType: text("space_type").notNull(),
    spaceId: text("space_id").notNull().references(() => space.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.spaceType] })],
);

export const pushSubscription = sqliteTable(
  "push_subscription",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("push_subscription_user_idx").on(t.userId)],
);

export const notificationPref = sqliteTable(
  "notification_pref",
  {
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    spaceId: text("space_id").notNull().references(() => space.id, { onDelete: "cascade" }),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    /** Quiet hours in minutes after midnight, space time zone. Both null = none. */
    quietStart: integer("quiet_start"),
    quietEnd: integer("quiet_end"),
    /** JSON: reminder kind → false to turn it off, e.g. {"daily": false}. Missing = on. */
    reminderKinds: text("reminder_kinds").notNull().default("{}"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.spaceId] })],
);

/**
 * Reminder outbox: one row per (space, key). The primary key is the dedup
 * record; sent_at marks delivery (or expiry).
 */
export const reminder = sqliteTable(
  "reminder",
  {
    spaceId: text("space_id").notNull().references(() => space.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    kind: text("kind").notNull(),
    dueAt: integer("due_at", { mode: "timestamp_ms" }).notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    url: text("url").notNull(),
    sentAt: integer("sent_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.key] }), index("reminder_outbox_idx").on(t.sentAt, t.dueAt)],
);

// ---------------------------------------------------------------------------
// Blob storage (files in R2; see src/platform/blobs.ts)
// ---------------------------------------------------------------------------

export const BLOB_KINDS = ["image", "audio", "document", "video"] as const;
export type BlobKind = (typeof BLOB_KINDS)[number];

/**
 * One immutable file in a space. Every R2 object under spaces/<space>/<id>/ has
 * a row here: the row is written before the objects and deleted after them.
 * A blob with no blob_ref row is staged (uploaded, not yet used by a record).
 */
export const blob = sqliteTable(
  "blob",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").notNull().references(() => space.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: BLOB_KINDS }).notNull(),
    /** MIME type of what is stored: image/webp for images, the original type for everything else. */
    mime: text("mime").notNull(),
    /** Sum of every stored variant, the unit the space quota counts. */
    bytes: integer("bytes").notNull(),
    width: integer("width"),
    height: integer("height"),
    durationMs: integer("duration_ms"),
    /** When the photo or video was taken (EXIF, or the MP4/MOV creation time), if known. */
    takenAt: integer("taken_at", { mode: "timestamp_ms" }),
    /** Of the uploaded bytes, for de-duplicating retries. A video uploaded in parts has "parts:<id>" instead and is never de-duplicated. */
    sha256: text("sha256").notNull(),
    uploadedBy: text("uploaded_by").notNull(),
    /** Agent client name or "Web". */
    uploadedVia: text("uploaded_via").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    /** Set once every variant is in R2; until then nothing may use or serve it. */
    readyAt: integer("ready_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("blob_space_created_idx").on(t.spaceId, t.createdAt),
    index("blob_space_sha_idx").on(t.spaceId, t.sha256),
    index("blob_uploader_created_idx").on(t.uploadedBy, t.createdAt),
  ],
);

/** Which record uses a blob. The primary key is the blob, so a blob belongs to at most one record. */
export const blobRef = sqliteTable(
  "blob_ref",
  {
    blobId: text("blob_id").primaryKey().references(() => blob.id, { onDelete: "cascade" }),
    spaceId: text("space_id").notNull(),
    /** "<type>.<entity>", e.g. "feeding.photo". */
    refType: text("ref_type").notNull(),
    refId: text("ref_id").notNull(),
    attachedAt: integer("attached_at", { mode: "timestamp_ms" }).notNull(),
    /** Set when the record is soft-deleted; cleared by undo. Purged 30 days later. */
    releasedAt: integer("released_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("blob_ref_record_idx").on(t.spaceId, t.refType, t.refId), index("blob_ref_released_idx").on(t.releasedAt)],
);

/** Tombstone for a deleted space whose R2 objects still need deleting. */
export const blobPurge = sqliteTable("blob_purge", {
  spaceId: text("space_id").primaryKey(),
  requestedAt: integer("requested_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * How much user code a space ran, per UTC day (src/platform/code-runner.ts). Counts only, kept when
 * the space is deleted so past costs stay explainable.
 */
export const codeUsage = sqliteTable(
  "code_usage",
  {
    spaceId: text("space_id").notNull(),
    /** YYYY-MM-DD, UTC: the day Cloudflare bills a Dynamic Worker for. */
    day: text("day").notNull(),
    runs: integer("runs").notNull(),
    failures: integer("failures").notNull(),
    /** Wall time, waiting included. CPU time is not available to the Worker. */
    durationMs: integer("duration_ms").notNull(),
    /** Requests the code made through ctx.fetch. */
    fetches: integer("fetches").notNull().default(0),
    /** Of the runs, those the platform started on a schedule (app_schedule). */
    scheduledRuns: integer("scheduled_runs").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.day] })],
);

/**
 * Usage that code_usage does not hold, per space, UTC day and meter (src/platform/meter.ts):
 * counts that add up (state_writes, image_transforms, machine_calls) and a size that is set
 * (state_bytes: the app's state at the end of its last change that day). Kept when the space is deleted.
 */
export const usageMeter = sqliteTable(
  "usage_meter",
  {
    spaceId: text("space_id").notNull(),
    day: text("day").notNull(),
    meter: text("meter").notNull(),
    quantity: integer("quantity").notNull(),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.day, t.meter] })],
);

/**
 * The usage ledger: what each owner's spaces used per closed UTC day, by meter (src/platform/billing.ts).
 * Written once a day for the day before, so it stays when a space is deleted or changes hands.
 */
export const ownerUsage = sqliteTable(
  "owner_usage",
  {
    ownerId: text("owner_id").notNull(),
    day: text("day").notNull(),
    meter: text("meter").notNull(),
    quantity: integer("quantity").notNull(),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.day, t.meter] })],
);

/** Days already written to owner_usage. */
export const usageRollup = sqliteTable("usage_rollup", {
  day: text("day").primaryKey(),
  rolledAt: integer("rolled_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * Credit given to a user, spent on the usage of the spaces they own before anything is charged.
 * Only ever added to: a correction is another row, negative. The starter credit is a row too
 * (id `starter:<user id>`), written at sign-up.
 */
export const creditGrant = sqliteTable(
  "credit_grant",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    amountCents: integer("amount_cents").notNull(),
    /** Shown to the user next to the amount. "starter" for the sign-up credit. */
    reason: text("reason").notNull(),
    /** Who gave it: "system", or the operator who ran the grant script. */
    grantedBy: text("granted_by").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("credit_grant_user_idx").on(t.userId)],
);

export * from "../spaces/app/schema";
export * from "../spaces/feeding/schema";
export * from "../spaces/machine/schema";

/**
 * A space that now lives on another deployment (the 2026-12 split: baby logs to feed.*, shared
 * computers to machine.*). Its old addresses here redirect to the same path on `host`.
 */
export const spaceMoved = sqliteTable("space_moved", {
  spaceId: text("space_id").primaryKey(),
  host: text("host").notNull(),
});
