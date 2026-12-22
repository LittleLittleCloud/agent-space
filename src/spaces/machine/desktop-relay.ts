/**
 * Remote desktop relay, inside the machine's Durable Object (MachineDO), next to the connector's control
 * WebSocket. Each viewing session is a pair of WebSockets tagged desk:<sid>: the viewer's browser ("view")
 * and a second connection from msc ("msc") that carries the container's VNC byte stream. Binary frames go
 * from one to the other unchanged; neither side is parsed here.
 *
 *   1. POST /api/spaces/:id/machines/:mid/desktop  → the DO issues a ticket: { sid, token }, single use, 60 s.
 *   2. The browser opens /machines/:mid/desktop/view with the token in Sec-WebSocket-Protocol.
 *   3. The DO asks the connector for desktop_open { sid, mode } on the control socket.
 *   4. msc dials /machines/:mid/desktop/:sid/connect (machine secret) and pipes VNC into it.
 *
 * VNC speaks first (the server sends its version), so nothing is lost while msc dials in. View-only is
 * enforced at the computer: msc connects a view session to x11vnc's -viewonly port.
 * Everything here is wrapped so a relay error closes that session only, never the control socket.
 */
import type { Env } from "../../env";
import { sha256, randomToken } from "../../lib/crypto";
import { recordMeters } from "../../platform/meter";

/** A ticket must be used this soon after it is issued. */
export const TICKET_TTL_MS = 60_000;
/** A session ends after this long, viewer or not. */
export const MAX_SESSION_MS = 60 * 60_000;
/** The connector has this long to dial in for a session. */
export const MSC_DIAL_MS = 30_000;

export type DesktopMode = "view" | "control";

export type ControlAttachment = { kind?: "control"; machineId: string; spaceId: string; connectedAt: number };
export type ViewAttachment = {
  kind: "view";
  machineId: string;
  spaceId: string;
  sid: string;
  userId: string;
  displayName: string;
  via: string;
  mode: DesktopMode;
  connectedAt: number;
};
export type MscAttachment = { kind: "msc"; sid: string; connectedAt: number };
export type Attachment = ControlAttachment | ViewAttachment | MscAttachment;

export type Ticket = { sid: string; userId: string; displayName: string; via: string; mode: DesktopMode; spaceId: string; machineId: string; expiresAt: number };

/** Who took over the desktop's mouse and keyboard; the computer tool's input waits while it is set. */
export type DesktopControl = { sid: string; userId: string; displayName: string; since: number };

export const deskTag = (sid: string) => `desk:${sid}`;
const ticketKey = (hash: string) => `desk-ticket:${hash}`;
export const CONTROL_KEY = "desk-control";

export async function issueTicket(storage: DurableObjectStorage, ticket: Omit<Ticket, "sid" | "expiresAt">) {
  const sid = crypto.randomUUID();
  // base64url: valid in Sec-WebSocket-Protocol.
  const token = randomToken(32);
  await storage.put(ticketKey(await sha256(token)), { ...ticket, sid, expiresAt: Date.now() + TICKET_TTL_MS } satisfies Ticket);
  return { sid, token };
}

/** Takes a ticket: valid once, before it expires. */
export async function takeTicket(storage: DurableObjectStorage, token: string): Promise<Ticket | null> {
  const key = ticketKey(await sha256(token));
  const ticket = await storage.get<Ticket>(key);
  if (!ticket) return null;
  await storage.delete(key);
  return ticket.expiresAt >= Date.now() ? ticket : null;
}

/** The token offered by the browser: the subprotocol that isn't "binary". */
export function tokenFromProtocols(header: string | null): string | null {
  const offered = (header ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  return offered.find((p) => p !== "binary") ?? null;
}

/** The other end of a session, or null. */
export function peerOf(ctx: DurableObjectState, ws: WebSocket, sid: string): WebSocket | null {
  return ctx.getWebSockets(deskTag(sid)).find((other) => other !== ws) ?? null;
}

export function viewerOf(ctx: DurableObjectState, sid: string): WebSocket | null {
  return ctx.getWebSockets(deskTag(sid)).find((ws) => (ws.deserializeAttachment() as Attachment).kind === "view") ?? null;
}

export function closeQuietly(ws: WebSocket | null, code: number, reason: string) {
  try {
    ws?.close(code, reason.slice(0, 120));
  } catch {
    // Already closed.
  }
}

/** The viewing sessions open now. */
export function sessions(ctx: DurableObjectState) {
  return ctx
    .getWebSockets("view")
    .map((ws) => ws.deserializeAttachment() as ViewAttachment)
    .map((a) => ({ sid: a.sid, userId: a.userId, displayName: a.displayName, mode: a.mode, since: a.connectedAt, connector: Boolean(peerOfSid(ctx, a.sid)) }));
}

const peerOfSid = (ctx: DurableObjectState, sid: string) =>
  ctx.getWebSockets(deskTag(sid)).find((ws) => (ws.deserializeAttachment() as Attachment).kind === "msc") ?? null;

/**
 * What the DO used for one session, recorded when it ends: the session's length (billed as desktop_seconds,
 * and as machine_do_seconds: the DO stays awake while frames flow) and the messages it received.
 */
export async function recordSession(env: Env, spaceId: string, ms: number, messages: number) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  await recordMeters(env, spaceId, { add: { desktop_seconds: seconds, machine_do_seconds: seconds, machine_do_messages: messages } });
}
