// Installs the connector as a per-user service that starts at login and restarts on failure.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { HOME_DIR, INSTALL_DIR, LOG_FILE } from "./config.js";

const SOURCE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const LABEL = "com.agentspace.connector";
const UNIT = "agent-space-connector.service";
const TASK = "AgentSpaceConnector";
/** Windows: a script in the user's Startup folder (no admin rights needed, unlike an ONLOGON task). */
const startupScript = () =>
  path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "AgentSpaceConnector.vbs");
export const PID_FILE = path.join(HOME_DIR, "connector.pid");

/** Copies the connector out of the npx cache to ~/.agent-space/connector, which the service runs. */
export function installFiles() {
  if (path.resolve(SOURCE_DIR) === path.resolve(INSTALL_DIR)) return;
  fs.rmSync(INSTALL_DIR, { recursive: true, force: true });
  // Filter on the path inside the connector folder: npx itself runs it from a node_modules directory.
  fs.cpSync(SOURCE_DIR, INSTALL_DIR, { recursive: true, filter: (src) => !path.relative(SOURCE_DIR, src).split(path.sep).includes("node_modules") });
  if (!fs.existsSync(cli())) throw new Error(`Copying the connector to ${INSTALL_DIR} failed.`);
}

const run = (file, args) => execFileSync(file, args, { stdio: "pipe" }).toString();
const tryRun = (file, args) => {
  try {
    return run(file, args);
  } catch {
    return null;
  }
};
const cli = () => path.join(INSTALL_DIR, "cli.js");
const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function installService() {
  installFiles();
  if (process.platform === "darwin") {
    const plist = path.join(os.homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    fs.writeFileSync(
      plist,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(cli())}</string><string>run</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(process.env.PATH ?? "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin")}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>${xml(LOG_FILE)}.stdout</string>
  <key>StandardErrorPath</key><string>${xml(LOG_FILE)}.stdout</string>
</dict></plist>
`,
    );
    const domain = `gui/${process.getuid()}`;
    tryRun("launchctl", ["bootout", `${domain}/${LABEL}`]);
    run("launchctl", ["bootstrap", domain, plist]);
    return `launchd agent ${LABEL}`;
  }
  if (process.platform === "linux") {
    const unit = path.join(os.homedir(), ".config", "systemd", "user", UNIT);
    fs.mkdirSync(path.dirname(unit), { recursive: true });
    fs.writeFileSync(
      unit,
      `[Unit]
Description=Agent Space connector
After=network-online.target

[Service]
ExecStart="${process.execPath}" "${cli()}" run
Environment=PATH=${process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin"}
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
`,
    );
    run("systemctl", ["--user", "daemon-reload"]);
    run("systemctl", ["--user", "enable", "--now", UNIT]);
    return `systemd user unit ${UNIT} (to keep it running while you are logged out: loginctl enable-linger ${os.userInfo().username})`;
  }
  if (process.platform === "win32") {
    // Runs `supervise` hidden at every login; supervise restarts `run` when it fails.
    const vbs = (value) => value.replace(/"/g, '""');
    fs.writeFileSync(
      startupScript(),
      `Set shell = CreateObject("WScript.Shell")\r\nshell.Run """${vbs(process.execPath)}"" ""${vbs(cli())}"" supervise", 0, False\r\n`,
    );
    stopWindows();
    spawn("wscript.exe", [startupScript()], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    return "a login item in your Startup folder (runs hidden, restarts on failure)";
  }
  throw new Error(`No service support for ${process.platform}; run "agent-space-connector run" yourself.`);
}

export function uninstallService() {
  if (process.platform === "darwin") {
    tryRun("launchctl", ["bootout", `gui/${process.getuid()}/${LABEL}`]);
    fs.rmSync(path.join(os.homedir(), "Library", "LaunchAgents", `${LABEL}.plist`), { force: true });
  } else if (process.platform === "linux") {
    tryRun("systemctl", ["--user", "disable", "--now", UNIT]);
    fs.rmSync(path.join(os.homedir(), ".config", "systemd", "user", UNIT), { force: true });
  } else if (process.platform === "win32") {
    stopWindows();
    fs.rmSync(startupScript(), { force: true });
    // Older connectors installed a scheduled task.
    tryRun("schtasks", ["/Delete", "/F", "/TN", TASK]);
  }
}

/** Stops a running supervisor (and its connector) recorded in the pid file. */
function stopWindows() {
  try {
    const pid = Number(fs.readFileSync(PID_FILE, "utf8"));
    if (pid) tryRun("taskkill", ["/PID", String(pid), "/T", "/F"]);
  } catch {
    // Not running.
  }
  fs.rmSync(PID_FILE, { force: true });
}
