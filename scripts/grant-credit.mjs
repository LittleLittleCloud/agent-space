#!/usr/bin/env node
// Give a user credit, or list what they were given.
//
//   npm run grant -- --email someone@example.com --usd 10 --reason "beta tester" [--env production|preview|local]
//   npm run grant -- --email someone@example.com --list [--env ...]
//
// Not for App Space's preview and production: their credit is kept by the shared billing service.
// Writes one credit_grant row through `wrangler d1 execute`, so it needs the same Cloudflare
// access as a deploy. Rows are only ever added: to take credit back, grant a negative amount.
// The default environment is local; production needs --env production and asks before writing.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    usd: { type: "string" },
    reason: { type: "string" },
    env: { type: "string", default: "local" },
    by: { type: "string" },
    list: { type: "boolean", default: false },
    yes: { type: "boolean", default: false },
  },
});

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const target = {
  local: ["DB", "--local"],
  preview: ["DB", "--remote", "--env", "preview"],
  production: ["DB", "--remote", "--env", "production"],
}[values.env];
if (!target) fail(`--env must be local, preview or production, not ${values.env}`);
const email = values.email?.trim().toLowerCase();
if (!email || !email.includes("@")) fail("--email is required");

/** SQL string literal. */
const q = (text) => `'${String(text).replaceAll("'", "''")}'`;

function sql(command) {
  const out = execFileSync("npx", ["wrangler", "d1", "execute", ...target, "--json", "--command", command], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  return JSON.parse(out).flatMap((result) => result.results ?? []);
}

const [user] = sql(`SELECT id, name, email FROM user WHERE lower(email) = ${q(email)}`);
if (!user) fail(`No account with the email ${email} in ${values.env}.`);

const list = () => {
  const rows = sql(`SELECT reason, amount_cents, granted_by, created_at FROM credit_grant WHERE user_id = ${q(user.id)} ORDER BY created_at, id`);
  for (const row of rows) {
    console.log(`  ${new Date(row.created_at).toISOString().slice(0, 10)}  ${(row.amount_cents / 100).toFixed(2).padStart(8)} USD  ${row.reason}  (by ${row.granted_by})`);
  }
  const total = rows.reduce((sum, row) => sum + row.amount_cents, 0);
  console.log(`  Total credit: ${(total / 100).toFixed(2)} USD`);
};

console.log(`${user.name} <${user.email}> in ${values.env}:`);
if (values.list) {
  list();
  process.exit(0);
}

const cents = Math.round(Number(values.usd) * 100);
if (!Number.isFinite(cents) || cents === 0 || Math.abs(cents - Number(values.usd) * 100) > 1e-6) fail("--usd must be a non-zero amount with at most 2 decimals, e.g. 10 or -2.50");
const reason = values.reason?.trim();
if (!reason) fail('--reason is required, e.g. --reason "beta tester". The user sees it on their usage page.');
const by = values.by?.trim() || userInfo().username;

if (values.env === "production" && !values.yes) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`Grant ${(cents / 100).toFixed(2)} USD ("${reason}") to ${user.email} in production? [y/N] `);
  rl.close();
  if (answer.trim().toLowerCase() !== "y") fail("Nothing granted.");
}

sql(
  `INSERT INTO credit_grant (id, user_id, amount_cents, reason, granted_by, created_at) VALUES (${q(randomUUID())}, ${q(user.id)}, ${cents}, ${q(reason)}, ${q(by)}, ${Date.now()})`,
);
console.log(`Granted ${(cents / 100).toFixed(2)} USD.`);
list();
