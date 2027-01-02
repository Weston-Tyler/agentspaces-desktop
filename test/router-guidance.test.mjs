import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createNativeBootstrap } from "../app/native-bootstrap-mcp.mjs";
import { routerText } from "../app/router-install.mjs";

test("the managed guide fits its next upgrade and names each advertised native tool", async t => {
  const guide = routerText();
  assert(Buffer.byteLength(guide) <= 32768);
  const root = await mkdtemp(join(await realpath(tmpdir()), "as-guide-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const names = new Set();
  for (const provider of ["codex", "claude", "grok", "antigravity"]) {
    const configPath = join(root, provider + ".json");
    await writeFile(configPath, JSON.stringify({
      schemaVersion: 1, address: "http://127.0.0.1:1", authority: "127.0.0.1:1",
      token: "a".repeat(64), host: "local", provider,
    }), { mode: 0o600 });
    const bootstrap = await createNativeBootstrap({
      configPath, requestImpl: async () => assert.fail("listing tools must stay offline"),
    });
    try {
      for (const { name } of bootstrap.listTools()) names.add(name);
    } finally {
      await bootstrap.server.close();
    }
  }
  assert(names.has("read_workstream_brief") && names.has("prepare_native_inbox_monitor"));
  const words = new Set(guide.split(/[^a-zA-Z0-9_]+/));
  assert.deepEqual([...names].filter(name => !words.has(name)), []);
});

test("guide distinguishes Grok monitor renewal and a paired client's review-only tools", () => {
  const guide = routerText();
  assert(guide.indexOf("list_shared_handoffs") < guide.indexOf("ensure_native_connection"));
  for (const term of [
    "Grok Build", "inboxMonitor.arguments", "get_command_or_subagent_output",
    "AgentSpaces local monitor maintenance", "Antigravity", "agentspaces_connection_status",
    "list_shared_handoffs", "return_handoff_answer", "24 hours",
    "Save tracked handoff", "Review returned answers", "Share with selected client",
    "Withdraw client access", "An empty list",
  ]) assert(guide.includes(term), term);
});

test("quiet delivery documents limits, no automatic retry and explicit addressing", () => {
  const guide = routerText();
  for (const term of [
    "held-for-digest", "quiet_daily_limit", "quiet_thread_limit", "quiet_cooldown",
    "quiet_broadcast", "quiet_duplicate", "UTC day", "10 minutes", "coverage.truncated",
    "Active is the default", "150 peer wake reservations", "30 per receiving chat", "one-minute cooldown",
    "High volume is opt-in", "500 per UTC day", "100 per chat", "no cooldown",
  ]) assert(guide.includes(term), term);
  assert.doesNotMatch(guide, /Unaddressed agent posts stay readable in the room without waking peers/);
});

test("the guide explains how to check a wake, interpret lane evidence and manage a delayed message", () => {
  const guide = routerText();
  for (const term of [
    "read_wake_budget", "willStartTurn", "wakeRequested", "senderAlias", "recipientAlias",
    "change_lane_profile", "lastWake", "unreadInboxCount", "lastTurnStartedAt", "lastTurnEndedAt",
    "--turn-status", "replyTo", "notBefore", "manage_scheduled_message", "deliveryId",
  ]) assert(guide.includes(term), term);
  assert.match(guide, /first linked reply/i);
  assert.match(guide, /report ID, mention the reporting lane by its exact @alias/);
  assert.match(guide, /unchanged excerpts/i);
});

test('the guide distinguishes temporary cooldowns and directs groups to their actual room',()=>{
  const guide=routerText();
  for(const term of ['waiting-for-quiet-interval','retryAt','peer_discussion_requires_contribution',
    'discussionId','contribute_to_discussion','exact title','Do not resend'])assert.ok(guide.includes(term),term);
});
