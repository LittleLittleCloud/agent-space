#!/usr/bin/env node
// Agent Space connector: shares this computer with a machine space.
//   npx github:LittleLittleCloud/agent-space pair <CODE> --server <url>
// Commands run in a hardened Docker container that sees only ~/AgentSpace/<name>.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

import { CONFIG_FILE, HOME_DIR, VERSION, ensureDirs, hostInfo, loadConfig, saveConfig, workspaceDir } from "./lib/config.js";
import { dockerAvailable, ensureImage, removeContainer } from "./lib/docker.js";
import { log, logToFile } from "./lib/log.js";
import { runConnector } from "./lib/connection.js";
import { PID_FILE, installService, uninstallService } from "./lib/service.js";
import { addShare, removeShare } from "./lib/shares.js";

const HELP = `Agent Space connector ${VERSION}

Usage:
  agent-space-connector pair <CODE> --server <url> [--no-service]
      Pair this computer with the machine created on the space's web page,
      build the work container and install a service that keeps it connected.
  agent-space-connector install      Install (or reinstall) the service for the saved pairing.
  agent-space-connector run          Connect and serve.
  agent-space-connector supervise    Run, restarting it when it fails (what the Windows login item runs).
  agent-space-connector status       Show this computer's pairing.
  agent-space-connector share <folder> [--name <name>] [--write]
      Let the work container see an existing folder at /shares/<name> (read-only unless --write).
      The running connector picks it up within seconds (after running jobs end).
  agent-space-connector unshare <name>   Stop sharing a folder.
  agent-space-connector shares           List the shared folders.
  agent-space-connector uninstall    Stop the service, remove the container and the pairing.
                                     The shared folder ~/AgentSpace/<name> is kept.
`;

function option(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function pair(args) {
  const code = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--server");
  const server = (option(args, "--server") ?? loadConfig()?.server ?? "").replace(/\/+$/, "");
  if (!code || !server) fail("Usage: agent-space-connector pair <CODE> --server <url>");
  const [major] = process.versions.node.split(".").map(Number);
  if (major < 22) fail(`Node ${process.versions.node} is too old: use Node 24 or newer.`);
  const dockerVersion = await dockerAvailable();
  if (!dockerVersion) fail("Docker is not available. Install Docker (Docker Desktop on macOS and Windows), start it and try again.");

  const response = await fetch(`${server}/machines/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, host: hostInfo(null) }),
  }).catch((error) => fail(`Cannot reach ${server}: ${error.message}`));
  const body = await response.json().catch(() => ({}));
  if (!response.ok) fail(body?.error?.message ?? `Pairing failed (HTTP ${response.status}).`);

  const config = { server, machineId: body.machineId, name: body.name, secret: body.secret, pairedAt: new Date().toISOString() };
  const previous = loadConfig();
  if (previous?.machineId && previous.machineId !== config.machineId) await removeContainer(previous.machineId);
  saveConfig(config);
  ensureDirs(config);
  console.log(`Paired as "${config.name}". Shared folder: ${workspaceDir(config.name)}`);
  console.log("Building the work container (a few minutes the first time)…");
  await ensureImage();
  if (args.includes("--no-service")) {
    console.log('Done. Start it with: agent-space-connector run');
    return;
  }
  console.log(`Installed ${installService()}. It connects now and at every login.`);
  console.log(`Log: ${HOME_DIR}/logs/connector.log`);
}

async function run() {
  const config = loadConfig();
  if (!config?.secret) fail(`Not paired: run "agent-space-connector pair <CODE> --server <url>" first (${CONFIG_FILE}).`);
  if (config.removed) {
    console.log("This machine was removed from its space; pair it again to reconnect.");
    process.exit(0);
  }
  logToFile();
  ensureDirs(config);
  log(`connector ${VERSION} starting for "${config.name}"`);
  await runConnector(config);
}

function install() {
  const config = loadConfig();
  if (!config?.secret) fail('Not paired: run "agent-space-connector pair <CODE> --server <url>" first.');
  console.log(`Installed ${installService()}. It connects now and at every login.`);
  console.log(`Log: ${HOME_DIR}/logs/connector.log`);
}

/** Keeps `run` going: restarts it 10 s after a failure; stops when it exits cleanly (machine removed). */
async function supervise() {
  fs.mkdirSync(HOME_DIR, { recursive: true });
  fs.writeFileSync(PID_FILE, String(process.pid));
  const cli = fileURLToPath(import.meta.url);
  for (;;) {
    const code = await new Promise((resolve) => {
      const child = spawn(process.execPath, [cli, "run"], { stdio: "ignore", windowsHide: true });
      child.on("exit", (exitCode) => resolve(exitCode ?? 1));
      child.on("error", () => resolve(1));
    });
    if (code === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
  fs.rmSync(PID_FILE, { force: true });
}

function requirePairing() {
  const config = loadConfig();
  if (!config?.secret) fail('Not paired: run "agent-space-connector pair <CODE> --server <url>" first.');
  return config;
}

function share(args) {
  const folder = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--name");
  if (!folder) fail("Usage: agent-space-connector share <folder> [--name <name>] [--write]");
  const config = requirePairing();
  try {
    const { shares, share: added } = addShare(config.shares ?? [], { folder, name: option(args, "--name"), write: args.includes("--write") });
    saveConfig({ ...config, shares });
    console.log(`Shared ${added.path} as /shares/${added.name} (${added.write ? "read-write" : "read-only"}).`);
    console.log("The container restarts to mount it once no job is running.");
  } catch (error) {
    fail(error.message);
  }
}

function unshare(args) {
  const config = requirePairing();
  if (!args[0]) fail("Usage: agent-space-connector unshare <name>");
  try {
    saveConfig({ ...config, shares: removeShare(config.shares ?? [], args[0]) });
    console.log(`Stopped sharing ${args[0]}. The container restarts once no job is running.`);
  } catch (error) {
    fail(error.message);
  }
}

function listShares() {
  const shares = requirePairing().shares ?? [];
  if (!shares.length) return console.log("No shared folders. Add one with: agent-space-connector share <folder>");
  for (const s of shares) console.log(`/shares/${s.name}  ${s.write ? "read-write" : "read-only "}  ${s.path}`);
}

function status() {
  const config = loadConfig();
  if (!config) return console.log("Not paired.");
  console.log(`Machine: ${config.name} (${config.machineId})${config.removed ? " — removed from its space" : ""}`);
  console.log(`Server:  ${config.server}`);
  console.log(`Folder:  ${workspaceDir(config.name)}`);
  console.log(`Settings: ${JSON.stringify(config.settings ?? { network: true, gpu: false })}`);
  console.log(`Shares:  ${(config.shares ?? []).map((s) => `${s.name}${s.write ? " (rw)" : ""}`).join(", ") || "none"}`);
}

async function uninstall() {
  uninstallService();
  const config = loadConfig();
  if (config?.machineId) await removeContainer(config.machineId);
  fs.rmSync(CONFIG_FILE, { force: true });
  console.log(`Removed the service, the container and the pairing. Your files in ~/AgentSpace are kept.`);
}

const [command, ...rest] = process.argv.slice(2);
const commands = { pair: () => pair(rest), install, run, supervise, status, share: () => share(rest), unshare: () => unshare(rest), shares: listShares, uninstall };
if (!commands[command]) {
  console.log(HELP);
  process.exit(command && command !== "help" && command !== "--help" ? 1 : 0);
}
Promise.resolve(commands[command]()).catch((error) => fail(error.stack ?? String(error)));
