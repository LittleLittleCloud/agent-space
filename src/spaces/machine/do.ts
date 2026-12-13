import { DurableObject } from "cloudflare:workers";

import type { Env } from "../../env";
import { isLocale } from "../../i18n";
import { commitActivity } from "../../platform/executor";
import type { CallResult, ConnectorFrame, FinishedJob, HostInfo, MachineMethod, MachineSettings } from "./protocol";
import { DEFAULT_MACHINE_SETTINGS } from "./protocol";
import { machineSettingsSchema, mergeSettings } from "./settings";
import { machineText } from "./text";

/** How often the DO checks that the connector is still there while it is connected. */
const ALARM_MS = 2 * 60_000;
/** No heartbeat for this long and the socket is considered dead (a sleeping laptop leaves a half-open TCP connection). */
const STALE_MS = 3 * 60_000;

type Attachment = { machineId: string; spaceId: string; connectedAt: number };
type Pending = { resolve: (value: CallResult) => void; timer: ReturnType<typeof setTimeout> };

/**
 * One per machine (named by the machine id). Holds the connector's WebSocket
 * with the Hibernation API, so an idle machine costs nothing, and turns tool
 * calls into request/response frames on it. It trusts its caller: the Worker
 * authenticates connectors and checks roles before calling in.
 */
export class MachineDO extends DurableObject<Env> {
  private pending = new Map<string, Pending>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /** WebSocket upgrade from the connector, forwarded by the Worker after it checked the machine secret. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket upgrade", { status: 426 });
    const machineId = request.headers.get("x-machine-id");
    const spaceId = request.headers.get("x-space-id");
    if (!machineId || !spaceId) return new Response("Missing machine", { status: 400 });

    // One connector per machine: a new connection replaces the old one.
    for (const old of this.ctx.getWebSockets()) old.close(4000, "Replaced by a newer connection");

    const pair = new WebSocketPair();
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ machineId, spaceId, connectedAt: Date.now() } satisfies Attachment);
    const settings = JSON.parse(request.headers.get("x-machine-settings") ?? "{}") as MachineSettings;
    server.send(JSON.stringify({ type: "config", settings }));
    await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private socket(): WebSocket | null {
    return this.ctx.getWebSockets()[0] ?? null;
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
    if (typeof message !== "string") return;
    let frame: ConnectorFrame;
    try {
      frame = JSON.parse(message) as ConnectorFrame;
    } catch {
      return;
    }
    const { machineId, spaceId } = ws.deserializeAttachment() as Attachment;
    if (frame.type === "response") {
      const waiting = this.pending.get(frame.id);
      if (!waiting) return;
      clearTimeout(waiting.timer);
      this.pending.delete(frame.id);
      waiting.resolve(frame.error ? { ok: false, error: frame.error } : { ok: true, result: frame.result ?? null });
    } else if (frame.type === "hello") {
      await this.recordHello(machineId, frame.info);
    } else if (frame.type === "job_finished") {
      await this.recordFinishedJob(machineId, spaceId, frame.job);
    }
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const { machineId } = ws.deserializeAttachment() as Attachment;
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
    await this.touch(machineId);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    const { machineId } = ws.deserializeAttachment() as Attachment;
    await this.touch(machineId);
  }

  override async alarm(): Promise<void> {
    const ws = this.socket();
    if (!ws) return;
    const { machineId, connectedAt } = ws.deserializeAttachment() as Attachment;
    const last = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? connectedAt;
    if (Date.now() - last > STALE_MS) {
      ws.close(4001, "No heartbeat");
      await this.touch(machineId);
      return;
    }
    await this.touch(machineId, last);
    await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
  }

  private async touch(machineId: string, at = Date.now()) {
    await this.env.DB.prepare("UPDATE machine SET last_seen_at = ? WHERE id = ?").bind(at, machineId).run();
  }

  private async recordHello(machineId: string, info: HostInfo) {
    const clean: HostInfo = {};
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
    for (const key of ["computer", "browser"] as const) {
      if (info?.[key] === "host" || info?.[key] === "vm") clean[key] = info[key];
    }
    if (Array.isArray(info?.backends)) {
      clean.backends = info.backends.filter((b) => typeof b === "string" && /^[a-z0-9-]{1,20}$/.test(b)).slice(0, 10);
    }
    // msc 0.13+ reports the settings chosen at the computer (msc set, msc allow shell); the space only shows them.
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
