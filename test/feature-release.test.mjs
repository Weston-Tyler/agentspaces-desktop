import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { artifactName } from "../scripts/installer-signing.mjs";

// Offline release contract. The package workflow separately installs the real
// binaries. Neither this check nor a matching checksum establishes publisher trust.
const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const { version, build } = JSON.parse(read("package.json"));
const tag = "v" + version;
const repo = "https://github.com/Weston-Tyler/agentspaces-desktop";
const release = repo + "/releases/tag/" + tag;
const download = name => repo + "/releases/download/" + tag + "/" + name;
const windows = artifactName("win32", "x64", version);
const linux = artifactName("linux", "x64", version);
const readme = read("README.md");
const guide = read("docs/quick-start.md");
const links = text => [...text.matchAll(/(?:\]\(|href=["'])([^"')\s]+)/g)].map(match => match[1]);

test("preview build targets, lockfile and release filenames agree on version and architecture", () => {
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(lock.version, version);
  assert.equal(lock.packages[""].version, version);
  for (const [config, target, ext, file] of [
    [build.win, "nsis", "exe", windows],
    [build.linux, "tar.gz", "tar.gz", linux],
  ]) {
    assert.ok(config.target.some(t => t.target === target && t.arch.includes("x64")), file);
    const values = { version, arch: "x64", ext };
    assert.equal(config.artifactName.replace(/\$\{(\w+)\}/g, (_, key) => values[key]), file);
  }
});

function checkDownloads(home, quick) {
  for (const [page, assets] of [[home, [windows, linux]], [quick, [windows, linux, "SHA256SUMS"]]]) {
    const urls = links(page);
    assert.deepEqual(urls.filter(url => url.includes("/releases/tag/")), [release]);
    assert.deepEqual(urls.filter(url => url.includes("/releases/download/")).sort(), assets.map(download).sort());
    assert.match(page, /\bunsigned\b/i);
  }
  const buttons = [...home.matchAll(/<a\s+href="([^"]+)">\s*<img\s+([^>]+)>\s*<\/a>/g)];
  for (const [platform, file] of [["Windows", windows], ["Linux", linux]]) {
    const button = buttons.find(([, url]) => url === download(file));
    assert.ok(button, platform + " download button");
    const image = "docs/images/" + platform.toLowerCase() + ".svg";
    assert.ok(button[2].includes('src="' + image + '"') && read(image).includes("<svg"), image);
    assert.ok(button[2].includes(platform + " x64"), platform + " download label");
    const section = quick.split(/^### /m).find(part => part.startsWith(platform + " x64\n"));
    assert.ok(section && links(section).includes(download(file)), platform + " quick-start link");
  }
}

test("README download buttons and quick start point to the same preview, checksums and platforms", () => {
  checkDownloads(readme, guide);
  assert.ok(links(readme).includes("docs/quick-start.md"));
  assert.match(guide, /no macOS download/i);
});

test("the download check rejects a stale tag, missing checksum, swapped buttons and mismatched OS links", () => {
  const swap = text => text.replace(download(windows), "@windows@")
    .replace(download(linux), download(windows)).replace("@windows@", download(linux));
  assert.throws(() => checkDownloads(readme.replace(tag, "v0.0.0-old"), guide), assert.AssertionError);
  assert.throws(() => checkDownloads(readme, guide.replace(download("SHA256SUMS"), "")), assert.AssertionError);
  assert.throws(() => checkDownloads(swap(readme), guide), assert.AssertionError);
  assert.throws(() => checkDownloads(readme, swap(guide)), assert.AssertionError);
});

test("quick-start commands hash the advertised files before installing through the bundled Linux runtime", () => {
  const commands = [...guide.matchAll(/^```(?:powershell|sh)\n([\s\S]*?)^```/gm)]
    .flatMap(match => match[1].trim().split("\n"));
  assert.deepEqual(commands, [
    "Get-FileHash -Algorithm SHA256 .\\" + windows,
    "sha256sum " + linux,
    "tar -xzf " + linux,
    "cd " + linux.slice(0, -".tar.gz".length),
    "./resources/runtime/node ./resources/app/scripts/install-linux.mjs",
  ]);
  assert.equal(build.asar, false, "Linux guide invokes a script in the unpacked app");
  assert.ok(build.files.includes("scripts/install-linux.mjs"));
  assert.ok(build.extraResources.some(item => item.to === "runtime" && item.from === "build/runtime"));
  assert.equal(build.nsis.perMachine, false);
  assert.equal(build.nsis.createStartMenuShortcut, true);
  assert.ok(guide.includes("**" + build.nsis.shortcutName + "**"));
});

test("release notes pin the setup, review and notice sources to the current tag", () => {
  const notes = read("docs/releases/" + tag + ".md");
  assert.ok(notes.startsWith("# " + build.productName + " " + version + "\n"));
  assert.match(notes, /\bunsigned\b/i);
  assert.match(notes, /\bSHA256SUMS\b/);
  const pinned = repo + "/blob/" + tag + "/";
  const files = ["docs/quick-start.md", "docs/first-review.md", "docs/provider-interactions.md", "docs/installer.md", "NOTICE"];
  const urls = links(notes);
  for (const name of files) {
    assert.ok(urls.includes(pinned + name), "Missing pinned release link to " + name);
    assert.ok(read(name).trim(), "Empty release reference " + name);
  }
});

// Browser journeys cover interactive behavior. This checks that someone
// following the published guide is still given the actual control names.
test("quick-start control names agree with the app's setup, route check and empty-list recovery", () => {
  for (const [file, labels] of [
    ["ui/index.html", ["Settings", "Set up apps", "Group chats", "Connections", "Connected work"]],
    ["ui/setup.js", ["Choose your first app", "Set up", "Allow and connect", "Help me set up AgentSpaces.", "Check for chats"]],
    ["ui/ecosystem.js", ["Threads", "Check route without sending"]],
    ["ui/workspace.js", ["Refresh", "Coverage, gaps and limits"]],
  ]) {
    const ui = read(file);
    for (const label of labels) {
      assert.ok(ui.includes(label), file + " no longer exposes " + label);
      assert.ok(guide.includes(label), "Quick start is missing " + label);
    }
  }
});

test("the cross-provider tour ships both diagram sizes and a shared requirements example", () => {
  const tour = read("docs/claude-coordinator.md");
  const notes = read("docs/releases/" + tag + ".md");
  assert.ok(links(readme).includes("docs/claude-coordinator.md"));
  assert.ok(links(notes).includes(repo + "/blob/" + tag + "/docs/claude-coordinator.md"));
  assert.ok(links(tour).includes("examples/checkout/engineering-control.md"));
  const example = read("docs/examples/checkout/engineering-control.md");
  assert.match(example, /^## 4\.2 /m);
  for (const label of ["engineering control document", "PAY-42"]) {
    assert.ok(tour.includes(label) && example.toLowerCase().includes(label.toLowerCase()), label);
  }
  for (const kind of ["team", "decision"]) {
    for (const size of ["", "-mobile"]) {
      const file = "images/checkout-" + kind + size + ".svg";
      assert.ok(tour.includes(file));
      const svg = read("docs/" + file);
      for (const label of ["Claude", "Codex", "Antigravity", "Grok Build"]) assert.ok(svg.includes(label), file);
      assert.match(svg, /<desc id="desc">[^<]+<\/desc>/);
      assert.doesNotMatch(svg, /<script|<foreignObject|\son\w+=|href="(?!#)/i);
    }
  }
});

test("the team tour covers same-app collaboration, handoffs and reduced motion", () => {
  const guide = read("docs/agent-teams.md");
  assert.ok(links(readme).includes("docs/agent-teams.md"));
  assert.ok(links(guide).includes("provider-availability-and-handoffs.md"));
  for (const phrase of ["Two Claude Code chats", "Three Codex chats", "Antigravity", "usage limit"]) {
    assert.ok(readme.includes(phrase), phrase);
  }
  assert.ok(!readme.includes("SRAD"));
  assert.ok(links(readme).includes("docs/images/teams.mp4"));
  const video = readFileSync(new URL("../docs/images/teams.mp4", import.meta.url));
  assert.equal(video.toString("ascii", 4, 8), "ftyp");
  assert.ok(video.includes(Buffer.from("avc1")));
  for (const variant of ["", "-mobile"]) {
    const path = "docs/images/team-in-motion" + variant + ".svg";
    const image = read(path);
    assert.ok(readme.includes(path + "#still") && readme.includes(path + '"'));
    assert.ok(image.includes('id="still"') && image.includes("prefers-reduced-motion"));
    assert.doesNotMatch(image, /<script|<foreignObject|\son\w+=|href="(?!#)/i);
  }
});
