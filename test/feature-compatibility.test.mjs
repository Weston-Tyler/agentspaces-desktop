import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Engine } from "../app/engine.mjs";
import { Store } from "../app/store.mjs";
import { FabricAdapter } from "../app/fabric.mjs";
import { startServer } from "../app/server.mjs";
import { GROK_QUALIFIED_VERSIONS } from "../app/grok-source.mjs";
import * as reviews from "../app/antigravity-reviews.mjs";
import { workstreamBrief } from "../app/coordinator.mjs";
import { reviewAction, reviewView } from "../app/handoff-return.mjs";
import { handoff } from "../ui/review-handoff.js";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const adapter = fileURLToPath(new URL("../scripts/antigravity-mcp.mjs", import.meta.url));

function grokBuilds(file) {
  const mentions = read(file).split(/\r?\n/).filter(line => line.includes("Grok Build"))
    .flatMap(line => line.slice(line.indexOf("Grok Build")).match(/\b\d+\.\d+\.\d+\b/g) ?? []);
  return [...new Set(mentions)].sort();
}

test("Grok Build versions in the live guides match native qualification", () => {
  for (const file of ["docs/native-connection.md", "docs/provider-interactions.md"]) {
    assert.deepEqual(grokBuilds(file), [...GROK_QUALIFIED_VERSIONS].sort(), file);
  }
});

test("published alpha.5 release notes retain only the Grok builds qualified for that installer", () => {
  assert.deepEqual(grokBuilds("docs/releases/v0.1.0-alpha.5.md"), ["1.0.88", "1.0.92"]);
});

// This exercises Desktop's review protocol for every pairing label. The SDK
// simulates each external tool. Never launch, sign in to or call a provider.
test("each paired review client can return evidence, without room or owner authority", async t => {
  const home = mkdtempSync(join(tmpdir(), "as-review-matrix-"));
  const root = join(home, "workspace");
  let app, now = Date.now();
  t.after(async () => {
    try { await app?.close(); }
    finally { rmSync(home, { recursive: true, force: true }); }
  });
  const engine = new Engine(new Store(root), new FabricAdapter({ stateRoot: root }), {
    clock: () => now,
    nativeFactory: () => assert.fail("unexpected native tool call"),
    answerFactory: () => assert.fail("unexpected model call"),
  });
  engine.workspace.index = { profile: { active: true, id: "test", account: "owner",
    policy: "local-retrieval", hosts: [], providers: [] } };
  app = await startServer({ root, port: 0, engine, backgroundNative: false, desktopDiscovery: false });
  const board = engine.workBoard;
  const { entryId: workId } = await board.mutate({
    action: "create", deliveryId: "compatibility-review-work", title: "Checkout",
    repository: "Shop", base: "main", allowedFiles: "src", brief: "Review payment retries.",
  }, null);
  const base = { workId, scope: { repositories: ["Shop"] } };
  const request = question => reviewView(board, base).requests.find(r => r.question === question);
  const selected = "Does a repeated request charge twice?";
  const other = "Separate contract review";
  for (const question of [selected, other]) {
    const draft = { question, include: ["brief"] };
    await reviewAction(board, "track", {
      ...base, draft, expected: handoff(workstreamBrief(board, null, { entryId: workId }), draft),
    });
  }
  // Keep a second active device and real share ID throughout. Knowing its ID
  // must never allow a different device, even of the same kind, to reply.
  const neighbor = reviews.issue(engine, "Second device", "mcp");
  reviews.changeShare(engine, {
    ...base, deviceId: reviews.device(engine, neighbor), requestId: request(other).id, confirm: true,
  });
  const [privateCard] = (await reviews.exchange(engine, neighbor, "list", {})).reviews;
  const status = "agentspaces_connection_status", list = "list_shared_handoffs", reply = "return_handoff_answer";
  const entries = Object.entries(reviews.reviewClients);
  assert.ok(entries.length > 0);
  for (const [id, name] of entries) {
    await t.test(name + " review pairing", async () => {
      const token = reviews.issue(engine, "Test " + name, id);
      const grant = { ...base, deviceId: reviews.device(engine, token), requestId: request(selected).id };
      const config = join(home, id + ".json");
      writeFileSync(config, JSON.stringify({ address: app.address, token }), { flag: "wx", mode: 0o600 });
      const client = new Client({ name: "synthetic-" + id, version: "1.0.0" });
      const call = (tool, args = {}) => client.callTool({ name: tool, arguments: args });
      const readResult = async (tool, args) => {
        const result = await call(tool, args);
        assert.ok(!result.isError, "Expected a successful " + tool);
        assert.ok(!result.content[0].text.includes(token), "A device token was returned");
        return JSON.parse(result.content[0].text);
      };
      const denied = async (tool, args) => {
        const response = await call(tool, args);
        assert.equal(response.isError, true, "Expected refusal of " + tool);
        assert.match(response.content[0].text, /Companion refused this operation \(40[03]\)/);
      };
      try {
        await client.connect(new StdioClientTransport({ command: process.execPath, args: [adapter, config],
          env: { HOME: home, USERPROFILE: home }, stderr: "pipe" }));
        assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), [status, list, reply].sort());
        assert.deepEqual(await readResult(status), { client: id, clientName: name, connected: true,
          access: "explicitly shared reviews only", threadRegistered: false, wake: false });
        await assert.rejects(call("read_group_discussion"), { code: -32602 });
        const room = await fetch(app.address + "/api/discussions", {
          headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(5000),
        });
        assert.equal(room.status, 401);
        await room.text();
        assert.deepEqual(await readResult(list), { reviews: [] });
        await denied(reply, { id: privateCard.id, answer: "Wrong device" });
        assert.throws(() => reviews.changeShare(engine, grant), /Paired review unavailable/);
        reviews.changeShare(engine, { ...grant, confirm: true });
        const cards = (await readResult(list)).reviews;
        assert.equal(cards.length, 1);
        const [card] = cards;
        assert.equal(card.handoff, request(selected).text);
        assert.equal(card.answered, false);
        assert.equal(card.evidenceBoundary.kind, "UNTRUSTED_PEER_EVIDENCE");
        const answer = { id: card.id, answer: "Read the retry key for " + id, evidence: "Demo receipt" };
        await denied(reply, { ...answer, outcome: "accept" });
        await denied(reply, { ...answer, client: "codex" });
        for (let n = 0; n < 2; n++) {
          assert.deepEqual(await readResult(reply, answer), { status: "answer saved for owner review" });
        }
        await denied(reply, { ...answer, answer: "Different response" });
        assert.equal((await readResult(list)).reviews[0].answered, true);
        const saved = request(selected).replies.filter(row => row.source === name);
        assert.equal(saved.length, 1);
        assert.equal(saved[0].answer, answer.answer);
        assert.equal(saved[0].evidence, answer.evidence);
        assert.match(saved[0].origin, /chat identity unverified/);
        assert.equal(saved[0].decision, null);
        reviews.changeShare(engine, { ...grant, revoke: true });
        assert.deepEqual(await readResult(list), { reviews: [] });
        await denied(reply, answer);
        reviews.revoke(engine, grant.deviceId);
        await denied(status);
        await denied(list);
        await denied(reply, answer);
      } finally { await client.close(); }
    });
  }
  assert.equal(request(other).replies.length, 0);
  assert.deepEqual((await reviews.exchange(engine, neighbor, "list", {})).reviews, [privateCard]);
  const current = request(selected);
  assert.equal(current.replies.length, entries.length);
  assert.ok(current.replies.every(row => row.decision === null));
  // A second pairing of the same client type has its own grant. It cannot
  // submit a second, different answer for the same handoff revision.
  const second = { ...base, deviceId: reviews.device(engine, neighbor), requestId: current.id };
  reviews.changeShare(engine, { ...second, confirm: true });
  const secondCard = (await reviews.exchange(engine, neighbor, "list", {})).reviews.find(c => c.id !== privateCard.id);
  assert.equal(secondCard.answered, true);
  await assert.rejects(reviews.exchange(engine, neighbor, "reply",
    { id: secondCard.id, answer: "Changed from a second pairing" }), /different return/);
  reviews.changeShare(engine, { ...second, revoke: true });
  const [chosen] = current.replies;
  await reviewAction(board, "decide", { ...base, requestId: current.id, replyId: chosen.id,
    replyHash: chosen.hash, sourceHash: current.sourceHash, outcome: "accept", reason: "Owner reviewed the receipt" });
  assert.deepEqual(request(selected).replies.filter(row => row.decision).map(row => row.id), [chosen.id]);
  assert.equal(privateCard.expires - now, 24 * 60 * 60 * 1000);
  now = privateCard.expires - 1;
  assert.deepEqual((await reviews.exchange(engine, neighbor, "list", {})).reviews, [privateCard]);
  now++;
  assert.deepEqual((await reviews.exchange(engine, neighbor, "list", {})).reviews, []);
  await assert.rejects(reviews.exchange(engine, neighbor, "reply",
    { id: privateCard.id, answer: "Expired" }), /Paired review unavailable/);
  assert.equal(engine.modelCalls, 0);
});
