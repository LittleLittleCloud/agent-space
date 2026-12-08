// Shared folders: existing folders on this computer that the work container also sees, at
// /shares/<name>. Chosen only here, on the computer (agent-space-connector share), never from the
// server: being at the machine is what decides what it exposes. Read-only unless --write.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { HOME_DIR } from "./config.js";

export const MAX_SHARES = 20;

/** A share's name in the container: lowercase letters, digits, dot, dash, underscore. */
export function shareName(value) {
  return String(value)
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 40);
}

const same = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** Real path when it exists (symlinks resolved, like macOS /var → /private/var), else just absolute. */
const realOrResolved = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/** Checks a folder before sharing it; returns its real absolute path or throws with the reason. */
export function checkShareablePath(input, homeDir = os.homedir()) {
  const home = realOrResolved(homeDir);
  const resolved = path.resolve(String(input));
  let real;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    throw new Error(`${resolved} does not exist.`);
  }
  if (!fs.statSync(real).isDirectory()) throw new Error(`${real} is not a folder.`);
  if (same(real, path.parse(real).root)) throw new Error(`Refusing to share a whole drive (${real}). Share a folder inside it.`);
  if (same(real, home)) throw new Error("Refusing to share your whole home folder. Share a folder inside it.");
  if (inside(home, real)) throw new Error(`${real} contains your home folder. Share a folder inside it.`);
  for (const secret of [HOME_DIR, path.join(home, ".ssh"), path.join(home, ".aws"), path.join(home, ".config"), path.join(home, ".docker")].map(realOrResolved)) {
    if (inside(real, secret) || inside(secret, real)) throw new Error(`${real} holds credentials (${secret}); it can't be shared.`);
  }
  return real;
}

/** Returns the new share list with one added (or replaced, when the name exists), and that share. */
export function addShare(shares, { folder, name, write }) {
  const real = checkShareablePath(folder);
  const finalName = shareName(name ?? path.basename(real));
  if (!finalName) throw new Error("Give the share a name with --name (letters, digits, dot, dash, underscore).");
  const rest = shares.filter((s) => s.name !== finalName);
  if (rest.some((s) => same(s.path, real))) throw new Error(`${real} is already shared under another name.`);
  if (rest.length >= MAX_SHARES) throw new Error(`At most ${MAX_SHARES} shared folders.`);
  const share = { name: finalName, path: real, write: Boolean(write) };
  return { shares: [...rest, share].sort((a, b) => a.name.localeCompare(b.name)), share };
}

export function removeShare(shares, name) {
  if (!shares.some((s) => s.name === name)) throw new Error(`No shared folder named ${name}.`);
  return shares.filter((s) => s.name !== name);
}

/** docker run -v arguments for the shares. */
export function shareMounts(shares) {
  return (shares ?? []).flatMap((s) => ["-v", `${s.path}:/shares/${s.name}${s.write ? "" : ":ro"}`]);
}
