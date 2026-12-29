import { DurableObject } from "cloudflare:workers";

import type { Env } from "../../env";
import { isLocale } from "../../i18n";
import { commitActivity } from "../../platform/executor";
import { recordMeters } from "../../platform/meter";
import {
  type Attachment,
  CONTROL_KEY,
  closeQuietly,
  type ControlAttachment,
  type DesktopControl,
  type DesktopMode,
  deskTag,
  issueTicket,
  MAX_SESSION_MS,
  MSC_DIAL_MS,
  peerOf,
  recordSession,
  sessions,
  takeTicket,
  viewerOf,
  type ViewAttachment,
} from "./desktop-relay";
import type { CallResult, ConnectorFrame, FinishedJob, HostInfo, MachineMethod, MachineSettings } from "./protocol";
import { DEFAULT_MACHINE_SETTINGS } from "./protocol";
import { machineSettingsSchema, mergeSettings } from "./settings";
import { machineText } from "./text";

/** How often the DO checks that the connector is still there while it is connected. */
const ALARM_MS = 2 * 60_000;
/** How often last_seen_at is written while connected. Pages ask the DO; this is for when it can no longer tell. */
const TOUCH_MS = 60 * 60_000;
/** No heartbeat for this long and the socket is considered dead (a sleeping laptop leaves a half-open TCP connection). */
const STALE_MS = 3 * 60_000;

type Pending = { resolve: (value: CallResult) => void; timer: ReturnType<typeof setTimeout> };

/**
 * One per machine (named by the machine id). Holds the connector's WebSocket
 * with the Hibernation API, so an idle machine costs nothing, and turns tool
 * calls into request/response frames on it. It trusts its caller: the Worker
 * authenticates connectors and checks roles before calling in.
 */
export class MachineDO extends DurableObject<Env> {
  private pending = new Map<string, Pending>();
  /** Messages received per remote desktop session (machine_do_messages), recorded when it ends. */
  private deskMessages = new Map<string, number>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /**
   * WebSocket upgrades, forwarded by the Worker: the connector's control socket (after it checked the machine
   * secret), and for the remote desktop a viewer (x-desk: view, with its ticket) or msc's stream (x-desk: msc).
   */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket upgrade", { status: 426 });
    const desk = request.headers.get("x-desk");
    if (desk === "view") return this.acceptViewer(request.headers.get("x-desk-token") ?? "");
    if (desk === "msc") return this.acceptDeskStream(request.headers.get("x-desk-sid") ?? "");
    const machineId = request.headers.get("x-machine-id");
    const spaceId = request.headers.get("x-space-id");
    if (!machineId || !spaceId) return new Response("Missing machine", { status: 400 });

    // One connector per machine: a new connection replaces the old one (viewers stay).
    for (const old of this.controlSockets()) old.close(4000, "Replaced by a newer connection");

    const pair = new WebSocketPair();
    const server = pair[1];
    this.ctx.acceptWebSocket(server, ["control"]);
    server.serializeAttachment({ kind: "control", machineId, spaceId, connectedAt: Date.now() } satisfies ControlAttachment);
    const settings = JSON.parse(request.headers.get("x-machine-settings") ?? "{}") as MachineSettings;
    server.send(JSON.stringify({ type: "config", settings }));
    await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private socket(): WebSocket | null {
    return this.controlSockets()[0] ?? null;
  }

  /**
   * The connector's socket. Connections accepted before the remote desktop (v0.26) have no tags and are the
   * connector too: a deploy keeps them open, and without this the machine showed offline until it reconnected.
   */
  private controlSockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => {
      const tags = this.ctx.getTags(ws);
      return tags.length === 0 || tags.includes("control");
    });
  }

  // -- Remote desktop (see desktop-relay.ts) -------------------------------------------------------

  /** A single-use ticket for one viewer; the Worker checked the role and that the desktop is on. */
  async desktopTicket(ticket: { userId: string; displayName: string; via: string; mode: DesktopMode; spaceId: string; machineId: string }) {
    if (!this.socket()) return { ok: false as const, error: { code: "machine_offline", message: "The machine is offline: its connector is not connected." } };
    return { ok: true as const, ...(await issueTicket(this.ctx.storage, ticket)) };
  }

  /** The viewing sessions and who has taken over the mouse and keyboard. */
  async desktopState(): Promise<{ sessions: ReturnType<typeof sessions>; control: DesktopControl | null }> {
    const control = (await this.ctx.storage.get<DesktopControl>(CONTROL_KEY)) ?? null;
    const open = sessions(this.ctx);
    // A takeover ends with its session.
    if (control && !open.some((s) => s.sid === control.sid)) {
      await this.ctx.storage.delete(CONTROL_KEY);
      return { sessions: open, control: null };
    }
    return { sessions: open, control };
  }

  /** Take over (on) or hand back (off) the desktop's mouse and keyboard, for a session that may control it. */
  async desktopControl(sid: string, userId: string, on: boolean): Promise<{ ok: true; changed: boolean } | { ok: false; message: string }> {
    const viewer = viewerOf(this.ctx, sid);
    const attachment = viewer?.deserializeAttachment() as ViewAttachment | undefined;
    if (!attachment || attachment.userId !== userId) return { ok: false, message: "This remote desktop session is not open." };
    if (attachment.mode !== "control") return { ok: false, message: "Only the space owner or an admin can take over the desktop." };
    const current = await this.ctx.storage.get<DesktopControl>(CONTROL_KEY);
    if (on) {
      if (current?.sid === sid) return { ok: true, changed: false };
      await this.ctx.storage.put(CONTROL_KEY, { sid, userId, displayName: attachment.displayName, since: Date.now() } satisfies DesktopControl);
      return { ok: true, changed: true };
    }
    if (current?.sid !== sid) return { ok: true, changed: false };
    await this.ctx.storage.delete(CONTROL_KEY);
    return { ok: true, changed: true };
  }

  private async acceptViewer(token: string): Promise<Response> {
    const ticket = token ? await takeTicket(this.ctx.storage, token) : null;
    if (!ticket) return new Response("This remote desktop link expired. Open it again.", { status: 403 });
    const pair = new WebSocketPair();
    const server = pair[1];
    this.ctx.acceptWebSocket(server, [deskTag(ticket.sid), "view"]);
    const { sid, mode } = ticket;
    server.serializeAttachment({
      kind: "view", machineId: ticket.machineId, spaceId: ticket.spaceId, sid, userId: ticket.userId, displayName: ticket.displayName, via: ticket.via, mode, connectedAt: Date.now(),
    } satisfies ViewAttachment);
    this.deskMessages.set(sid, 0);
    await this.ensureAlarm();
    // The connector dials in for the session; the viewer waits for VNC's first bytes.
    void this.call("desktop_open", { sid, mode }, 20_000).then((result) => {
      if (!result.ok) closeQuietly(viewerOf(this.ctx, sid), 4004, result.error.message);
    });
    return new Response(null, { status: 101, webSocket: pair[0], headers: { "sec-websocket-protocol": "binary" } });
  }

  private acceptDeskStream(sid: string): Response {
    const viewer = sid ? viewerOf(this.ctx, sid) : null;
    if (!viewer || peerOf(this.ctx, viewer, sid)) return new Response("No such remote desktop session", { status: 404 });
    const pair = new WebSocketPair();
    const server = pair[1];
    this.ctx.acceptWebSocket(server, [deskTag(sid), "msc"]);
    server.serializeAttachment({ kind: "msc", sid, connectedAt: Date.now() } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  /** Relays one frame of a session; any failure ends that session only. */
  private relay(ws: WebSocket, sid: string, message: string | ArrayBuffer) {
    this.deskMessages.set(sid, (this.deskMessages.get(sid) ?? 0) + 1);
    try {
      const peer = peerOf(this.ctx, ws, sid);
      if (peer) peer.send(message);
    } catch (error) {
      console.error("desktop relay failed", error);
      this.endSession(sid, 1011, "Relay error");
    }
  }

  private endSession(sid: string, code: number, reason: string) {
    for (const ws of this.ctx.getWebSockets(deskTag(sid))) closeQuietly(ws, code, reason);
  }

  /** Sessions already recorded (close and error can both arrive for one socket). */
  private recorded = new Set<string>();

  /** A session's viewer left: record its length and close the stream from msc. */
  private async deskClosed(attachment: ViewAttachment) {
    this.endSession(attachment.sid, 1000, "The viewer left");
    if (this.recorded.has(attachment.sid)) return;
    this.recorded.add(attachment.sid);
    const ms = Date.now() - attachment.connectedAt;
    const messages = this.deskMessages.get(attachment.sid) ?? 0;
    this.deskMessages.delete(attachment.sid);
    const control = await this.ctx.storage.get<DesktopControl>(CONTROL_KEY);
    if (control?.sid === attachment.sid) await this.ctx.storage.delete(CONTROL_KEY);
    await recordSession(this.env, attachment.spaceId, ms, messages);
    await this.recordDesktopClosed(attachment, ms);
  }

  private async ensureAlarm() {
    const at = await this.ctx.storage.getAlarm();
    if (at === null || at > Date.now() + ALARM_MS) await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
  }

  /** Sessions over the time limit end; so do those whose connector never dialed in. */
  private checkSessions() {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets("view")) {
      const a = ws.deserializeAttachment() as ViewAttachment;
      if (now - a.connectedAt > MAX_SESSION_MS) this.endSession(a.sid, 4005, "The remote desktop session reached its 1 hour limit. Open it again to go on.");
      else if (now - a.connectedAt > MSC_DIAL_MS && !peerOf(this.ctx, ws, a.sid)) this.endSession(a.sid, 4004, "The computer didn't connect the desktop.");
    }
  }

  /** Sends one request to the connector and waits for its answer. */
  async call(method: MachineMethod, params: Record<string, unknown>, timeoutMs: number): Promise<CallResult> {
    const ws = this.socket();
    if (!ws) return { ok: false, error: { code: "machine_offline", message: "The machine is offline: its connector is not connected." } };
    const id = crypto.randomUUID();
    return new Promise<CallResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, error: { code: "timeout", message: `The machine did not answer within ${Math.round(timeoutMs / 1000)} s.` } });
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      try {
        ws.send(JSON.stringify({ type: "request", id, method, params }));
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({ ok: false, error: { code: "machine_offline", message: "The machine's connection just dropped." } });
      }
    });
  }

  /** Connection facts the DO knows without asking the connector. */
  async status(): Promise<{ online: boolean; connectedAt: number | null; lastHeartbeatAt: number | null }> {
    const ws = this.socket();
    if (!ws) return { online: false, connectedAt: null, lastHeartbeatAt: null };
    const attachment = ws.deserializeAttachment() as Attachment;
    return {
      online: true,
      connectedAt: attachment.connectedAt,
      lastHeartbeatAt: this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? null,
    };
  }

  /** Drops the connection, e.g. when the machine is removed. */
  async disconnect(reason: string): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) ws.close(4003, reason.slice(0, 120));
    await this.ctx.storage.deleteAlarm();
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = ws.deserializeAttachment() as Attachment;
    if (attachment.kind === "view" || attachment.kind === "msc") return this.relay(ws, attachment.sid, message);
    this.controlMessages++;
    if (typeof message !== "string") return;
    let frame: ConnectorFrame;
    try {
      frame = JSON.parse(message) as ConnectorFrame;
    } catch {
      return;
    }
    const { machineId, spaceId } = attachment;
    if (frame.type === "response") {
      const waiting = this.pending.get(frame.id);
      if (!waiting) return;
      clearTimeout(waiting.timer);
      this.pending.delete(frame.id);
      waiting.resolve(frame.error ? { ok: false, error: frame.error } : { ok: true, result: frame.result ?? null });
    } else if (frame.type === "hello") {
      await this.recordHello(machineId, frame.info, spaceId);
    } else if (frame.type === "job_finished") {
      await this.recordFinishedJob(machineId, spaceId, frame.job);
    }
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const attachment = ws.deserializeAttachment() as Attachment;
    closeQuietly(ws, code === 1005 || code === 1006 ? 1000 : code, reason);
    if (attachment.kind === "view") return this.deskClosed(attachment);
    if (attachment.kind === "msc") return this.endSession(attachment.sid, 4004, "The computer closed the desktop.");
    await this.touch(attachment.machineId);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    const attachment = ws.deserializeAttachment() as Attachment;
    if (attachment.kind === "view") return this.deskClosed(attachment);
    if (attachment.kind === "msc") return this.endSession(attachment.sid, 4004, "The computer closed the desktop.");
    await this.touch(attachment.machineId);
  }

  /** Control-socket messages since the last alarm (hello, responses, job_finished), recorded as machine_do_messages. */
  private controlMessages = 0;

  override async alarm(): Promise<void> {
    this.checkSessions();
    const desks = this.ctx.getWebSockets("view").length > 0;
    const ws = this.socket();
    if (ws && this.controlMessages) {
      const { spaceId } = ws.deserializeAttachment() as ControlAttachment;
      await recordMeters(this.env, spaceId, { add: { machine_do_messages: this.controlMessages } });
      this.controlMessages = 0;
    }
    if (!ws) {
      if (desks) await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
      return;
    }
    const { machineId, connectedAt } = ws.deserializeAttachment() as ControlAttachment;
    if (this.ctx.getTags(ws).length === 0) {
      // Accepted before v0.26: its hello went to the old code, which kept only the fields it knew, so the
      // machine has no desktop, computer or browser here. Have it reconnect (msc retries at once) to say hello again.
      ws.close(4006, "The server was updated; reconnect");
      return;
    }
    const last = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? connectedAt;
    if (Date.now() - last > STALE_MS) {
      ws.close(4001, "No heartbeat");
      await this.touch(machineId);
      return;
    }
    if ((Date.now() - connectedAt) % TOUCH_MS < ALARM_MS) await this.touch(machineId, last);
    await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
  }

  private async touch(machineId: string, at = Date.now()) {
    await this.env.DB.prepare("UPDATE machine SET last_seen_at = ? WHERE id = ?").bind(at, machineId).run();
  }

  private async recordHello(machineId: string, info: HostInfo, spaceId: string) {
    const clean: HostInfo = {};
    // The computer's key, hashed with the space: machines on one computer match in their space, never across spaces.
    if (typeof info?.computerKey === "string" && /^[0-9a-f]{16,64}$/.test(info.computerKey)) {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${spaceId}:${info.computerKey}`));
      clean.computerKey = [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
    }
    for (const key of ["hostname", "os", "arch", "connectorVersion", "workspace"] as const) {
      if (typeof info?.[key] === "string") clean[key] = info[key]!.slice(0, 120);
    }
    if (typeof info?.protocol === "number") clean.protocol = info.protocol;
    if (Array.isArray(info?.shares)) {
      clean.shares = info.shares
        .filter((s) => typeof s?.name === "string" && /^[a-z0-9._-]{1,40}$/.test(s.name))
        .slice(0, 20)
        .map((s) => ({ name: s.name, write: s.write === true }));
    }
    // Computer and browser use, while the person at the computer has them on (msc sends hello again on each change).
    if (info?.computer === "host" || info?.computer === "vm" || info?.computer === "container") clean.computer = info.computer;
    if (info?.browser === "host" || info?.browser === "vm" || info?.browser === "container") clean.browser = info.browser;
    // The remote desktop: the desktop in the work container (container mode).
    if (info?.desktop === "container") clean.desktop = "container";
    // What the agent can use and the disk the machine takes (msc 0.25+), by mode.
    const count = (n: unknown, max: number) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n), max) : undefined);
    const limits = info?.limits;
    if (limits && (limits.scope === "container" || limits.scope === "host")) {
      const memoryMb = count(limits.memoryMb, 1 << 24), cpus = count(limits.cpus, 4096);
      if (memoryMb !== undefined && cpus !== undefined) clean.limits = { scope: limits.scope, memoryMb, cpus, ...(limits.gpu === true ? { gpu: true } : {}) };
    }
    if (info?.disk && typeof info.disk === "object") {
      const disk: NonNullable<HostInfo["disk"]> = {};
      for (const key of ["imageMb", "homeMb", "folderMb", "freeMb"] as const) {
        const value = count(info.disk[key], 1 << 30);
        if (value !== undefined) disk[key] = value;
      }
      if (Object.keys(disk).length) clean.disk = disk;
    }
    if (Array.isArray(info?.backends)) {
      clean.backends = info.backends.filter((b) => typeof b === "string" && /^[a-z0-9-]{1,20}$/.test(b)).slice(0, 10);
    }
    // msc 0.13+ reports the settings chosen at the computer (msc set); the space only shows them.
    const reported = machineSettingsSchema.safeParse(info?.settings);
    if (reported.success && Object.keys(reported.data).length) {
      const settings = mergeSettings(DEFAULT_MACHINE_SETTINGS, reported.data);
      clean.settings = settings;
      await this.env.DB.prepare("UPDATE machine SET host_info = ?, settings = ?, last_seen_at = ? WHERE id = ?")
        .bind(JSON.stringify(clean), JSON.stringify(settings), Date.now(), machineId).run();
      return;
    }
    await this.env.DB.prepare("UPDATE machine SET host_info = ?, last_seen_at = ? WHERE id = ?").bind(JSON.stringify(clean), Date.now(), machineId).run();
  }

  /** A viewer closed the remote desktop: one activity line with how long it was open. */
  private async recordDesktopClosed(viewer: ViewAttachment, ms: number) {
    const row = await this.env.DB.prepare("SELECT m.name AS name, s.locale AS locale FROM machine m JOIN space s ON s.id = m.space_id WHERE m.id = ? AND m.space_id = ?")
      .bind(viewer.machineId, viewer.spaceId)
      .first<{ name: string; locale: string }>();
    if (!row) return;
    const text = machineText[isLocale(row.locale) ? row.locale : "en"];
    try {
      await commitActivity(
        this.env,
        { id: viewer.spaceId },
        { userId: viewer.userId, connectionId: null, via: viewer.via },
        "desktop",
        {
          entityType: "machine",
          entityId: viewer.machineId,
          action: "desktop_closed",
          summary: text.desktopClosed(viewer.displayName, row.name, ms),
          data: { after: { machineId: viewer.machineId, sid: viewer.sid, mode: viewer.mode, durationMs: ms } },
        },
        new Date(),
      );
    } catch (error) {
      console.error("desktop activity failed", error);
    }
  }

  /** A background job ended: record it, attributed to whoever started it, and notify the others. */
  private async recordFinishedJob(machineId: string, spaceId: string, job: FinishedJob) {
    const row = await this.env.DB.prepare(
      "SELECT m.name AS name, s.locale AS locale FROM machine m JOIN space s ON s.id = m.space_id WHERE m.id = ? AND m.space_id = ?",
    )
      .bind(machineId, spaceId)
      .first<{ name: string; locale: string }>();
    if (!row || !job?.actor?.userId || typeof job.command !== "string") return;
    const text = machineText[isLocale(row.locale) ? row.locale : "en"];
    const summary =
      job.status === "killed"
        ? text.killed(row.name, job.command)
        : job.status === "lost"
          ? text.lost(row.name, job.command)
          : text.finished(row.name, job.command, job.exitCode, job.durationMs);
    try {
      await commitActivity(
        this.env,
        { id: spaceId },
        { userId: job.actor.userId, connectionId: job.actor.connectionId ?? null, via: job.actor.via ?? "Connector" },
        "exec",
        {
          entityType: "job",
          entityId: `${machineId}/${job.id}`,
          action: job.status === "exited" ? "finished" : job.status,
          summary,
          data: { after: { machineId, jobId: job.id, status: job.status, exitCode: job.exitCode, durationMs: job.durationMs } },
          notify: true,
        },
        new Date(),
      );
    } catch (error) {
      // The user may have been deleted since; the job itself is not affected.
      console.error("job_finished activity failed", error);
    }
  }
}
