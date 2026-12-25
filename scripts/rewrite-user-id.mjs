#!/usr/bin/env node
// Give an account the id it has at the shared sign-in service, everywhere in one site's database.
// Needed once per account that signed up here under another id, before the site switches.
//
//   node scripts/rewrite-user-id.mjs -c wrangler.machine.jsonc --env preview --from <old id> --to <new id> [--apply]
//
// Without --apply it only counts the rows it would change. Production asks before writing. To undo,
// swap the ids. Not covered: Durable Objects, where an app space's files name who last edited them.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { countStatements, rewriteStatements, TEXT_COLUMNS } from "./rewrite-user-id-sql.mjs";

const { values } = parseArgs({
  options: {
    config: { type: "string", short: "c" },
    env: { type: "string" },
    from: { type: "string" },
    to: { type: "string" },
    apply: { type: "boolean", default: false },
  },
});

const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
if (!values.config) fail("-c <wrangler config> is required");
if (!["preview", "production"].includes(values.env)) fail("--env must be preview or production");
if (!UUID.test(values.from ?? "") || !UUID.test(values.to ?? "") || values.from === values.to) fail("--from and --to must be two different UUIDs");

function d1(...args) {
  const out = execFileSync("npx", ["wrangler", "d1", "execute", "DB", "--remote", "-c", values.config, "--env", values.env, "--json", "--yes", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  // With --file, wrangler prints its progress before the JSON.
  return JSON.parse(out.slice(out.search(/^\[/m))).flatMap((result) => result.results ?? []);
}

const columns = d1("--command", TEXT_COLUMNS);
const count = (id) => d1("--command", countStatements(columns, id).join("; ")).filter((row) => row.n > 0);

const [{ old, taken }] = d1("--command", `SELECT (SELECT count(*) FROM user WHERE id = '${values.from}') AS old, (SELECT count(*) FROM user WHERE id = '${values.to}') AS taken`);
if (!old) fail(`No account has the id ${values.from}.`);
if (taken) fail(`${values.to} already has an account here. This script does not merge two accounts.`);

console.log(`${values.env} (${values.config}): ${values.from} → ${values.to}`);
for (const row of count(values.from)) console.log(`  ${row.place}: ${row.n}`);
if (!values.apply) fail("Nothing changed. Run again with --apply to write.");

if (values.env === "production") {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question('Write to PRODUCTION? Type "yes": ');
  prompt.close();
  if (answer !== "yes") fail("Nothing changed.");
}

const dir = mkdtempSync(join(tmpdir(), "rewrite-user-id-"));
try {
  const file = join(dir, "rewrite.sql");
  writeFileSync(file, `${rewriteStatements(columns, values.from, values.to).join(";\n")};\n`);
  d1("--file", file);
} finally {
  rmSync(dir, { recursive: true });
}
if (count(values.from).length) fail("Some rows still have the old id.");
if (d1("--command", "PRAGMA foreign_key_check").length) fail("Written, but some foreign keys don't match.");
console.log("Done: no row has the old id.");
