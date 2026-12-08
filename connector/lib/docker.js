// The work container: built from ./image, started hardened, recreated when its settings change.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { JOBS_DIR, workspaceDir } from "./config.js";
import { log } from "./log.js";
import { shareMounts } from "./shares.js";

const IMAGE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "image");

/** Runs docker with arguments (never through a shell); resolves with the exit code and output. */
export function docker(args, { timeoutMs = 120_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

export async function dockerAvailable() {
  const result = await docker(["version", "--format", "{{.Server.Version}}"], { timeoutMs: 15_000 });
  return result.code === 0 ? result.stdout : null;
}

/** Two images: the default one, and the CUDA one (with PyTorch) for machines with the GPU setting on. */
const IMAGES = {
  default: { dockerfile: "Dockerfile", repo: "agentspace-work" },
  cuda: { dockerfile: "Dockerfile.cuda", repo: "agentspace-work-cuda" },
};
export const imageVariant = (settings) => (settings?.gpu ? "cuda" : "default");

/** The tag changes whenever the image's Dockerfile, the setup script or the job runner changes. */
export function imageTag(variant = "default") {
  const { dockerfile, repo } = IMAGES[variant];
  const hash = crypto.createHash("sha256");
  for (const file of [dockerfile, "setup.sh", "jobrun.py"]) hash.update(fs.readFileSync(path.join(IMAGE_DIR, file)));
  return `${repo}:${hash.digest("hex").slice(0, 12)}`;
}

export async function ensureImage(variant = "default") {
  const tag = imageTag(variant);
  if ((await docker(["image", "inspect", tag], { timeoutMs: 15_000 })).code === 0) return tag;
  log(`building ${tag} (${variant === "cuda" ? "includes PyTorch, can take 10+ minutes" : "first run takes a few minutes"})`);
  const built = await docker(["build", "-t", tag, "-f", path.join(IMAGE_DIR, IMAGES[variant].dockerfile), IMAGE_DIR], { timeoutMs: 60 * 60_000 });
  if (built.code !== 0) throw new Error(`docker build failed: ${built.stderr.slice(-2000)}`);
  return tag;
}

export const containerName = (machineId) => `agentspace-${machineId.slice(0, 8)}`;

function runArgs(config, settings, tag) {
  const name = containerName(config.machineId);
  // Linux bind mounts keep host uids: run as the host user so files in the shared folder stay theirs.
  // Docker Desktop (macOS, Windows) maps ownership itself.
  const user = process.platform === "linux" && process.getuid ? `${process.getuid()}:${process.getgid()}` : "1000:1000";
  const memoryMb = Math.max(1024, Math.floor((os.totalmem() / 1024 / 1024) * 0.75));
  const cpus = Math.max(1, os.cpus().length - 1);
  return [
    "run", "-d", "--name", name, "--init", "--restart", "unless-stopped",
    "--user", user,
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only",
    "--tmpfs", "/tmp:rw,exec,size=2g",
    "-v", `${workspaceDir(config.name)}:/workspace`,
    "-v", `${JOBS_DIR}:/jobs`,
    "-v", `${name}-home:/home/agent`,
    ...shareMounts(config.shares),
    "--pids-limit", "1024", "--memory", `${memoryMb}m`, "--cpus", String(cpus),
    ...(settings.network ? [] : ["--network", "none"]),
    ...(settings.gpu ? ["--gpus", "all", "--shm-size", "8g"] : []),
    "--label", `agentspace.machine=${config.machineId}`,
    "--label", `agentspace.config=${configHash(config, settings, tag)}`,
    tag,
  ];
}

const configHash = (config, settings, tag) =>
  crypto.createHash("sha256").update(JSON.stringify([tag, workspaceDir(config.name), settings.network, settings.gpu, config.shares ?? []])).digest("hex").slice(0, 12);

export async function inspectContainer(machineId) {
  const result = await docker(["inspect", containerName(machineId)], { timeoutMs: 15_000 });
  if (result.code !== 0) return null;
  const [info] = JSON.parse(result.stdout);
  return {
    running: info.State.Running,
    status: info.State.Status,
    startedAt: Date.parse(info.State.StartedAt),
    image: info.Config.Image,
    configHash: info.Config.Labels?.["agentspace.config"] ?? null,
  };
}

/**
 * Makes sure the container runs with these settings. Returns whether it was
 * (re)started, which ends any job that was running in it.
 */
export async function ensureContainer(config, settings) {
  if (!(await dockerAvailable())) throw new Error("Docker is not running on this computer");
  const tag = await ensureImage(imageVariant(settings));
  const wanted = configHash(config, settings, tag);
  const current = await inspectContainer(config.machineId);
  if (current && current.configHash === wanted) {
    if (current.running) return { restarted: false };
    const started = await docker(["start", containerName(config.machineId)]);
    if (started.code !== 0) throw new Error(`docker start failed: ${started.stderr}`);
    return { restarted: true };
  }
  if (current) await docker(["rm", "-f", containerName(config.machineId)]);
  log(`starting container ${containerName(config.machineId)} (network ${settings.network ? "on" : "off"}, gpu ${settings.gpu ? "on" : "off"})`);
  const created = await docker(runArgs(config, settings, tag));
  if (created.code !== 0) throw new Error(`docker run failed: ${created.stderr}`);
  return { restarted: true };
}

export async function removeContainer(machineId) {
  await docker(["rm", "-f", containerName(machineId)]);
}
