import fs from "node:fs";

import { LOG_DIR, LOG_FILE } from "./config.js";

let toFile = false;

/** From `run` on, lines also go to ~/.agent-space/logs/connector.log (kept under ~5 MB). */
export function logToFile() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  try {
    if (fs.statSync(LOG_FILE).size > 5 * 1024 * 1024) fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
  } catch {
    // No log yet.
  }
  toFile = true;
}

export function log(...parts) {
  const line = `${new Date().toISOString()} ${parts.map((p) => (p instanceof Error ? p.message : typeof p === "string" ? p : JSON.stringify(p))).join(" ")}`;
  console.log(line);
  if (toFile) fs.appendFile(LOG_FILE, `${line}\n`, () => {});
}
