#!/usr/bin/env node
// One-off: move baby logs to feed.* and shared computers to machine.* (the 2026-12 split).
//
//   node scripts/split-sites.mjs --env production|preview [--yes]
//   node scripts/split-sites.mjs --env local              (tries it on local databases, see below)
//
// 1. Applies migrations to the feed and machine databases, which must hold no spaces yet.
// 2. Copies every row of the main database into each of them (data only: the schema comes from
//    the migrations, so all three must be on the same migration; deploy first).
// 3. Trims each copy to its own type: other spaces and everything under them, accounts nobody
//    there refers to, and sign-in sessions and agent connections (the new site has its own
//    cookies, OAuth store and push key, so people sign in, connect their agents and turn on
//    notifications again).
// 4. On the main database: records where each moved space went (space_moved, so old links
//    redirect) and deletes those spaces there. Accounts stay. Files stay in R2: the sites share
//    the bucket, and nothing here deletes an object.
//
// Before step 2 it exports a full backup of the main database; before step 4 it checks, space by
// space and table by table, that the new databases hold every row, and stops without touching the
// main database if anything differs.
// Writes go nowhere until step 2, and production asks first. Run it right after the release that
// stops serving these types on agentspace.*, before people start using the new sites.
// Needs the same Cloudflare access as a deploy, and the real IDs in wrangler.feed.jsonc and
// wrangler.machine.jsonc.
//
// --env local uses wrangler.jsonc's local database as the main one and two databases persisted
// under .wrangler/split-sites/<type> as the new ones.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { env: { type: "string" }, yes: { type: "boolean", default: false }, resume: { type: "boolean", default: false } } });
const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const env = values.env;
if (!["production", "preview", "local"].includes(env ?? "")) fail("--env must be production, preview or local");

/** wrangler arguments that pick a database. */
const where = (config, persist) =>
  env === "local" ? ["DB", "--local", "-c", "wrangler.jsonc", ...(persist ? ["--persist-to", persist] : [])] : ["DB", "--remote", "-c", config, "--env", env];

const main = { name: "agentspace", args: where("wrangler.jsonc") };
const sites = [
  { type: "feeding", host: env === "production" ? "feed.littlelittlecloud.com" : "agent-space-feed-preview.g2260578356.workers.dev", args: where("wrangler.feed.jsonc", ".wrangler/split-sites/feeding") },
  { type: "machine", host: env === "production" ? "machine.littlelittlecloud.com" : "agent-space-machine-preview.g2260578356.workers.dev", args: where("wrangler.machine.jsonc", ".wrangler/split-sites/machine") },
];

const wrangler = (args) => execFileSync("npx", ["wrangler", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, CI: "1" } });
const query = (db, command) => JSON.parse(wrangler(["d1", "execute", ...db.args, "--json", "--command", command])).flatMap((r) => r.results ?? []);
const runFile = (db, file) => wrangler(["d1", "execute", ...db.args, "--yes", "--file", file]);
const q = (text) => `'${String(text).replaceAll("'", "''")}'`;

// --- What there is -----------------------------------------------------------------------------

const tables = query(main, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'").map((r) => r.name);
const withSpaceId = query(
  main,
  "SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type = 'table' AND p.name = 'space_id' AND m.name NOT LIKE '_cf_%'",
)
  .map((r) => r.name)
  .filter((t) => t !== "space_moved");
const counts = Object.fromEntries(query(main, "SELECT type, COUNT(*) AS n FROM space GROUP BY type").map((r) => [r.type, r.n]));
console.log(`Main database (${env}): ${tables.length} tables; spaces by type: ${JSON.stringify(counts)}`);

for (const site of sites) {
  wrangler(["d1", "migrations", "apply", ...site.args]);
  const [{ n, u }] = query(site, "SELECT (SELECT COUNT(*) FROM space) AS n, (SELECT COUNT(*) FROM user) AS u");
  // --resume: a site whose copy already went through (an earlier run stopped at a later site) is
  // not copied again; the check below still compares it row by row.
  if (n && values.resume) {
    site.copied = true;
    console.log(`The ${site.type} database already has ${n} spaces: not copied again (--resume).`);
    continue;
  }
  if (n) fail(`The ${site.type} database already has ${n} spaces: this was run before. Stopping.`);
  // Accounts made on the new site before the copy would clash with the copied ones (same email).
  if (u) fail(`The ${site.type} database already has ${u} accounts (someone signed up there). Remove them first. Stopping.`);
}

if (env === "production" && !values.yes) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`Copy to ${sites.map((s) => s.host).join(" and ")}, then delete ${(counts.feeding ?? 0) + (counts.machine ?? 0)} spaces from agentspace? Type yes: `);
  rl.close();
  if (answer.trim() !== "yes") fail("Nothing written.");
}

// --- Copy and trim ------------------------------------------------------------------------------

mkdirSync(".wrangler/split-sites", { recursive: true });
const dir = mkdtempSync(join(".wrangler/split-sites", `${env}-`));
// A full backup (schema and data) of the main database before anything is written.
const backup = join(dir, "backup-main.sql");
wrangler(["d1", "export", ...main.args, "--output", backup]);
console.log(`Backup of the main database: ${backup}`);
const dump = join(dir, "data.sql");
// Parents before children: a remote import checks foreign keys row by row (PRAGMA defer_foreign_keys
// does not reach it), and every foreign key points at user, space or blob.
const PARENTS = ["user", "space", "blob"];
const batches = [...PARENTS.map((t) => [t]), tables.filter((t) => !PARENTS.includes(t))];
let sql = "";
batches.forEach((batch, i) => {
  const part = join(dir, `data-${i}.sql`);
  wrangler(["d1", "export", ...main.args, "--no-schema", "--output", part, ...batch.flatMap((t) => ["--table", t])]);
  sql += readFileSync(part, "utf8").replace(/^PRAGMA defer_foreign_keys=TRUE;\n/, "") + "\n";
});
// The new site's own cron may already have written its usage bookkeeping for the same days.
writeFileSync(dump, sql.replace(/^INSERT INTO "(usage_rollup|owner_usage)"/gm, 'INSERT OR REPLACE INTO "$1"'));

/** Statements that remove everything a site does not serve from its copy. */
function trim(type) {
  return [
    "PRAGMA defer_foreign_keys = on;",
    `DELETE FROM space WHERE type <> ${q(type)};`,
    // Tables keyed by space without a foreign key (usage counts, type tables, tombstones).
    ...withSpaceId.map((t) => `DELETE FROM ${t} WHERE space_id IS NOT NULL AND space_id NOT IN (SELECT id FROM space);`),
    "DELETE FROM session;",
    // Registered with agentspace's VAPID key; each site has its own, so people turn notifications on again there.
    "DELETE FROM push_subscription;",
    "DELETE FROM agent_connection;",
    `DELETE FROM user WHERE id NOT IN (SELECT user_id FROM membership)
       AND id NOT IN (SELECT created_by FROM space)
       AND id NOT IN (SELECT invited_by FROM invitation)
       AND id NOT IN (SELECT accepted_by FROM invitation WHERE accepted_by IS NOT NULL)
       AND id NOT IN (SELECT actor_user_id FROM activity);`,
    "DELETE FROM owner_usage WHERE owner_id NOT IN (SELECT id FROM user);",
  ].join("\n");
}

for (const site of sites.filter((s) => !s.copied)) {
  console.log(`Copying to the ${site.type} database…`);
  runFile(site, dump);
  const file = join(dir, `trim-${site.type}.sql`);
  writeFileSync(file, trim(site.type));
  runFile(site, file);
  const [{ n }] = query(site, "SELECT COUNT(*) AS n FROM space");
  const [{ u }] = query(site, "SELECT COUNT(*) AS u FROM user");
  console.log(`  ${site.type}: ${n} spaces, ${u} accounts`);
}

// --- Check: every moved space has all its rows on its new site --------------------------------

/** Rows per space and table, for the spaces of `type`. */
function rowCounts(db, type) {
  const counts = new Map();
  // agent_connection is emptied on purpose (see trim), blob_purge is not copied over.
  for (const t of withSpaceId.filter((t) => t !== "blob_purge" && t !== "agent_connection")) {
    const rows = query(db, `SELECT space_id AS id, COUNT(*) AS n FROM ${t} WHERE space_id IN (SELECT id FROM space WHERE type = ${q(type)}) GROUP BY space_id`);
    for (const r of rows) counts.set(`${r.id}\t${t}`, r.n);
  }
  return counts;
}

let mismatches = 0;
for (const site of sites) {
  const names = new Map(query(main, `SELECT id, name FROM space WHERE type = ${q(site.type)}`).map((r) => [r.id, r.name]));
  const copied = new Set(query(site, "SELECT id FROM space").map((r) => r.id));
  const [before, after] = [rowCounts(main, site.type), rowCounts(site, site.type)];
  for (const [id, name] of names) {
    if (!copied.has(id)) {
      console.error(`  MISSING on ${site.host}: space "${name}" (${id})`);
      mismatches++;
      continue;
    }
    const tables = [...before].filter(([key]) => key.startsWith(`${id}\t`));
    const bad = tables.filter(([key, n]) => after.get(key) !== n);
    for (const [key, n] of bad) console.error(`  MISMATCH "${name}" ${key.split("\t")[1]}: ${n} on agentspace, ${after.get(key) ?? 0} on ${site.host}`);
    mismatches += bad.length;
    const total = tables.reduce((sum, [, n]) => sum + n, 0);
    console.log(`  ${bad.length ? "✗" : "✓"} ${site.type} "${name}": ${total} rows in ${tables.length} tables`);
  }
}
if (mismatches) fail(`${mismatches} differences: agentspace was not changed. The new databases hold partial copies; empty them before running again.`);

// --- Main: redirect and delete ------------------------------------------------------------------

const finish = join(dir, "main.sql");
writeFileSync(
  finish,
  [
    ...sites.map((s) => `INSERT OR REPLACE INTO space_moved (space_id, host) SELECT id, ${q(s.host)} FROM space WHERE type = ${q(s.type)};`),
    // No blob_purge tombstones: the files now belong to the other sites.
    `DELETE FROM space WHERE type IN (${sites.map((s) => q(s.type)).join(", ")});`,
    ...withSpaceId.filter((t) => t !== "blob_purge").map((t) => `DELETE FROM ${t} WHERE space_id IN (SELECT space_id FROM space_moved);`),
  ].join("\n"),
);
runFile(main, finish);
const left = query(main, "SELECT type, COUNT(*) AS n FROM space GROUP BY type");
console.log(`Main database now: ${JSON.stringify(Object.fromEntries(left.map((r) => [r.type, r.n])))}. SQL kept in ${dir}.`);
