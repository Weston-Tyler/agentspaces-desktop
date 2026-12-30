import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { exactDependencyVersion } from "../app/dependency-versions.mjs";

const read = name => JSON.parse(readFileSync(new URL("../" + name, import.meta.url), "utf8"));
const lock = read("package-lock.json");
const manifest = read("package.json");

// Regression floors from the security review. Keep the live registry audit
// separate so this suite can check every host's dependency tree offline.
const minimum = new Map(Object.entries({
  "@hono/node-server": "2.1.6",
  "body-parser": "2.4.0",
  "cross-spawn": "7.1.1",
  electron: "44.9.1",
  "fast-uri": "3.1.9",
  hono: "4.13.26",
  "ip-address": "10.7.4",
  qs: "6.16.1",
  tar: "8.2.1",
  ws: "8.23.0",
  zod: "4.6.6",
  // minimatch 3 and 5 are outside the affected range starting at 7.
  minimatch: major => major >= 7 ? "11.0.25" : null,
  undici: major => major <= 6 ? "6.29.1" : "7.30.1",
  semver: major => major <= 5 ? "5.7.3" : major === 6 ? "6.3.2" : "7.8.6",
}));

function needsUpdate(name, version) {
  const rule = minimum.get(name);
  if (!rule) return false;
  if (!exactDependencyVersion(version)) return true;
  const [release, prerelease] = version.split("-");
  const fields = release.split(".").map(Number);
  const floor = typeof rule === "function" ? rule(fields[0]) : rule;
  if (!floor) return false;
  for (const [i, bound] of floor.split(".").map(Number).entries()) {
    if (fields[i] !== bound) return fields[i] < bound;
  }
  return prerelease !== undefined;
}

function outdated(packages) {
  const findings = [];
  for (const [path, pkg] of Object.entries(packages)) {
    if (!path) continue;
    const name = pkg.name ?? path.split("node_modules/").at(-1);
    if (needsUpdate(name, pkg.version)) findings.push(path);
  }
  return findings;
}

const upstream = /^git\+https:\/\/github\.com\/badmonkeyai\/agentspaces-typescript\.git#[a-f0-9]{40}$/;
function cleanSource(name, source) {
  if (name === "@agentspaces/client") return upstream.test(source);
  return /^https:\/\/registry\.npmjs\.org\/[a-zA-Z0-9@._\/-]+\.tgz$/.test(source);
}

test("security floors cover production, build, optional and nested dependencies", () => {
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(outdated(lock.packages), []);
});

test("release sources are credential-free, integrity-bound and pinned to the manifest", () => {
  for (const group of ["dependencies", "devDependencies"]) {
    for (const [name, pin] of Object.entries(manifest[group])) {
      const entry = lock.packages["node_modules/" + name];
      assert.ok(entry && pin === lock.packages[""][group][name], "Lockfile mismatch for " + name);
      assert.ok(name === "@agentspaces/client" ? upstream.test(pin) && entry.resolved === pin :
        exactDependencyVersion(pin) && entry.version === pin, "Check the exact pin for " + name);
    }
  }
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path) continue;
    const name = entry.name ?? path.split("node_modules/").at(-1);
    // Never echo the raw URL in CI. A rejection could contain a credential.
    assert.ok(cleanSource(name, entry.resolved), "Unexpected source for " + path);
    assert.ok(/^sha512-[a-zA-Z0-9+/]{86}==$/.test(entry.integrity), "Missing SHA-512 integrity for " + path);
  }
});

test("nested and aliased regressions cannot hide behind a clean root or a prerelease", () => {
  const nested = "node_modules/tools/node_modules/";
  assert.deepEqual(outdated({
    "node_modules/undici": { version: "7.30.1" },
    [nested + "undici"]: { version: "6.29.0", dev: true },
    [nested + "alias"]: { name: "cross-spawn", version: "7.1.1-rc.1", optional: true },
    [nested + "@hono/node-server"]: { version: "2.1.5" },
  }), [nested + "undici", nested + "alias", nested + "@hono/node-server"]);
  for (const [name, previous, patched] of [
    ["semver", "5.7.2", "5.7.3"], ["semver", "6.3.1", "6.3.2"], ["semver", "7.8.5", "7.8.6"],
    ["undici", "6.29.0", "6.29.1"], ["undici", "7.30.0", "7.30.1"],
    ["tar", "8.2.0", "8.2.1"], ["minimatch", "11.0.24", "11.0.25"], ["electron", "44.9.0", "44.10.0"],
  ]) {
    assert.equal(needsUpdate(name, previous), true);
    assert.equal(needsUpdate(name, patched), false);
  }
  assert.equal(needsUpdate("minimatch", "5.1.9"), false);
  assert.equal(needsUpdate("undici", "8.0.0"), false);
});

test("dependency URLs reject account details, query credentials, untrusted origins and local files", () => {
  for (const source of [
    "https://example@registry.npmjs.org/pkg/-/pkg-1.0.0.tgz",
    "https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz?token=example",
    "https://registry.npmjs.org.example.org/pkg/-/pkg-1.0.0.tgz",
    "file:../package.tgz", "git+ssh://git@github.com/example/project.git",
  ]) assert.equal(cleanSource("pkg", source), false);
  assert.equal(cleanSource("@agentspaces/client", "git+https://github.com/badmonkeyai/agentspaces-typescript.git#main"), false);
});

test("clean native builds use a node-gyp with support for the patched tar extraction API", () => {
  const builders = Object.entries(lock.packages).filter(([path]) => path.endsWith("/node-gyp"));
  assert.ok(builders.length);
  for (const [path, builder] of builders) {
    const [major, minor] = builder.version.split(".").map(Number);
    assert.ok(major > 13 || (major === 13 && minor >= 2), path + " cannot extract headers with tar 8");
  }
});
