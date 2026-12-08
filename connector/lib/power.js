// The fixed host actions. Nothing else from the space ever runs on the host.
import { spawn } from "node:child_process";

import { log } from "./log.js";

const COMMANDS = {
  darwin: {
    reboot: ["osascript", ["-e", 'tell application "System Events" to restart']],
    shutdown: ["osascript", ["-e", 'tell application "System Events" to shut down']],
    sleep: ["pmset", ["sleepnow"]],
    lock: ["pmset", ["displaysleepnow"]],
  },
  linux: {
    reboot: ["systemctl", ["reboot"]],
    shutdown: ["systemctl", ["poweroff"]],
    sleep: ["systemctl", ["suspend"]],
    lock: ["loginctl", ["lock-sessions"]],
  },
  win32: {
    reboot: ["shutdown", ["/r", "/t", "0"]],
    shutdown: ["shutdown", ["/s", "/t", "0"]],
    sleep: ["rundll32.exe", ["powrprof.dll,SetSuspendState", "0,1,0"]],
    lock: ["rundll32.exe", ["user32.dll,LockWorkStation"]],
  },
};

export const POWER_DELAY_MS = 3000;

/** Answers first, acts a few seconds later: a reboot would otherwise cut the answer off. */
export function schedulePower(action) {
  const command = COMMANDS[process.platform]?.[action];
  if (!command) {
    const error = new Error(`${action} is not supported on ${process.platform}.`);
    error.code = "unsupported";
    throw error;
  }
  setTimeout(() => {
    log(`power: ${action}`);
    const child = spawn(command[0], command[1], { stdio: "ignore", detached: true });
    child.on("error", (error) => log(`power ${action} failed:`, error));
    child.on("close", (code) => code && log(`power ${action} exited with ${code}`));
    child.unref();
  }, POWER_DELAY_MS);
  return { accepted: true, action, inSeconds: POWER_DELAY_MS / 1000 };
}
