// The long-running part: keeps the WebSocket to the machine's Durable Object open and answers it.
import os from "node:os";

import { hostInfo, loadConfig, saveConfig } from "./config.js";
import { ensureContainer, inspectContainer } from "./docker.js";
import { JobError, jobOutput, killJob, markLost, readMeta, reportFinished, runningJobs, startJob, sweepOld } from "./jobs.js";
import { log } from "./log.js";
import { schedulePower } from "./power.js";

const HEARTBEAT_MS = 30_000;
const WATCH_MS = 2_000;
const DEFAULT_SETTINGS = { network: true, gpu: false };
const sameSettings = (a, b) => a.network === b.network && a.gpu === b.gpu;

export async function runConnector(config) {
  let settings = { ...DEFAULT_SETTINGS, ...(config.settings ?? {}) };
  let pending = null;
  /** Last container failure, so a failed GPU switch shows in status instead of going silent. */
  let lastContainerError = null;
  /** Failed settings changes are retried no more than once a minute. */
  let nextRetryAt = 0;
  const RETRY_MS = 60_000;
  let ws = null;
  let containerOk = false;

  /** Starts or adjusts the container; jobs that were running in a restarted one are marked lost. */
  async function applySettings(next) {
    const before = Date.now();
    const { restarted } = await ensureContainer(config, next);
    if (restarted) markLost(before);
    settings = next;
    containerOk = true;
    if (!sameSettings(config.settings ?? {}, next)) {
      config = { ...config, settings: next };
      saveConfig({ ...(loadConfig() ?? config), settings: next });
    }
  }

  /**
   * Applies new container settings. A failure keeps the settings pending so the
   * sweep retries them, instead of leaving the machine silently on the old ones.
   */
  async function applyWithRetry(next) {
    try {
      await applySettings(next);
      lastContainerError = null;
    } catch (error) {
      lastContainerError = { message: error.message, at: Date.now() };
      pending = next;
      nextRetryAt = Date.now() + RETRY_MS;
      log("container:", error);
    }
  }

  async function ready() {
    if (containerOk && (await inspectContainer(config.machineId))?.running) return;
    try {
      await applySettings(settings);
    } catch (error) {
      containerOk = false;
      throw new JobError("container", `The work container on this machine is not available: ${error.message}`);
    }
  }

  const handlers = {
    async status() {
      const container = await inspectContainer(config.machineId);
      return {
        container: container ? { status: container.status, startedAt: container.startedAt, image: container.image } : { status: "missing" },
        settings,
        pendingSettings: pending,
        containerError: lastContainerError,
        shares: (config.shares ?? []).map((share) => ({ name: share.name, path: `/shares/${share.name}`, write: share.write })),
        sharesPending,
        host: { loadavg: os.loadavg().map((n) => Math.round(n * 100) / 100), uptimeS: Math.round(os.uptime()), cpus: os.cpus().length, memTotalMb: Math.round(os.totalmem() / 1048576), memFreeMb: Math.round(os.freemem() / 1048576) },
        jobs: runningJobs().map((j) => ({ jobId: j.id, command: j.command.slice(0, 200), startedAt: j.startedAt, by: j.actor?.displayName ?? null })),
      };
    },
    async exec(params) {
      await ready();
      return startJob(config, { command: String(params.command), cwd: params.cwd ?? null, wait: Number(params.wait ?? 30), actor: params.actor ?? null });
    },
    async exec_output(params) {
      readMeta(String(params.jobId));
      return jobOutput({ jobId: String(params.jobId), offset: Number(params.offset ?? 0), wait: Number(params.wait ?? 20), maxBytes: Number(params.maxBytes ?? 65_536) });
    },
    async exec_kill(params) {
      return killJob(config, { jobId: String(params.jobId) });
    },
    async power(params) {
      return schedulePower(String(params.action));
    },
  };

  const send = (frame) => {
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(frame));
    return true;
  };

  async function onRequest(frame) {
    const handler = handlers[frame.method];
    try {
      if (!handler) throw new JobError("unsupported", `Unknown method ${frame.method}; update the connector.`);
      send({ type: "response", id: frame.id, result: await handler(frame.params ?? {}) });
    } catch (error) {
      if (!(error instanceof JobError) && !error.code) log(`${frame.method} failed:`, error);
      send({ type: "response", id: frame.id, error: { code: error.code ?? "error", message: error.message } });
    }
  }

  async function onConfig(next) {
    next = { ...DEFAULT_SETTINGS, ...next };
    if (containerOk && sameSettings(next, settings)) return;
    if (runningJobs().length) {
      pending = next;
      log("new container settings wait until the running jobs end");
      return;
    }
    pending = null;
    await applyWithRetry(next);
  }

  // `agent-space-connector share` edits config.json; pick changed shares up from there.
  let sharesPending = false;
  function checkShares() {
    const saved = loadConfig()?.shares ?? [];
    if (JSON.stringify(saved) === JSON.stringify(config.shares ?? [])) return;
    config = { ...config, shares: saved };
    sharesPending = true;
    send({ type: "hello", info: hostInfo(config) });
    log(`shared folders changed: ${saved.map((s) => s.name).join(", ") || "none"}`);
  }

  // Background chores: report finished jobs, apply deferred settings and shares, drop old jobs.
  let lastSweep = 0;
  setInterval(() => {
    checkShares();
    if (sharesPending && !pending && !runningJobs().length) {
      sharesPending = false;
      applySettings(settings).catch((error) => log("container:", error));
    }
    reportFinished((job) => send({ type: "job_finished", job }));
    if (pending && !runningJobs().length && Date.now() >= nextRetryAt) {
      const next = pending;
      pending = null;
      applyWithRetry(next);
    }
    if (Date.now() - lastSweep > 3600_000) {
      lastSweep = Date.now();
      sweepOld();
    }
  }, WATCH_MS).unref?.();

  await ready().catch((error) => log(error.message));

  const url = `${config.server.replace(/^http/, "ws")}/machines/${config.machineId}/connect`;
  let backoff = 1000;
  for (;;) {
    const closed = await new Promise((resolve) => {
      log(`connecting to ${config.server}`);
      ws = new WebSocket(url, { headers: { authorization: `Bearer ${config.secret}` } });
      let heartbeat;
      ws.addEventListener("open", () => {
        backoff = 1000;
        log(`connected as "${config.name}"`);
        send({ type: "hello", info: hostInfo(config) });
        heartbeat = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send("ping"), HEARTBEAT_MS);
      });
      ws.addEventListener("message", (event) => {
        if (event.data === "pong" || typeof event.data !== "string") return;
        let frame;
        try {
          frame = JSON.parse(event.data);
        } catch {
          return;
        }
        if (frame.type === "request") onRequest(frame);
        else if (frame.type === "config") onConfig(frame.settings ?? {});
      });
      ws.addEventListener("error", () => {});
      ws.addEventListener("close", (event) => {
        clearInterval(heartbeat);
        resolve({ code: event.code, reason: event.reason });
      });
    });
    ws = null;
    if (closed.code === 4003) {
      log(`stopped: ${closed.reason || "this machine was removed from its space"}`);
      saveConfig({ ...(loadConfig() ?? config), removed: true });
      process.exit(0);
    }
    log(`disconnected (${closed.code}${closed.reason ? ` ${closed.reason}` : ""}); retrying in ${Math.round(backoff / 1000)} s`);
    await new Promise((resolve) => setTimeout(resolve, backoff + Math.random() * 1000));
    backoff = Math.min(backoff * 2, closed.code === 4000 ? 300_000 : 60_000);
  }
}
