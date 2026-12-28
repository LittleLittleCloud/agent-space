import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * A computer added to a "machine" space. The connector on that computer holds
 * `secret` (only its hash is stored) and keeps a WebSocket open to the
 * machine's Durable Object. Until it pairs, the row carries a one-time code.
 */
export const machine = sqliteTable(
  "machine",
  {
    id: text("id").primaryKey(),
    spaceId: text("space_id").notNull(),
    name: text("name").notNull(),
    /** JSON: { network: boolean, gpu: boolean }, applied by the connector to the work container. */
    settings: text("settings").notNull().default("{}"),
    pairingCodeHash: text("pairing_code_hash").unique(),
    pairingExpiresAt: integer("pairing_expires_at", { mode: "timestamp_ms" }),
    secretHash: text("secret_hash"),
    pairedAt: integer("paired_at", { mode: "timestamp_ms" }),
    /** JSON reported by the connector on connect: hostname, os, arch, connector version. */
    hostInfo: text("host_info"),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    /** Chosen by the space's owner to work when their plan has fewer computers (src/platform/plans.ts). */
    keptAt: integer("kept_at", { mode: "timestamp_ms" }),
    createdBy: text("created_by").notNull(),
    createdVia: text("created_via").notNull(),
    recordedAt: integer("recorded_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("machine_space_idx").on(t.spaceId)],
);

/**
 * Pairing that starts on the computer: the connector asks for a code (`POST /machines/requests`),
 * shows it, and polls with `token` while the space owner enters the code on the space page. Entering
 * it creates the machine and sets `machineId`; the next poll hands the connector its secret and the
 * request is deleted. Valid for 10 minutes.
 */
export const machineRequest = sqliteTable("machine_request", {
  id: text("id").primaryKey(),
  codeHash: text("code_hash").notNull().unique(),
  tokenHash: text("token_hash").notNull(),
  /** JSON: what the connector reported (hostname, os, arch, connector version), shown to the owner. */
  hostInfo: text("host_info").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  /** Set when the owner entered the code: the machine it became. */
  machineId: text("machine_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});
