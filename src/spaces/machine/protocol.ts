/**
 * Messages between a machine's Durable Object and the connector on that
 * machine, as JSON text frames over one WebSocket. The connector also sends the
 * bare text "ping" every 30 s; the DO answers "pong" without waking up.
 *
 * DO → connector
 *   { type: "request", id, method, params }       a tool call, answered by one response
 *   { type: "config", settings }                  container settings; sent on connect and on change
 * connector → DO
 *   { type: "response", id, result }              or { type: "response", id, error: { code, message } }
 *   { type: "hello", info }                       once after connecting: host and connector facts
 *   { type: "job_finished", job }                 a job that went to the background has ended
 *
 * The connector (connector/ in this repo) is plain JavaScript and mirrors these shapes.
 */

export const PROTOCOL_VERSION = 1;

export type MachineMethod = "status" | "exec" | "exec_output" | "exec_kill" | "power";

export type MachineSettings = { network: boolean; gpu: boolean };
export const DEFAULT_MACHINE_SETTINGS: MachineSettings = { network: true, gpu: false };

/** Who asked for a job; the connector keeps it with the job and echoes it in job_finished. */
export type JobActor = { userId: string; displayName: string; via: string; connectionId: string | null };

export type HostInfo = {
  hostname?: string;
  os?: string;
  arch?: string;
  connectorVersion?: string;
  /** The shared folder on the host, mounted at /workspace. */
  workspace?: string;
  /** Folders the owner shared on the computer (agent-space-connector share), at /shares/<name>. */
  shares?: { name: string; write: boolean }[];
  protocol?: number;
};

export type FinishedJob = {
  id: string;
  command: string;
  status: "exited" | "killed" | "lost";
  exitCode: number | null;
  durationMs: number;
  actor: JobActor;
};

export type RequestFrame = { type: "request"; id: string; method: MachineMethod; params: Record<string, unknown> };
export type ConfigFrame = { type: "config"; settings: MachineSettings };
export type ResponseFrame = { type: "response"; id: string; result?: unknown; error?: { code: string; message: string } };
export type HelloFrame = { type: "hello"; info: HostInfo };
export type JobFinishedFrame = { type: "job_finished"; job: FinishedJob };
export type ConnectorFrame = ResponseFrame | HelloFrame | JobFinishedFrame;

/** What MachineDO.call returns: RPC can't carry SpaceError, so failures come back as data. */
export type CallResult = { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } };
