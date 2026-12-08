// node --test connector/test — job files as the container leaves them, no Docker needed.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.AGENT_SPACE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "agent-space-"));
const { JOBS_DIR } = await import("../lib/config.js");
const { jobOutput, markLost, readOutput, reportFinished, runningJobs, sweepOld } = await import("../lib/jobs.js");

function job(id, meta, out = "", flags = []) {
  const dir = path.join(JOBS_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ id, command: "cmd", startedAt: Date.now() - 1000, base: 0, actor: { userId: "u1" }, ...meta }));
  fs.writeFileSync(path.join(dir, "out"), out);
  for (const f of flags) fs.writeFileSync(path.join(dir, f), "");
}

test("reads from an offset, and the tail with how much was skipped", () => {
  job("j-read", { status: "exited", exitCode: 0 }, "0123456789");
  assert.deepEqual(readOutput("j-read", { offset: 4, maxBytes: 3 }), { output: "456", nextOffset: 7, skipped: 0, size: 10 });
  assert.deepEqual(readOutput("j-read", { tail: true, maxBytes: 4 }), { output: "6789", nextOffset: 10, skipped: 6, size: 10 });
});

test("offsets stay absolute after the runner dropped the head of the output", () => {
  job("j-base", { status: "running", base: 100 }, "abcdef");
  assert.deepEqual(readOutput("j-base", { offset: 40, maxBytes: 4 }), { output: "abcd", nextOffset: 104, skipped: 60, size: 106 });
  assert.deepEqual(readOutput("j-base", { offset: 104 }), { output: "ef", nextOffset: 106, skipped: 0, size: 106 });
});

test("never splits a multibyte character", () => {
  job("j-utf8", { status: "exited" }, "中文字");
  const first = readOutput("j-utf8", { offset: 0, maxBytes: 4 });
  assert.equal(first.output, "中");
  assert.equal(readOutput("j-utf8", { offset: first.nextOffset }).output, "文字");
});

test("exec_output returns at once for a finished job and on timeout for a quiet one", async () => {
  job("j-done", { status: "exited", exitCode: 2, finishedAt: Date.now() }, "bye");
  const done = await jobOutput({ jobId: "j-done", offset: 0, wait: 5 });
  assert.equal(done.status, "exited");
  assert.equal(done.exitCode, 2);
  assert.equal(done.output, "bye");
  job("j-quiet", { status: "running" }, "x");
  const started = Date.now();
  const quiet = await jobOutput({ jobId: "j-quiet", offset: 1, wait: 1 });
  assert.equal(quiet.status, "running");
  assert.ok(Date.now() - started >= 900);
  await assert.rejects(jobOutput({ jobId: "../etc", wait: 0 }), /No job/);
});

test("marks jobs from before a container restart as lost and reports background jobs once", () => {
  job("j-old", { status: "running", startedAt: Date.now() - 60_000 }, "", ["background"]);
  markLost(Date.now() - 1000);
  assert.ok(!runningJobs().some((j) => j.id === "j-old"));
  const sent = [];
  reportFinished((j) => (sent.push(j), true));
  reportFinished((j) => (sent.push(j), true));
  assert.deepEqual(sent.map((j) => [j.id, j.status]), [["j-old", "lost"]]);
});

test("deletes finished jobs after 7 days", () => {
  job("j-stale", { status: "exited", finishedAt: Date.now() - 8 * 86400_000 });
  sweepOld();
  assert.equal(fs.existsSync(path.join(JOBS_DIR, "j-stale")), false);
  assert.equal(fs.existsSync(path.join(JOBS_DIR, "j-read")), true);
});
