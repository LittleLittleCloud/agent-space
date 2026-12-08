// Where the connector keeps its state on the host, and its saved pairing.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const VERSION = "0.1.0";
export const PROTOCOL_VERSION = 1;

/** ~/.agent-space: config.json (the machine secret, 0600), the installed connector, job files, logs. */
export const HOME_DIR = process.env.AGENT_SPACE_HOME ?? path.join(os.homedir(), ".agent-space");
export const CONFIG_FILE = path.join(HOME_DIR, "config.json");
export const INSTALL_DIR = path.join(HOME_DIR, "connector");
export const JOBS_DIR = path.join(HOME_DIR, "jobs");
export const LOG_DIR = path.join(HOME_DIR, "logs");
export const LOG_FILE = path.join(LOG_DIR, "connector.log");

/** The machine's shared folder, mounted at /workspace in the container. */
export function workspaceDir(name) {
  const safe = String(name).replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").trim() || "machine";
  return path.join(os.homedir(), "AgentSpace", safe);
}

export function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch {
    return null;
  }
}

export function saveConfig(config) {
  fs.mkdirSync(HOME_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${CONFIG_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, CONFIG_FILE);
}

export function ensureDirs(config) {
  for (const dir of [HOME_DIR, JOBS_DIR, LOG_DIR]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // The container writes job files here, possibly as another uid (Docker Desktop maps it).
  fs.chmodSync(JOBS_DIR, 0o777);
  fs.mkdirSync(workspaceDir(config.name), { recursive: true });
}

export function hostInfo(config) {
  return {
    hostname: os.hostname(),
    os: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    connectorVersion: VERSION,
    protocol: PROTOCOL_VERSION,
    ...(config ? { workspace: workspaceDir(config.name), shares: (config.shares ?? []).map((s) => ({ name: s.name, write: s.write })) } : {}),
  };
}
