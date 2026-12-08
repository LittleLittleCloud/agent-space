// Jobs: every exec is a job whose files live in ~/.agent-space/jobs/<id> (mounted at /jobs).
// The container's jobrun.py writes `out` and meta.json; the connector only reads them,
// plus two flag files of its own: `background` (exec returned before the end) and `notified`.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { JOBS_DIR } from "./config.js";
import { containerName, docker } from "./docker.js";

export const MAX_RUNNING = 4;
const RETENTION_MS = 7 * 24 * 3600_000;
const FINAL = new Set(["exited", "killed", "lost"]);

export class JobError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jobDir = (id) => path.join(JOBS_DIR, id);
const newId = () => `j${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;

export function readMeta(id) {
  if (!/^[a-z0-9-]{4,40}$/.test(id)) throw new JobError("not_found", `No job ${id}.`);
  try {
    return JSON.parse(fs.readFileSync(path.join(jobDir(id), "meta.json"), "utf8"));
  } catch {
    throw new JobError("not_found", `No job ${id} on this machine (jobs are kept 7 days).`);
  }
}

function writeMeta(id, meta) {
  const file = path.join(jobDir(id), "meta.json");
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(meta));
  fs.renameSync(`${file}.tmp`, file);
}

const flag = (id, name) => fs.existsSync(path.join(jobDir(id), name));
const setFlag = (id, name) => fs.writeFileSync(path.join(jobDir(id), name), "");

export function listJobs() {
  let ids = [];
  try {
    ids = fs.readdirSync(JOBS_DIR).filter((name) => /^[a-z0-9-]{4,40}$/.test(name));
  } catch {
    return [];
  }
  return ids.flatMap((id) => {
    try {
      return [readMeta(id)];
    } catch {
      return [];
    }
  });
}

export const runningJobs = () => listJobs().filter((job) => !FINAL.has(job.status));

/** Cuts a UTF-8 buffer at the last complete character so a split multibyte sequence isn't garbled. */
function utf8Boundary(buffer) {
  let end = buffer.length;
  for (let i = 1; i <= 3 && i <= end; i++) {
    const byte = buffer[end - i];
    if ((byte & 0xc0) === 0x80) continue; // continuation byte
    const need = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    if (need > i) end -= i;
    break;
  }
  return end;
}

/** Output from absolute byte `offset`, at most maxBytes; `tail` reads the last maxBytes instead. */
export function readOutput(id, { offset = 0, maxBytes = 65_536, tail = false } = {}) {
  const meta = readMeta(id);
  const base = meta.base ?? 0;
  let fd;
  try {
    fd = fs.openSync(path.join(jobDir(id), "out"), "r");
  } catch {
    return { output: "", nextOffset: base, skipped: 0, size: base };
  }
  try {
    const length = fs.fstatSync(fd).size;
    const end = base + length;
    let start = tail ? Math.max(base, end - maxBytes) : Math.max(offset, base);
    if (start > end) start = end;
    const skipped = tail ? start - Math.min(offset, start) : Math.max(0, base - offset);
    const buffer = Buffer.alloc(Math.min(maxBytes, end - start));
    const read = fs.readSync(fd, buffer, 0, buffer.length, start - base);
    const cut = read === buffer.length && start + read < end ? utf8Boundary(buffer.subarray(0, read)) : read;
    return { output: buffer.subarray(0, cut).toString("utf8"), nextOffset: start + cut, skipped, size: end };
  } finally {
    fs.closeSync(fd);
  }
}

function summary(meta, output) {
  const final = FINAL.has(meta.status);
  return {
    jobId: meta.id,
    status: final ? meta.status : "running",
    exitCode: final ? (meta.exitCode ?? null) : null,
    durationMs: (meta.finishedAt ?? Date.now()) - meta.startedAt,
    ...output,
  };
}

/** Starts a command in the container and waits up to `wait` seconds for it to end. */
export async function startJob(config, { command, cwd, wait, actor }) {
  if (runningJobs().length >= MAX_RUNNING) {
    throw new JobError("busy", `${MAX_RUNNING} jobs are already running on this machine; wait for one to finish or stop one with exec_kill.`);
  }
  const id = newId();
  const dir = cwd ? (String(cwd).startsWith("/") ? String(cwd) : `/workspace/${cwd}`) : "/workspace";
  fs.mkdirSync(jobDir(id), { mode: 0o777 });
  fs.chmodSync(jobDir(id), 0o777);
  const meta = { id, command, cwd: dir, actor, startedAt: Date.now(), status: "starting", base: 0 };
  writeMeta(id, meta);
  fs.chmodSync(path.join(jobDir(id), "meta.json"), 0o666);
  const started = await docker(["exec", "-d", containerName(config.machineId), "python3", "/opt/agentspace/jobrun.py", `/jobs/${id}`, dir, command], { timeoutMs: 30_000 });
  if (started.code !== 0) {
    writeMeta(id, { ...meta, status: "lost", finishedAt: Date.now() });
    throw new JobError("container", `Could not start the command in the container: ${started.stderr}`);
  }
  const deadline = Date.now() + wait * 1000;
  let current = readMeta(id);
  while (!FINAL.has(current.status) && Date.now() < deadline) {
    await sleep(200);
    current = readMeta(id);
  }
  if (!FINAL.has(current.status)) setFlag(id, "background");
  return summary(current, readOutput(id, { tail: true }));
}

/** Waits up to `wait` seconds for output past `offset` or for the job to end, then reads from offset. */
export async function jobOutput({ jobId, offset = 0, wait = 20, maxBytes = 65_536 }) {
  const deadline = Date.now() + wait * 1000;
  let meta = readMeta(jobId);
  while (!FINAL.has(meta.status) && Date.now() < deadline && readOutput(jobId, { offset, maxBytes: 1 }).size <= offset) {
    await sleep(300);
    meta = readMeta(jobId);
  }
  return summary(readMeta(jobId), readOutput(jobId, { offset, maxBytes }));
}

/** SIGTERM to the job's process group, SIGKILL after 5 s if it is still there. procps kill needs "--" before a negative pid. */
export async function killJob(config, { jobId }) {
  let meta = readMeta(jobId);
  if (FINAL.has(meta.status)) return summary(meta, {});
  if (!meta.pid) throw new JobError("busy", "The job is still starting; try again in a moment.");
  setFlag(jobId, "kill");
  const ctr = containerName(config.machineId);
  await docker(["exec", ctr, "kill", "-TERM", "--", `-${meta.pid}`], { timeoutMs: 15_000 });
  for (let i = 0; i < 25 && !FINAL.has(meta.status); i++) {
    await sleep(200);
    meta = readMeta(jobId);
  }
  if (!FINAL.has(meta.status)) await docker(["exec", ctr, "kill", "-KILL", "--", `-${meta.pid}`], { timeoutMs: 15_000 });
  for (let i = 0; i < 10 && !FINAL.has(meta.status); i++) {
    await sleep(200);
    meta = readMeta(jobId);
  }
  return summary(meta, {});
}

/** After the container (re)started, whatever was running in it is gone. */
export function markLost(before = Date.now()) {
  for (const job of runningJobs()) {
    if (job.startedAt < before) writeMeta(job.id, { ...job, status: "lost", finishedAt: Date.now() });
  }
}

/** Background jobs that ended and were not reported yet; `report` returns true once it was sent. */
export function reportFinished(report) {
  for (const job of listJobs()) {
    if (!FINAL.has(job.status) || !flag(job.id, "background") || flag(job.id, "notified")) continue;
    const sent = report({
      id: job.id,
      command: job.command,
      status: job.status,
      exitCode: job.exitCode ?? null,
      durationMs: (job.finishedAt ?? Date.now()) - job.startedAt,
      actor: job.actor,
    });
    if (sent) setFlag(job.id, "notified");
  }
}

export function sweepOld() {
  for (const job of listJobs()) {
    if (FINAL.has(job.status) && (job.finishedAt ?? job.startedAt) < Date.now() - RETENTION_MS) {
      fs.rmSync(jobDir(job.id), { recursive: true, force: true });
    }
  }
}
