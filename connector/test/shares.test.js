import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.AGENT_SPACE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "agent-space-"));
const { addShare, checkShareablePath, removeShare, shareMounts, shareName } = await import("../lib/shares.js");

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "share-")));
const data = path.join(tmp, "My Datasets");
fs.mkdirSync(data);

test("names are safe container path segments", () => {
  assert.equal(shareName("My Datasets"), "my-datasets");
  assert.equal(shareName("..secret"), "secret");
  assert.equal(shareName("数据"), "");
});

test("adds read-only by default, replaces by name, mounts with :ro", () => {
  const first = addShare([], { folder: data });
  assert.deepEqual(first.share, { name: "my-datasets", path: data, write: false });
  const second = addShare(first.shares, { folder: data, name: "my-datasets", write: true });
  assert.equal(second.shares.length, 1);
  assert.equal(second.shares[0].write, true);
  assert.deepEqual(shareMounts(first.shares), ["-v", `${data}:/shares/my-datasets:ro`]);
  assert.deepEqual(shareMounts(second.shares), ["-v", `${data}:/shares/my-datasets`]);
  assert.throws(() => addShare(first.shares, { folder: data, name: "other" }), /already shared/);
  assert.deepEqual(removeShare(first.shares, "my-datasets"), []);
  assert.throws(() => removeShare([], "nope"), /No shared folder/);
});

test("refuses drives, the home folder, its parents, credentials and missing folders", () => {
  assert.throws(() => checkShareablePath(path.parse(tmp).root), /whole drive/);
  assert.throws(() => checkShareablePath(os.homedir()), /home folder/);
  assert.throws(() => checkShareablePath(path.dirname(os.homedir())), /contains your home folder/);
  assert.throws(() => checkShareablePath(process.env.AGENT_SPACE_HOME), /credentials/);
  assert.throws(() => checkShareablePath(path.join(tmp, "missing")), /does not exist/);
  fs.writeFileSync(path.join(tmp, "file.txt"), "");
  assert.throws(() => checkShareablePath(path.join(tmp, "file.txt")), /not a folder/);
  assert.equal(checkShareablePath(data), data);
});
