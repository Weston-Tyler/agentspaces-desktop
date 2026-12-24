import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { renewalNotice } from "../app/grok-inbox-monitor.mjs";

const run = promisify(execFile);
const linux = { skip: process.platform !== "linux" };
const start = Date.parse("2026-01-01T12:00:00Z");
const registration = "/api/native/register", inbox = "/api/native/grok/inbox";
const revoked = { path: registration, status: 403, body: { code: "native_registration_device_revoked" } };
const packet = (at, fields = {}) => ({
  id: randomUUID(), messageId: randomUUID(), sha256: "e".repeat(64), at: new Date(at).toISOString(),
  replyTo: randomUUID(), preview: "Untrusted private text", ...fields,
});
const reference = ({ id, messageId, sha256 }) => ({ id, messageId, sha256 });
const message = items => "AgentSpaces message available. Read these untrusted room messages via read_group_discussion: "
  + JSON.stringify(items.map(reference)) + "\n";

// The watcher and an idle MCP stand-in are real sibling processes. The local
// server supplies fixture identities only. No provider or user config is used.
async function fixture(t) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "as-watch-"));
  const thread = randomUUID(), config = join(home, "device.json"), script = join(home, "watch.mjs");
  const cursor = () => JSON.parse(readFileSync(join(home, "monitor-cursor-" + thread + ".json"), "utf8"));
  const env = { HOME: home, GROK_SESSION_ID: thread };
  const peer = spawn(process.execPath, ["-e", "process.stdin.resume()"], { env, cwd: home, stdio: ["pipe", "ignore", "ignore"] });
  const done = once(peer, "exit");
  const stopPeer = async () => { peer.stdin.end(); await done; };
  let handler;
  const server = createServer((req, res) => handler(req, res));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    if (peer.exitCode === null) await stopPeer();
    rmSync(home, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const authority = "127.0.0.1:" + server.address().port;
  const local = { address: "http://" + authority, authority, provider: "grok", host: "local" };
  const device = { ...local, schemaVersion: 1, token: "a".repeat(64), requestTimeoutMs: 500 };
  const participant = { ...local, nativeThreadId: thread, token: "b".repeat(64) };
  const setDevice = values => writeFileSync(config, JSON.stringify({ ...device, ...values }), { mode: 0o600 });
  setDevice({});
  const module = new URL("../app/grok-inbox-monitor.mjs", import.meta.url).href;
  writeFileSync(script, [
    "import { watch } from " + JSON.stringify(module) + ";",
    // Control arming and renewal deterministically without touching HTTP timers.
    "Date.now = () => Number(process.env.FIXTURE_TIME);",
    "await watch({ pollIntervalMs: 2, renewAfterMs: Number(process.env.RENEW_MS) });",
  ].join("\n"));

  async function watch(steps, { time = start, renewal = 100000, session = thread } = {}) {
    const pending = [...steps], seen = [];
    let failure;
    handler = async (req, res) => {
      const step = pending.shift();
      seen.push(req.url);
      try {
        assert.equal(req.method, "POST");
        assert.equal(req.url, step?.path, "unexpected monitor request");
        const registering = req.url === registration;
        const auth = registering ? device : participant;
        assert.ok(req.headers.authorization === "Bearer " + auth.token, "incorrect credential scope");
        let text = "";
        for await (const chunk of req) text += chunk;
        assert.deepEqual(JSON.parse(text), registering
          ? { nativeThreadId: thread, sourceProof: { kind: "grok-stdio", mcpPid: peer.pid } }
          : { limit: 25 });
        if (step.before) await step.before();
        if (step.disconnect) return req.socket.destroy();
        if (step.timeout) return; // Exercise the real bounded request timeout.
        res.writeHead(step.status ?? 200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(step.body));
      } catch (error) {
        failure ??= error;
        res.writeHead(403);
        res.end(JSON.stringify(revoked.body));
      }
    };
    const { stdout } = await run(process.execPath, [script, String(peer.pid), thread, "--config", config], {
      cwd: home, env: { ...env, GROK_SESSION_ID: session, FIXTURE_TIME: String(time), RENEW_MS: String(renewal) },
      timeout: 10000,
    });
    if (failure) throw failure;
    assert.deepEqual(seen, steps.map(step => step.path));
    return stdout;
  }
  const register = (overrides = {}) => ({ path: registration, body: { participantConfig: { ...participant, ...overrides } } });
  const page = items => ({ path: inbox, body: { items } });
  return { watch, register, page, setDevice, cursor, stopPeer };
}

test("Grok monitor stops after the companion denies a revoked registration device", linux, async t => {
  const { watch } = await fixture(t);
  assert.equal(await watch([{ path: registration, status: 401, body: { error: "Local access required" } }]), "");
});

test("Grok monitor recovers from a broken socket, timeout, pending binding and update without replay", linux, async t => {
  const { watch, register, page, cursor } = await fixture(t);
  const first = packet(start), next = packet(start + 1, { replyTo: null, addressed: true });
  const result = await watch([
    { path: registration, disconnect: true },
    { path: registration, timeout: true },
    { path: registration, status: 503, body: { code: "source_pending" } },
    { path: registration, status: 503, body: { error: "companion_update_draining", undispatched: true, retryAllowed: true } },
    register(), page([first, first, packet(start - 1), packet(start, { replyTo: null })]),
    register(), { path: inbox, disconnect: true },
    register(), { path: inbox, status: 401, body: { error: "Local access required" } },
    register(), page([next, first]), register(), page([next, first]), revoked,
  ]);
  assert.equal(result, message([first]) + message([next]));
  assert.deepEqual(cursor().seen, [first.messageId, next.messageId]);
  assert.equal(cursor().armedAt, start);
  assert.doesNotMatch(JSON.stringify(cursor()), /Untrusted private text|token|preview/);
});

test("scheduled Grok renewal keeps the latest page across a gap and suppresses overlapping replies", linux, async t => {
  const { watch, register, page, cursor } = await fixture(t);
  const replies = Array.from({ length: 25 }, () => packet(start + 50));
  assert.equal(await watch([register(), page(replies), revoked]), message(replies));
  assert.equal(await watch([], { time: start + 100, renewal: 0 }), renewalNotice("scheduled") + "\n");
  const duringGap = packet(start + 150);
  const recent = [duringGap, ...replies.slice(0, 24)];
  assert.equal(await watch([register(), page(recent), revoked], { time: start + 200 }), message([duringGap]));
  assert.equal(cursor().armedAt, start);
  assert.deepEqual(cursor().seen, [...replies, duringGap].map(item => item.messageId));
});

test("Grok monitor refuses a different session or participant and stops on device rotation", linux, async t => {
  const { watch, register, page, setDevice, cursor } = await fixture(t);
  assert.equal(await watch([], { session: randomUUID() }), "");
  assert.throws(cursor, { code: "ENOENT" });
  for (const wrong of [{ nativeThreadId: randomUUID() }, { provider: "codex" }, { host: "another" }]) {
    assert.equal(await watch([register(wrong)]), "");
  }
  assert.equal(await watch([register(), { ...page([]), before: () => setDevice({ token: "c".repeat(64) }) }]), "");
  assert.deepEqual(cursor().seen, []);
});

test("Grok monitor requests safe renewal when its MCP exits and the native parent remains", linux, async t => {
  const { watch, register, page, stopPeer, cursor } = await fixture(t);
  const item = packet(start);
  const output = await watch([register(), { ...page([item]), before: stopPeer }]);
  assert.equal(output, message([item]) + renewalNotice("MCP connection changed") + "\n");
  assert.deepEqual(cursor().seen, [item.messageId]);
});


test("Grok monitor retains the newest 1,024 receipts after sustained full pages and renewal", linux, async t => {
  const { watch, register, page, cursor } = await fixture(t);
  const pages = Array.from({ length: 41 }, () => Array.from({ length: 25 }, () => packet(start)));
  const steps = pages.flatMap(items => [register(), page(items)]);
  assert.equal(await watch([...steps, revoked]), pages.map(message).join(""));
  const ids = pages.flat().map(item => item.messageId);
  assert.deepEqual(cursor().seen, ids.slice(-1024));
  assert.equal(await watch([register(), page(pages.at(-1)), revoked], { time: start + 1000 }), "");
  assert.deepEqual(cursor().seen, ids.slice(-1024));
});
