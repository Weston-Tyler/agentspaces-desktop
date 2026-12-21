import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { protectStateDirectory } from "../app/state-security.mjs";
import { Store } from "../app/store.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "desktop-revision-"));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const store = new Store(root);
  store.data.example = "before";
  store.save();
  return store;
}

test("applying state permissions does not invalidate the companion's own settings", async t => {
  const store = fixture(t);
  await new Promise(resolve => setTimeout(resolve, 25));
  if (process.platform === "win32") protectStateDirectory(store.root);
  else chmodSync(store.path, 0o600);
  store.data.example = "after";
  store.save();
  assert.equal(new Store(store.root).data.example, "after");
});

test("an in-place same-size edit and a byte-identical replacement both invalidate the writer", t => {
  const store = fixture(t);
  const changed = readFileSync(store.path, "utf8").replace("before", "edited");
  writeFileSync(store.path, changed);
  assert.throws(() => store.save(), /changed outside this companion/);
  assert.equal(readFileSync(store.path, "utf8"), changed);
  const current = new Store(store.root);
  writeFileSync(store.path + ".new", changed);
  renameSync(store.path + ".new", store.path);
  assert.throws(() => current.save(), /changed outside this companion/);
});
