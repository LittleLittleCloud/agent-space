/**
 * Messages between a machine's Durable Object and the connector on that
 * machine, as JSON text frames over one WebSocket. The connector also sends the
 * bare text "ping" every 30 s; the DO answers "pong" without waking up.
 *
 * DO → connector
 *   { type: "request", id, method, params }       a tool call, answered by one response
 *   { type: "config", settings }                  stored settings, on connect (only connectors before msc 0.13 use it)
 * connector → DO
 *   { type: "response", id, result }              or { type: "response", id, error: { code, message } }
 *   { type: "hello", info }                       once after connecting: host and connector facts
 *   { type: "job_finished", job }                 a job that went to the background has ended
 *
 * Remote desktop (see desktop-relay.ts): for each viewing session the DO asks the connector for
 * desktop_open { sid, mode }, and the connector dials a second WebSocket for that session
 * (/machines/:id/desktop/:sid/connect) whose binary frames are the VNC byte stream, both ways.
 *
 * The connector msc (msc/ in this repo, C#) mirrors these shapes. Methods an older connector doesn't
 * know come back as { code: "unsupported" }.
 */

export const PROTOCOL_VERSION = 1;

export type MachineMethod = "status" | "exec" | "exec_output" | "exec_kill" | "power" | "diagnose" | "computer" | "browser" | "desktop_open";

/**
 * Where a machine's commands run: "docker" (a sandboxed container, the default) or "host" (directly on the
 * computer, for a VM or a dedicated computer; works only while the person at the computer allows it with
 * msc set mode host). "host-sandbox" is planned (issue #78). The connector reports the backends it supports
 * in hello (HostInfo.backends).
 */
export const MACHINE_BACKENDS = ["docker", "host"] as const;
export type MachineBackend = (typeof MACHINE_BACKENDS)[number];

/**
 * desktop: a desktop in the work container, for computer use and the remote desktop; container mode (always, msc 0.24+).
 * browser: Chrome on that desktop for the browser tool (msc set browser on; reported only while the desktop is on too).
 */
/**
 * backend: docker (container mode) or host (host mode). desktop/browser: the container has them (always in container
 * mode since msc 0.24). shell: whether host mode runs commands (msc 0.24+; absent before, when host meant it did).
 */
export type MachineSettings = { network: boolean; gpu: boolean; backend: MachineBackend; desktop: boolean; browser: boolean; shell?: boolean };
export const DEFAULT_MACHINE_SETTINGS: MachineSettings = { network: true, gpu: false, backend: "docker", desktop: false, browser: false };

/** Who asked for a job; the connector keeps it with the job and echoes it in job_finished. */
export type JobActor = { userId: string; displayName: string; via: string; connectionId: string | null };

export type HostInfo = {
  hostname?: string;
  os?: string;
  arch?: string;
  connectorVersion?: string;
  /** The shared folder on the host, mounted at /workspace. */
  workspace?: string;
  /** Folders the owner shared on the computer (msc share), at /shares/<name>. */
  shares?: { name: string; write: boolean }[];
  protocol?: number;
  /** Execution backends this connector can run (connectors before the C# one don't say: docker only). */
  backends?: string[];
  /**
   * Set only while computer / browser use is available: "host" when it acts on the computer itself
   * (host mode: the person there turned it on with msc set computer|browser on), "vm" when it acts inside the machine's VM,
   * "container" for the desktop and Chrome in the work container (container mode).
   */
  computer?: "host" | "vm" | "container";
  browser?: "host" | "vm" | "container";
  /** Set while a remote desktop can be opened: "container" = the desktop in the work container (msc 0.22+). */
  desktop?: "container";
  /** The settings chosen at the computer (msc 0.13+); also stored as the machine's settings, which the space only shows. */
  settings?: MachineSettings;
  /**
   * What the space's agents can use (msc 0.25+): the work container's limits in container mode (scope "container"),
   * the whole computer in host mode (scope "host").
   */
  limits?: { scope: "container" | "host"; memoryMb: number; cpus: number; gpu?: boolean };
  /**
   * The disk the machine takes (msc 0.25+, measured every ten minutes): in container mode its image, home volume and
   * shared folder; freeMb is the computer's free space.
   */
  disk?: { imageMb?: number; homeMb?: number; folderMb?: number; freeMb?: number };
  /**
   * Machines on the same computer (msc 0.27+, one computer can hold several instances). msc sends a hash of the
   * computer's id; the server stores that hashed again with the space, so it matches only within one space.
   */
  computerKey?: string;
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
