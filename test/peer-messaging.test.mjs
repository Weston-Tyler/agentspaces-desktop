import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Engine } from "../app/engine.mjs";
import { Store } from "../app/store.mjs";
import { PeerMessaging } from "../app/peer-messaging.mjs";
import { readGrokInbox, routeConversation } from "../app/conversation-routing.mjs";
import { selectAgents } from "../app/agent-selection.mjs";
import { ensureNativeConnection } from "../app/native-readiness.mjs";

const uuid = index => "00000000-0000-4000-8000-" + String(index).padStart(12, "0");
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "as-peer-message-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const makeEngine = () => new Engine(new Store(root), { diagnostics: () => ({ status: "synthetic-disconnected" }), close() {} }, {
    nativeFactory: () => { throw new Error("Peer message fixtures permit no external native or model operation"); },
  });
  const engine = makeEngine();
  engine.workspace.index = { schema: 1, fixture: false,
    profile: { id: "synthetic-peer-scope", account: "synthetic-owner", active: true, policy: "local-retrieval", hosts: ["local", "remote"], providers: ["codex", "claude"], roots: {}, exclusions: {}, indexFiles: false },
    nodes: [], edges: [], sessions: [], coverage: [], errors: [] };
  const source = (index, extra = {}) => {
    const provider = index % 2 ? "codex" : "claude", host = index % 2 ? "local" : "remote";
    return { id: provider + "@" + host + ":" + uuid(index), nativeThreadId: uuid(index), provider, host,
      cwd: host === "local" ? join(root, "fictional-work") : "/fictional/work",
      account: "synthetic-owner", scopeId: "synthetic-peer-scope", fixture: false,
      title: "Synthetic peer " + index, sourceVersion: "synthetic-1", status: "unknown", topics: [], ...extra };
  };
  const sources = [1, 2, 3].map(index => source(index));
  engine.workspace.restore(sources); engine.workspace.index.sessions = sources;
  engine.workspace.save(); engine.store.save();
  const bindings = sources.map(item => engine.connector(engine.issueConnector(item.id).token));
  const service = new PeerMessaging(engine);
  const input = { sessionId: sources[1].id, text: "Hello, share the relevant finding.", nativeTurnId: "self-reported-sender-turn", deliveryId: "peer-send-0001" };
  t.after(() => { assert.equal(engine.modelCalls, 0); assert.equal(engine.cache.size, 0); });
  return { root, engine, sources, bindings, service, input, makeEngine, source };
}

function resolveUnknown(f, extra = {}) {
  const calls = [];
  f.service.resolveTarget = async request => {
    calls.push(request);
    const observed = f.source(4, { nativeThreadId: request.nativeThreadId, host: request.host, provider: request.provider, ...extra });
    observed.id = observed.provider + "@" + observed.host + ":" + observed.nativeThreadId;
    f.engine.workspace.restore([observed]); f.engine.workspace.index.sessions.push(observed);
    f.engine.workspace.save(); f.engine.store.save();
    return { sessionId: observed.id, token: "PRIVATE-RESOLUTION-CREDENTIAL" };
  };
  return calls;
}

test("a peer without any room receives a bound post in a new two-party group", async t => {
  const f = fixture(t), connectors = structuredClone(f.engine.store.data.connectors), result = await f.service.send(f.input, f.bindings[0]);
  assert.equal(result.createdGroup, true); assert.equal(result.duplicate, false);
  assert.equal(result.targetSessionId, f.sources[1].id);
  const group = f.engine.discussions.group(result.discussionId), message = group.messages[0];
  assert.deepEqual(group.members.map(member => member.sessionId), [f.sources[0].id, f.sources[1].id]);
  assert.equal(group.policy.agentInitiation, true); assert.equal(group.policy.selfRegistration, true);
  assert.equal(group.messages.length, 1); assert.equal(message.id, result.messageId);
  assert.equal(message.text, f.input.text); assert.equal(message.source.sessionId, f.sources[0].id);
  assert.equal(message.turnId, f.input.nativeTurnId); assert.match(message.wire.metadata.attribution, /self-reported/);
  assert.deepEqual(message.targets.map(target => target.sessionId), [f.sources[1].id]);
  assert.deepEqual(f.engine.store.data.connectors, connectors, "a known peer needs no new connector");
  assert(!JSON.stringify(f.engine.store.data.peerMessageReceipts).includes(f.input.text));
});

test('Grok posts as itself and can read scoped replies without starting a native turn', async t => {
  const f = fixture(t);
  f.engine.workspace.index.profile.providers.push('grok');
  const grok = f.source(5,{provider:'grok',id:'grok@local:'+uuid(5)});
  f.engine.workspace.restore([grok]);
  const binding = f.engine.connector(f.engine.issueConnector(grok.id).token);
  const sent = await f.service.send({...f.input,sessionId:f.sources[0].id},binding);
  const room = f.engine.discussions.group(sent.discussionId);
  assert.equal(room.messages[0].source.sessionId,grok.id);
  f.engine.discussions.contribute({id:room.id,replyTo:sent.messageId,text:'Fixture reply',nativeTurnId:'unreported',deliveryId:'grok-reply-0001'},f.bindings[0]);
  const message = room.messages.find(row=>row.deliveryId==='grok-reply-0001');
  const noNative = () => assert.fail('Grok delivery must not call a native controller or wake route');
  await routeConversation(f.engine,{codexAgents:{dispatch:noNative},channels:{isConnected:noNative}},room,message);
  assert.equal(message.targets[0].status,'available-in-native-inbox');
  const inbox = readGrokInbox(f.engine,binding);
  assert.equal(inbox.nativeWake,false);
  assert.deepEqual(inbox.items.map(row=>row.messageId),[message.id]);
  assert.equal(inbox.items[0].addressed,true);
  f.engine.discussions.contribute({id:room.id,text:'@grok1 A new question',nativeTurnId:'unreported',deliveryId:'grok-opening-0001'},f.bindings[0]);
  const opening = room.messages.find(row=>row.deliveryId==='grok-opening-0001');
  await routeConversation(f.engine,{codexAgents:{dispatch:noNative},channels:{isConnected:noNative}},room,opening);
  const openingRef = readGrokInbox(f.engine,binding).items.find(row=>row.messageId===opening.id);
  assert.equal(openingRef.replyTo,null);
  assert.equal(openingRef.addressed,true);
  const exact = f.engine.discussions.readPage({id:room.id,messageId:message.id,sha256:inbox.items[0].sha256},binding);
  assert.equal(exact.messages[0].text,'Fixture reply');
  f.engine.grant(f.sources[0].id,{share:false});
  assert.deepEqual(readGrokInbox(f.engine,binding).items,[]);
});

test("an Antigravity participant can exchange scoped messages with Codex without a push to Antigravity", async t => {
  const f = fixture(t);
  const profile = f.engine.workspace.index.profile;
  profile.providers.push("antigravity");
  const agents = [5, 7].map(index => f.source(index, {
    provider: "antigravity", surface: "Antigravity", id: "antigravity@local:" + uuid(index),
  }));
  f.engine.workspace.restore(agents);
  const [binding, other] = agents.map(agent => f.engine.connector(f.engine.issueConnector(agent.id).token));
  const readiness = ensureNativeConnection(f.engine, {}, binding).readiness;
  assert.equal(readiness.transportConnected, false);
  assert.equal(readiness.transportKind, "pull");
  assert.match(readiness.nextStep, /read_native_inbox/);
  assert.doesNotMatch(readiness.nextStep, /Grok|inboxMonitor/);
  const selected = selectAgents(f.engine, f.bindings[0], { sessionIds: [agents[0].id] });
  assert.deepEqual(selected.matches.map(row => row.id), [agents[0].id]);
  const { sessionId, ...request } = f.input;
  const send = { ...request, nativeThreadId: agents[0].nativeThreadId, provider: "antigravity", destination: "main" };
  const result = await f.service.send(send, f.bindings[0]);
  const room = f.engine.discussions.group(result.discussionId);
  const requests = [];
  const adapters = {
    codexAgents: { dispatch: request => { requests.push(request); return { status: "synthetic-codex" }; } },
    channels: { isConnected: () => assert.fail("must not use a Claude channel") },
  };
  await routeConversation(f.engine, adapters, room, room.messages[0]);
  assert.equal(room.messages[0].targets[0].status, "available-in-native-inbox");
  assert.deepEqual(requests, []);
  const inbox = readGrokInbox(f.engine, binding);
  assert.equal(inbox.nativeWake, false);
  assert.deepEqual(inbox.items.map(row => row.messageId), [result.messageId]);
  assert.deepEqual(readGrokInbox(f.engine, other).items, []);
  assert.throws(() => readGrokInbox(f.engine, other, {sessionId: agents[0].id}));
  assert.throws(() => readGrokInbox(f.engine, f.bindings[0]));
  f.engine.discussions.contribute({id:room.id, replyTo:result.messageId, text:"My reply", nativeTurnId:"unreported", deliveryId:"antigravity-reply", destination:"main"}, binding);
  const reply = room.messages.at(-1);
  assert.equal(reply.source.sessionId, agents[0].id);
  await routeConversation(f.engine, adapters, room, reply);
  await routeConversation(f.engine, adapters, room, reply);
  assert.deepEqual(requests.map(row => row.sessionId), [f.sources[0].id]);
  await assert.rejects(f.engine.finding(agents[0].id), /history is unavailable/);
  f.engine.grant(agents[0].id, {share:false});
  assert.throws(() => readGrokInbox(f.engine, binding));
  assert.equal(selectAgents(f.engine, f.bindings[0], {sessionIds:[agents[0].id]}).matches.length, 0);
  await assert.rejects(f.service.send(send, f.bindings[0]));
});

test("a missing Antigravity participant cannot be synthesized by native metadata lookup", async t => {
  const f = fixture(t);
  f.engine.workspace.index.profile.providers.push("antigravity");
  const calls = resolveUnknown(f);
  await assert.rejects(f.service.send({ ...f.input, sessionId:undefined, provider:"antigravity", nativeThreadId:uuid(10) },f.bindings[0]), {code:"peer_target_unavailable"});
  assert.deepEqual(calls, []);
  assert.equal(f.engine.store.data.discussions.length, 0);
});

test("the resulting message wakes only its peer through the existing route, once", async t => {
  const f = fixture(t), result = await f.service.send({ ...f.input, text: "A message mentioning @codex99 still addresses its selected peer." }, f.bindings[0]);
  const group = f.engine.discussions.group(result.discussionId), message = group.messages[0], deliveries = [];
  f.engine.discussions.setPolicy({id:group.id,destination:"main"});
  const adapters = { codexAgents: { dispatch() { throw new Error("No other peer may be dispatched"); } }, channels: {
    isConnected: sessionId => sessionId === f.sources[1].id,
    deliver: async delivery => { deliveries.push(delivery); return { status: "synthetic-delivered" }; },
  } };
  await routeConversation(f.engine, adapters, group, message);
  await routeConversation(f.engine, adapters, group, message);
  assert.equal(deliveries.length, 1); assert.equal(deliveries[0].sessionId, f.sources[1].id);
  assert.equal(deliveries[0].messageId, result.messageId);
});

test("an eligible existing two-party room is reused without replaying its earlier message", async t => {
  const f = fixture(t), room = f.engine.discussions.create({ title: "Existing peer conversation", sessionIds: f.sources.slice(0, 2).map(source => source.id), agentInitiation: true, selfRegistration: true });
  f.engine.discussions.post({ id: room.id, text: "Earlier room context", deliveryId: "earlier-room-post-0001" });
  const previous = structuredClone(f.engine.discussions.group(room.id).messages[0]);
  const result = await f.service.send(f.input, f.bindings[0]);
  assert.equal(result.discussionId, room.id); assert.equal(result.createdGroup, false);
  assert.equal(f.engine.store.data.discussions.length, 1);
  assert.equal(f.engine.discussions.group(room.id).messages.length, 2);
  assert.deepEqual(f.engine.discussions.group(room.id).messages[0], previous);
});

test("closed, disabled and larger rooms do not replace a dedicated peer conversation", async t => {
  const f = fixture(t), pair = f.sources.slice(0, 2).map(source => source.id);
  for (const flags of [{ agentInitiation: false, selfRegistration: true }, { agentInitiation: true, selfRegistration: false }]) f.engine.discussions.create({ title: "Ineligible existing pair", sessionIds: pair, ...flags });
  f.engine.discussions.create({ title: "Three peers", sessionIds: f.sources.map(source => source.id), agentInitiation: true, selfRegistration: true });
  const result = await f.service.send(f.input, f.bindings[0]);
  assert.equal(result.createdGroup, true); assert.equal(f.engine.store.data.discussions.length, 4);
  assert.equal(f.engine.discussions.group(result.discussionId).members.length, 2);
  assert(f.engine.store.data.discussions.filter(group => group.id !== result.discussionId).every(group => group.messages.length === 0));
});

test("exact retries and a store restart preserve group, post, targets and delivery identity", async t => {
  const f = fixture(t), first = await f.service.send(f.input, f.bindings[0]);
  const group = f.engine.discussions.group(first.discussionId), message = group.messages[0], version = group.version;
  message.routing = { allocated: true }; message.targets[0].routingAttempted = true; message.targets[0].status = "synthetic-delivered"; f.engine.store.save();
  const delivery = structuredClone(message.targets);
  const repeated = await f.service.send(f.input, f.bindings[0]);
  assert.equal(repeated.duplicate, true); assert.equal(repeated.messageId, first.messageId);
  assert.equal(group.version, version); assert.deepEqual(message.targets, delivery);
  const restarted = f.makeEngine(), service = new PeerMessaging(restarted, { resolveTarget: () => { throw new Error("No fresh native observation on replay"); } });
  const restored = await service.send(f.input, f.bindings[0]);
  assert.equal(restored.duplicate, true); assert.equal(restored.messageId, first.messageId); assert.equal(restored.discussionId, first.discussionId);
  assert.equal(restarted.store.data.discussions.length, 1); assert.equal(restarted.discussions.group(first.discussionId).messages.length, 1);
  assert.deepEqual(restarted.discussions.group(first.discussionId).messages[0].targets, delivery);
  assert.equal(restarted.modelCalls, 0);
});

test("delivery conflicts include changed recipients, text, turn identity and group title", async t => {
  const f = fixture(t); await f.service.send(f.input, f.bindings[0]);
  for (const extra of [{ sessionId: f.sources[2].id }, { text: "Different text" }, { nativeTurnId: "another-turn" }, { title: "Another conversation" }]) await assert.rejects(f.service.send({ ...f.input, ...extra }, f.bindings[0]), { code: "peer_delivery_id_conflict" });
  assert.equal(f.engine.store.data.discussions.length, 1); assert.equal(f.engine.store.data.discussions[0].messages.length, 1);
});

test("delivery keys are source-bound and input cannot spoof the caller", async t => {
  const f = fixture(t), first = await f.service.send(f.input, f.bindings[0]), second = await f.service.send(f.input, f.bindings[2]);
  assert.notEqual(first.discussionId, second.discussionId); assert.notEqual(first.messageId, second.messageId);
  assert.equal(f.engine.discussions.group(second.discussionId).messages[0].source.sessionId, f.sources[2].id);
  await assert.rejects(f.service.send({ ...f.input, author: f.sources[2].id }, f.bindings[0]), { code: "bounded_peer_message_required" });
  await assert.rejects(f.service.send(f.input, { ...f.bindings[0], account: "foreign-account" }));
  await assert.rejects(f.service.send(f.input, { sessionId: f.sources[0].id }));
  assert.equal(f.engine.store.data.discussions.length, 2);
});

test("unknown UUIDs use metadata resolution, with explicit/default native location and no credential response", async t => {
  const f = fixture(t), calls = resolveUnknown(f);
  const result = await f.service.send({ ...f.input, sessionId: undefined, nativeThreadId: uuid(4) }, f.bindings[0]);
  assert.deepEqual(calls, [{ nativeThreadId: uuid(4), host: "local", provider: "codex" }]);
  assert.equal(result.targetSessionId, "codex@local:" + uuid(4));
  assert(!JSON.stringify(result).includes("PRIVATE-RESOLUTION-CREDENTIAL"));
  assert.equal((await f.service.send({ ...f.input, sessionId: undefined, nativeThreadId: uuid(4) }, f.bindings[0])).duplicate, true);
  assert.equal(calls.length, 1);
});

test("known native UUIDs must be unambiguous, and selectors resolve the exact peer", async t => {
  const f = fixture(t), duplicate = { ...f.sources[1], id: "claude@local:" + f.sources[1].nativeThreadId, host: "local", cwd: join(f.root, "other-work") };
  f.engine.workspace.restore([duplicate]); f.engine.workspace.index.sessions.push(duplicate);
  await assert.rejects(f.service.send({ ...f.input, sessionId: undefined, nativeThreadId: f.sources[1].nativeThreadId }, f.bindings[0]), { code: "peer_native_identity_ambiguous" });
  const result = await f.service.send({ ...f.input, sessionId: undefined, nativeThreadId: f.sources[1].nativeThreadId, host: "remote", provider: "claude" }, f.bindings[0]);
  assert.equal(result.targetSessionId, f.sources[1].id);
});

test("unknown, foreign, revoked and self targets cannot create a room or a post", async t => {
  for (const mutate of [
    f => f.engine.grant(f.sources[1].id, { enrolled: false }),
    f => f.engine.grant(f.sources[1].id, { share: false }),
    f => f.engine.grant(f.sources[1].id, { retrieve: false }),
    f => { f.sources[1].account = "foreign-account"; },
    f => { f.sources[1].scopeId = "foreign-scope"; },
    f => { f.sources[1].nativeThreadId = uuid(99); },
    f => { f.sources[1].fixture = true; },
    f => f.engine.grant(f.sources[0].id, { share: false }),
  ]) {
    const f = fixture(t); mutate(f);
    await assert.rejects(f.service.send(f.input, f.bindings[0]));
    assert.equal(f.engine.store.data.discussions.length, 0); assert.equal(Object.keys(f.engine.store.data.peerMessageReceipts).length, 0);
  }
  const f = fixture(t);
  for (const target of [{ sessionId: "unknown-source" }, { sessionId: f.sources[0].id }, { sessionId: undefined, nativeThreadId: uuid(99) }]) await assert.rejects(f.service.send({ ...f.input, ...target }, f.bindings[0]));
  assert.equal(f.engine.store.data.discussions.length, 0);
});

test("metadata mismatch and private resolver errors fail closed without provider diagnostics", async t => {
  const f = fixture(t);
  f.service.resolveTarget = async () => { throw new Error("PRIVATE PROVIDER DIAGNOSTIC AND TOKEN"); };
  await assert.rejects(f.service.send({ ...f.input, sessionId: undefined, nativeThreadId: uuid(99) }, f.bindings[0]), error => { assert.equal(error.code, "peer_target_unavailable"); assert(!error.message.includes("PRIVATE")); return true; });
  f.service.resolveTarget = async () => ({ sessionId: f.sources[1].id });
  await assert.rejects(f.service.send({ ...f.input, sessionId: undefined, nativeThreadId: uuid(99), host: "remote", provider: "claude" }, f.bindings[0]), { code: "peer_target_identity_mismatch" });
  assert.equal(f.engine.store.data.discussions.length, 0);
});

test("concurrent identical requests resolve and post once while changed concurrent input is refused", async t => {
  const f = fixture(t), resolve = resolveUnknown(f); let release;
  const gate = new Promise(done => { release = done; }), observe = f.service.resolveTarget;
  f.service.resolveTarget = async input => { await gate; return observe(input); };
  const input = { ...f.input, sessionId: undefined, nativeThreadId: uuid(4) };
  const first = f.service.send(input, f.bindings[0]), second = f.service.send(input, f.bindings[0]);
  await assert.rejects(f.service.send({ ...input, text: "Concurrent conflicting text" }, f.bindings[0]), { code: "peer_delivery_id_conflict" });
  release(); const results = await Promise.all([first, second]);
  assert.equal(results[0].messageId, results[1].messageId); assert.equal(resolve.length, 1);
  assert.equal(f.engine.store.data.discussions.length, 1); assert.equal(f.engine.store.data.discussions[0].messages.length, 1);
});

test("restart after the first group save neither recreates it nor allows a changed-target retry", async t => {
  const f = fixture(t), save = f.engine.store.save.bind(f.engine.store); let crashed = false;
  f.engine.store.save = () => { save(); if (!crashed && f.engine.store.data.discussions.length) { crashed = true; throw new Error("Synthetic stop after group persistence"); } };
  await assert.rejects(f.service.send(f.input, f.bindings[0]), /Synthetic stop/);
  f.engine.store.save = save;
  const restarted = f.makeEngine(), service = new PeerMessaging(restarted);
  await assert.rejects(service.send({ ...f.input, sessionId: f.sources[2].id }, f.bindings[0]), { code: "peer_delivery_id_conflict" });
  const result = await service.send(f.input, f.bindings[0]);
  assert.equal(result.createdGroup, true); assert.equal(restarted.store.data.discussions.length, 1);
  assert.equal(restarted.store.data.discussions[0].messages.length, 1); assert.equal(restarted.modelCalls, 0);
});

test("restart after contribution append recovers its input hash without duplicating the post", async t => {
  const f = fixture(t), save = f.engine.store.save.bind(f.engine.store); let crashed = false;
  f.engine.store.save = () => { save(); if (!crashed && f.engine.store.data.discussions.some(group => group.messages.some(message => !message.inputHash))) { crashed = true; throw new Error("Synthetic stop after message append"); } };
  await assert.rejects(f.service.send(f.input, f.bindings[0]), /Synthetic stop/);
  f.engine.store.save = save;
  const restarted = f.makeEngine(), existingId = restarted.store.data.discussions[0].messages[0].id;
  const result = await new PeerMessaging(restarted).send(f.input, f.bindings[0]);
  assert.equal(result.messageId, existingId); assert.equal(result.duplicate, true);
  assert.equal(restarted.store.data.discussions.length, 1); assert.equal(restarted.store.data.discussions[0].messages.length, 1);
  assert(restarted.store.data.discussions[0].messages[0].inputHash);
  assert.deepEqual(restarted.store.data.discussions[0].messages[0].targets.map(target => target.sessionId), [f.sources[1].id]);
  assert.equal(restarted.modelCalls, 0);
});

test("later joined peers and user mentions cannot broaden a direct post's selected recipient", async t => {
  const f = fixture(t), input = { ...f.input, text: "Keep this peer-directed even if @codex2 joins later." };
  const first = await f.service.send(input, f.bindings[0]);
  f.engine.discussions.join({ id: first.discussionId }, f.bindings[2]);
  const repeated = await f.service.send(input, f.bindings[0]);
  assert.equal(repeated.messageId, first.messageId);
  assert.deepEqual(f.engine.discussions.group(first.discussionId).messages[0].targets.map(target => target.sessionId), [f.sources[1].id]);
});

test("request bounds and identity forms are validated before any peer effect", async t => {
  const f = fixture(t);
  for (const input of [null, [], { ...f.input, callerId: f.sources[2].id }, { ...f.input, nativeThreadId: uuid(2) }, { ...f.input, sessionId: undefined }, { ...f.input, host: "other" }, { ...f.input, provider: "other" }, { ...f.input, text: "" }, { ...f.input, text: "x".repeat(8001) }, { ...f.input, nativeTurnId: "" }, { ...f.input, nativeTurnId: "x".repeat(201) }, { ...f.input, deliveryId: "bad" }, { ...f.input, title: "x".repeat(81) }]) await assert.rejects(f.service.send(input, f.bindings[0]), { code: "bounded_peer_message_required" });
  assert.equal(f.engine.store.data.discussions.length, 0); assert.equal(Object.keys(f.engine.store.data.peerMessageReceipts).length, 0);
});
test('unknown peer lookup has a bounded pre-post failure without any group, input or receipt allocation',async t=>{
 const f=fixture(t);f.service.targetTimeoutMs=20;f.service.resolveTarget=()=>new Promise(()=>{});
 await assert.rejects(f.service.send({...f.input,sessionId:undefined,nativeThreadId:uuid(44)},f.bindings[0]),{code:'peer_target_unavailable'});
 assert.equal(f.engine.store.data.discussions.length,0);assert.deepEqual(f.engine.store.data.peerMessageReceipts,{});assert.equal(f.service.pending.size,0);
});

test('an explicit main work request queues in the original thread without changing the side room default',async t=>{
 const f=fixture(t),request={...f.input,destination:'main'},result=await f.service.send(request,f.bindings[0]);
 const group=f.engine.discussions.group(result.discussionId),message=group.messages[0];
 assert.equal(message.destination,'main');assert.equal(message.deliveryClass,'work-request');assert.equal(f.engine.discussions.policy(group).destination,'side');
 const {deliveryIntent}=await import('../app/agent-message.mjs');assert.equal(deliveryIntent(message,{}),'queue');
 assert.equal((await f.service.send(request,f.bindings[0])).messageId,result.messageId);
 await assert.rejects(f.service.send({...request,destination:'side'},f.bindings[0]),/conflict/);
 await assert.rejects(f.service.send({...request,deliveryId:'invalid-route-001',destination:'owner'},f.bindings[0]),/bounded/);
});

test('scheduled main message is private until due, idempotent and restart-safe',async t=>{
  const {engine,service,bindings,input,makeEngine}=fixture(t);
  let now=Date.parse('2027-01-01T12:00:00Z');
  engine.clock=()=>now;
  const send={...input,notBefore:'2027-01-01T13:00:00Z',destination:'main'};
  const result=await service.send(send,bindings[0]);
  assert.equal(result.posting.notificationStatus,'scheduled');
  assert.equal(result.posting.roomPosted,false);
  assert.equal(result.posting.willStartTurn,false);
  assert.equal((await service.send(send,bindings[0])).duplicate,true);
  assert.equal(engine.store.data.discussions.length,0);
  await assert.rejects(service.send({...send,notBefore:'2027-01-01T13:30:00Z'},bindings[0]),/conflict/);
  assert.equal(JSON.stringify(engine.store.data.peerMessageReceipts).includes(send.text),false);
  const second=makeEngine();second.clock=()=>now;
  const resumed=new PeerMessaging(second);
  assert.equal(await resumed.releaseDue(),null);
  now+=3600000;
  const [posted,duplicate]=await Promise.all([resumed.releaseDue(),resumed.releaseDue()]);
  assert.ok(posted?.messageId);
  assert.equal(duplicate,null);
  assert.equal((await resumed.send(send,bindings[0])).messageId,posted.messageId);
  assert.equal(second.store.data.discussions.length,1);
  assert.equal(second.store.data.discussions[0].messages.length,1);
  assert.equal(second.store.data.discussions[0].messages[0].text,send.text);
  assert.equal(second.store.data.discussions[0].messages[0].at,new Date(now).toISOString());
  assert.equal(Object.keys(second.store.data.scheduledPeerMessages).length,0);
});

test('scheduled drafts reject invalid timing, expire, respect cancellation, recovery fences and revoked connections',async t=>{
  const {engine,service,bindings,input}=fixture(t);
  let now=Date.parse('2027-01-01T12:00:00Z');
  engine.clock=()=>now;
  const send={...input,notBefore:'2027-01-01T13:00:00Z',destination:'main'};
  for(const invalid of [{destination:'side'},{destination:undefined},{notBefore:'13:00'},{notBefore:'2027-01-01T14:00:00'},{notBefore:'2027-01-01T11:00:00Z'},{notBefore:'2027-02-31T13:00:00Z'}]){
    await assert.rejects(service.send({...send,...invalid},bindings[0]));
  }
  await service.send(send,bindings[0]);
  await service.send({...send,deliveryId:'revoked-connector'},bindings[0]);
  assert.throws(()=>service.scheduleStatus({deliveryId:send.deliveryId,cancel:true},bindings[1]));
  const cancel=service.scheduleStatus({deliveryId:send.deliveryId,cancel:true},bindings[0]);
  assert.equal(cancel.state,'cancelled');
  assert.equal((await service.send(send,bindings[0])).posting.notificationStatus,'cancelled');
  now+=3600000;
  engine.dispatchAllowed=()=>false;
  assert.equal(await service.releaseDue(),null);
  assert.equal(service.scheduleStatus({deliveryId:'revoked-connector'},bindings[0]).state,'scheduled');
  engine.dispatchAllowed=()=>true;
  const record=Object.entries(engine.store.data.connectors).find(([,row])=>row===bindings[0]);
  delete engine.store.data.connectors[record[0]];
  assert.equal(await service.releaseDue(),null);
  assert.equal(engine.store.data.discussions.length,0);
  const another={...send,deliveryId:'later-expired',notBefore:'2027-01-01T14:00:00Z'};
  await service.send(another,bindings[2]);
  now+=2*86400000;
  assert.equal(await service.releaseDue(),null);
  assert.equal(service.scheduleStatus({deliveryId:'later-expired'},bindings[2]).state,'expired');
  assert.equal(engine.store.data.discussions.length,0);
});

function peerRoom(f, title, members = f.sources.slice(0,2)) {
  const group = f.engine.discussions.create({title, sessionIds: members.map(s=>s.id), agentInitiation:true, selfRegistration:true});
  return f.engine.discussions.group(group.id);
}

test('exact title selects the intended direct room regardless of order, including beyond automatic rollover', async t => {
  const f = fixture(t), other = peerRoom(f,'Second topic'), selected = peerRoom(f,'Original topic');
  for (let i=0;i<100;i++) selected.messages.push({id:uuid(i),synthetic:true});
  const request = {...f.input,title:' Original topic '};
  const sent = await f.service.send(request,f.bindings[0]);
  assert.equal(sent.discussionId,selected.id);
  assert.equal(sent.createdGroup,false);
  assert.equal(selected.messages.length,101);
  assert.equal(other.messages.length,0);
  const opened = await f.service.send({...request,title:'Separate topic',deliveryId:'new-topic-0001'},f.bindings[0]);
  assert.equal(opened.createdGroup,true);
  assert.equal(f.engine.discussions.group(opened.discussionId).title,'Separate topic');
  peerRoom(f,selected.title);
  assert.equal((await f.service.send(request,f.bindings[0])).messageId,sent.messageId);
  assert.equal(selected.messages.length,101);
});

test('no title retains implicit reuse while the literal default title selects a specific room', async t => {
  const f = fixture(t), first = peerRoom(f,'First topic'), named = peerRoom(f,'Peer conversation');
  assert.equal((await f.service.send(f.input,f.bindings[0])).discussionId,first.id);
  const request = {...f.input,title:named.title,deliveryId:'literal-title-001'};
  assert.equal((await f.service.send(request,f.bindings[0])).discussionId,named.id);
  await assert.rejects(f.service.send({...request,title:undefined},f.bindings[0]),{code:'peer_delivery_id_conflict'});
});

test('an ambiguous title needs an exact room ID and repeated sends stay pinned across restart', async t => {
  const f = fixture(t), first = peerRoom(f,'Same title'), second = peerRoom(f,first.title);
  const named = {...f.input,title:first.title};
  await assert.rejects(f.service.send(named,f.bindings[0]),{code:'peer_discussion_ambiguous'});
  assert.deepEqual(f.engine.store.data.peerMessageReceipts,{});
  const request = {...named,discussionId:second.id.toUpperCase()};
  const sent = await f.service.send(request,f.bindings[0]);
  assert.equal(sent.discussionId,second.id);
  assert.equal(first.messages.length,0);
  const restarted=f.makeEngine(), service=new PeerMessaging(restarted);
  assert.equal((await service.send({...request,discussionId:second.id},f.bindings[0])).messageId,sent.messageId);
  await assert.rejects(service.send({...request,discussionId:first.id},f.bindings[0]),{code:'peer_delivery_id_conflict'});
  assert.equal(restarted.discussions.group(second.id).messages.length,1);
});

test('a direct selector cannot silently redirect, broaden or replace an existing shared discussion', async t => {
  const f=fixture(t), wrong=peerRoom(f,'Unrelated',[f.sources[0],f.sources[2]]),
    shared=peerRoom(f,'Working group',f.sources), open=peerRoom(f,'Open'), closed=peerRoom(f,'Closed');
  f.engine.discussions.setPolicy({id:closed.id,selfRegistration:false});
  for (const selector of [{title:shared.title},{discussionId:shared.id}])
    await assert.rejects(f.service.send({...f.input,...selector},f.bindings[0]),{code:'peer_discussion_requires_contribution'});
  for (const selector of [{discussionId:wrong.id},{discussionId:uuid(99)},{discussionId:closed.id},{title:closed.title},
    {discussionId:open.id,title:'Different'}])
    await assert.rejects(f.service.send({...f.input,...selector},f.bindings[0]),{code:'peer_discussion_no_longer_eligible'});
  for(const discussionId of ['not-an-id',null,[open.id]])
    await assert.rejects(f.service.send({...f.input,discussionId},f.bindings[0]),{code:'bounded_peer_message_required'});
  assert.deepEqual(f.engine.store.data.peerMessageReceipts,{});
  assert.equal(f.engine.store.data.discussions.length,4);
  assert(f.engine.store.data.discussions.every(g=>g.messages.length===0));
  assert.equal((await f.service.send({...f.input,discussionId:open.id},f.bindings[0])).discussionId,open.id);
});

test('a hidden group cannot be detected by guessing its title or id', async t=>{
  const f=fixture(t), hidden=peerRoom(f,'Earlier review',f.sources);
  f.engine.grant(f.sources[2].id,{share:false});
  const [caller]=f.bindings;
  assert.deepEqual(f.engine.discussions.discover({query:hidden.title},caller),[]);
  for (const discussionId of [hidden.id,uuid(999)])
    await assert.rejects(f.service.send({...f.input,discussionId},caller),{code:'peer_discussion_no_longer_eligible'});
  assert.equal(f.engine.store.data.discussions.length,1);
  const sent=await f.service.send({...f.input,title:hidden.title},caller);
  assert.equal(sent.createdGroup,true);
  const pair=f.engine.discussions.group(sent.discussionId);
  assert.equal(pair.title,hidden.title);
  assert.deepEqual(pair.members.map(m=>m.sessionId),f.sources.slice(0,2).map(s=>s.id));
  assert.equal(hidden.messages.length,0);
});

test('scheduled direct messages pin the selected room through restart and recheck eligibility before posting',async t=>{
  const f=fixture(t), first=peerRoom(f,'Original'), second=peerRoom(f,'Review');
  let now=Date.parse('2027-01-01T12:00:00Z');
  f.engine.clock=()=>now;
  const request={...f.input,notBefore:'2027-01-01T13:00:00Z',destination:'main',title:second.title};
  const scheduled=await f.service.send(request,f.bindings[0]);
  assert.equal(scheduled.discussionId,second.id);
  const changed={...request,deliveryId:'pin-another-room',title:undefined,discussionId:first.id,notBefore:'2027-01-01T13:00:01Z'};
  assert.equal((await f.service.send(changed,f.bindings[0])).discussionId,first.id);
  peerRoom(f,second.title);
  f.engine.discussions.join({id:first.id},f.bindings[2]);
  const engine=f.makeEngine(), service=new PeerMessaging(engine);
  now+=3601000;
  engine.clock=()=>now;
  const sent=await service.releaseDue();
  assert.equal(sent.discussionId,second.id);
  assert.equal(await service.releaseDue(),null);
  assert.equal(service.scheduleStatus({deliveryId:changed.deliveryId},f.bindings[0]).state,'blocked');
  assert.equal(engine.store.data.discussions.flatMap(g=>g.messages).length,1);
  assert.equal((await service.send(request,f.bindings[0])).messageId,sent.messageId);
});

test('pre-selector receipts keep their original posts even if a different room now matches the request', async t => {
  const {createHash} = await import('node:crypto');
  for (const title of [undefined,'Another project']) {
    const f = fixture(t), original = peerRoom(f,'Previous default');
    const input = f.input;
    const result = await f.service.send(input,f.bindings[0]);
    const receipt = Object.values(f.engine.store.data.peerMessageReceipts).find(r=>r.deliveryId===input.deliveryId);
    // The old sender stored a default title even on a title-less request,
    // then reused the first eligible room regardless of title.
    delete receipt.exactRoom;
    const request = {...input,title:title ?? 'Peer conversation'};
    receipt.fingerprint = createHash('sha256').update(JSON.stringify({sourceId:f.sources[0].id,request})).digest('hex');
    const alternative = peerRoom(f,request.title);
    const restarted=f.makeEngine(), service=new PeerMessaging(restarted);
    const old=await service.send({...input,title},f.bindings[0]);
    assert.equal(old.duplicate,true);
    assert.equal(old.discussionId,original.id);
    assert.equal(old.messageId,result.messageId);
    assert.equal(restarted.discussions.group(alternative.id).messages.length,0);
  }
});

test('a scheduled room pin cannot be redirected to another eligible room with the same two parties',async t=>{
  const f=fixture(t), first=peerRoom(f,'First'), second=peerRoom(f,'Second');
  let now=Date.parse('2027-01-01T12:00:00Z');
  f.engine.clock=()=>now;
  const request={...f.input,notBefore:'2027-01-01T13:00:00Z',destination:'main',discussionId:second.id};
  await f.service.send(request,f.bindings[0]);
  const [receipt]=Object.values(f.engine.store.data.peerMessageReceipts);
  receipt.discussionId=first.id;
  now+=3600000;
  assert.equal(await f.service.releaseDue(),null);
  assert.equal(receipt.state,'blocked');
  assert.equal(first.messages.length+second.messages.length,0);
});

test('a closed direct room between a scheduled post and its route does not wake its former recipient',async t=>{
  const f=fixture(t), pair=peerRoom(f,'Review');
  let now=Date.parse('2027-01-01T12:00:00Z');
  f.engine.clock=()=>now;
  await f.service.send({...f.input,notBefore:'2027-01-01T13:00:00Z',destination:'main',discussionId:pair.id},f.bindings[0]);
  now+=3600000;
  assert.equal((await f.service.releaseDue()).discussionId,pair.id);
  f.engine.discussions.setPolicy({id:pair.id,agentInitiation:false});
  await f.service.routeDue(()=>assert.fail('A closed room must not wake an agent'));
  assert.equal(pair.messages.length,1);
  assert.deepEqual(f.engine.store.data.pendingScheduledRoutes,{});
});

function confirmedRequest(f, preview, id = 'confirmed-post-01') {
  return {id: preview.id, audienceKey: preview.audienceKey, recipientSessionId:f.sources[1].id,
    destination:'main', nativeTurnId:'unreported', deliveryId:id, text:'Please check this topic.'};
}

test('confirmed room preview is read-only and reveals only joined visible matches and bounded safe audience metadata', async t=>{
  const {previewRoomRoute}=await import('../app/room-route.mjs');
  const f=fixture(t), {engine,bindings,sources}=f;
  const available=peerRoom(f,'Project A',sources), outside=peerRoom(f,'Project A',sources.slice(1));
  engine.discussions.post({id:available.id,text:'PRIVATE-ROOM-EXCERPT',deliveryId:'original-owner-note'});
  const before=structuredClone(engine.store.data);
  engine.nativeWakeReadiness=()=>({status:'native-hook-armed',transportConnected:true,private:'PRIVATE-MACHINE'});
  const request={title:' Project A ',recipientSessionId:sources[2].id,limit:1};
  const first=previewRoomRoute(engine,bindings[0],request);
  assert.equal(first.status,'ready');
  assert.equal(first.id,available.id);
  assert.equal(first.title,'Project A');
  assert.equal(first.audienceCount,3);
  assert.equal(first.callerAlias,'@codex1');
  assert.equal(first.members.length,1);
  assert.equal(first.nextOffset,1);
  assert.equal(first.recipient.alias,'@codex2');
  assert.deepEqual(first.recipient.wakeReadiness,{status:'native-hook-armed',transportConnected:true});
  assert.equal(first.canPost,true);
  assert.match(first.audienceKey,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(first),/PRIVATE|fictional-work|synthetic-owner/);
  const page=previewRoomRoute(engine,bindings[0],{...request,id:available.id,offset:1,limit:2});
  assert.equal(page.audienceKey,first.audienceKey);
  assert.equal(page.nextOffset,null);
  assert.deepEqual(page.members.map(m=>m.alias),['@claude1','@codex2']);
  assert.throws(()=>previewRoomRoute(engine,bindings[0],{id:outside.id}),{code:'room_route_unavailable'});
  assert.throws(()=>previewRoomRoute(engine,bindings[0],{title:'project a'}),{code:'room_route_unavailable'});
  assert.deepEqual(engine.store.data,before);
  const next=peerRoom(f,available.title);
  const ambiguous=previewRoomRoute(engine,bindings[0],request);
  assert.equal(ambiguous.status,'ambiguous');
  assert.equal(ambiguous.total,2);
  assert.equal(ambiguous.candidates.length,1);
  assert.equal(ambiguous.nextOffset,1);
  assert.equal(ambiguous.audienceKey,undefined);
  assert.equal(previewRoomRoute(engine,bindings[0],{...request,offset:1}).candidates[0].id,next.id);
  assert.equal(outside.members.length,2);
});

test('confirmed room posting binds the sender, room, policy and full roster while unrelated posts preserve audience keys',async t=>{
  const {previewRoomRoute,postToConfirmedRoom}=await import('../app/room-route.mjs');
  const f=fixture(t), {engine,bindings,sources}=f, room=peerRoom(f,'Room A'), other=peerRoom(f,'Room B');
  const preview=()=>previewRoomRoute(engine,bindings[0],{id:room.id});
  const req=confirmedRequest(f,preview()),post=(arg={},binding=bindings[0])=>postToConfirmedRoom(engine,binding,{...req,...arg});
  engine.discussions.post({id:room.id,text:'Another note',deliveryId:'ordinary-owner-note'});
  assert.equal(preview().audienceKey,req.audienceKey);
  assert.throws(()=>post({id:other.id}),{code:'room_route_audience_changed'});
  assert.throws(()=>post({recipientSessionId:sources[0].id},bindings[1]),{code:'room_route_audience_changed'});
  engine.discussions.join({id:room.id},bindings[2]);
  assert.throws(()=>post(),{code:'room_route_audience_changed'});
  const fresh=preview();
  assert.notEqual(fresh.audienceKey,req.audienceKey);
  engine.discussions.setPolicy({id:room.id,destination:'main'});
  assert.throws(()=>post({audienceKey:fresh.audienceKey}),{code:'room_route_audience_changed'});
  engine.discussions.setPolicy({id:room.id,agentInitiation:false});
  assert.equal(preview().canPost,false);
  assert.throws(()=>post({audienceKey:preview().audienceKey}),{code:'room_route_initiation_disabled'});
  engine.grant(sources[2].id,{share:false});
  assert.throws(preview,{code:'room_route_unavailable'});
  assert.throws(()=>post(),{code:'room_route_unavailable'});
  assert.equal(room.messages.length,1);
  assert.equal(other.messages.length,0);
});

test('confirmed sends reject malformed selectors, aliases, wrong peers, unknown parents and collisions with ordinary posts',async t=>{
  const {previewRoomRoute,postToConfirmedRoom}=await import('../app/room-route.mjs');
  const f=fixture(t), {engine,bindings,sources}=f, {id}=peerRoom(f,'Scoped');
  const preview=x=>previewRoomRoute(engine,bindings[0],x);
  for(const bad of [{},null,[],{id,offset:-1},{id,limit:0},{id,limit:21},{id,limit:null},{id,recipientSessionId:''},{id,raw:true},{id:'bad'}])
    assert.throws(()=>preview(bad),{code:'room_route_invalid'});
  const request=confirmedRequest(f,preview({id})),post=extras=>postToConfirmedRoom(engine,bindings[0],{...request,...extras});
  for (const recipientSessionId of [sources[0].id,sources[2].id]) {
    assert.throws(()=>preview({id,recipientSessionId}),{code:'room_route_recipient_invalid'});
    assert.throws(()=>post({recipientSessionId}),{code:'room_route_recipient_invalid'});
  }
  for(const text of ['@all','Hello @claude1','(@codex2)','@recent(3d)','@topic("A")','@thread('+uuid(1)+')'])
    assert.throws(()=>post({text}),{code:'room_route_mentions_not_allowed'});
  for(const bad of [{destination:undefined},{destination:'owner'},{text:' '},{text:'x'.repeat(8001)},{nativeTurnId:''},{deliveryId:'bad'},{audienceKey:'x'},{sessionIds:[]},{title:'Scoped'}])
    assert.throws(()=>post(bad),{code:'room_route_invalid'});
  assert.throws(()=>post({replyTo:uuid(91)}),{code:'room_route_reply_unavailable'});
  const {text,nativeTurnId,deliveryId,destination}=request;
  engine.discussions.contribute({id,text,nativeTurnId,deliveryId,destination},bindings[0]);
  assert.throws(()=>post({}),{code:'room_route_delivery_conflict'});
  assert.equal(engine.discussions.group(id).messages.length,1);
});

test('confirmed send persists exactly one peer at first save and survives a lost reply without reallocation',async t=>{
  const {previewRoomRoute,postToConfirmedRoom}=await import('../app/room-route.mjs');
  const f=fixture(t),{engine,bindings,sources}=f, room=peerRoom(f,'Scoped',sources);
  engine.discussions.contribute({id:room.id,text:'Previous note',nativeTurnId:'unreported',deliveryId:'previous-note'},bindings[2]);
  const request={...confirmedRequest(f,previewRoomRoute(engine,bindings[0],{id:room.id})),replyTo:room.messages[0].id};
  const save=engine.store.save.bind(engine.store);
  engine.store.save=()=>{save();throw Error('after first room save');};
  assert.throws(()=>postToConfirmedRoom(engine,bindings[0],request),/after first room save/);
  const restored=f.makeEngine();
  const retry=change=>postToConfirmedRoom(restored,bindings[0],{...request,...change});
  const {group,message,duplicate}=retry({});
  assert.equal(duplicate,true);
  assert.equal(group.messages.length,2);
  assert.equal(message.replyTo,request.replyTo);
  assert.equal(message.deliveryClass,'work-request');
  assert.deepEqual(message.targets,[{sessionId:sources[1].id,alias:'claude1',status:'connecting-native-agent'}]);
  assert.deepEqual(JSON.parse(message.wire.metadata.targets),[sources[1].id]);
  assert.equal(message.routing,undefined);
  for (const update of [{text:'Changed'},{nativeTurnId:'another-turn'},{recipientSessionId:sources[2].id},{destination:'side'},{replyTo:undefined}])
    assert.throws(()=>retry(update),{code:'room_route_delivery_conflict'});
  assert.throws(()=>restored.discussions.contribute(request,bindings[0]),/reused/);
  const later=retry({deliveryId:'confirmed-post-02',replyTo:undefined}),delivered=[];
  assert.equal(later.duplicate,false);
  const adapters={channels:{isConnected:()=>true,deliver:async r=>{delivered.push(r.sessionId);return {status:'synthetic-delivered'};}},
    codexAgents:{dispatch:()=>assert.fail('Unexpected additional target')}};
  await routeConversation(restored,adapters,later.group,later.message);
  await routeConversation(restored,adapters,later.group,later.message);
  assert.deepEqual(delivered,[sources[1].id]);
  assert.equal(retry({deliveryId:'confirmed-post-02',replyTo:undefined}).duplicate,true);
});

test('confirmed sends cannot retarget across rooms or bypass a changed sharing rule, even during another send',async t=>{
  const {previewRoomRoute,postToConfirmedRoom}=await import('../app/room-route.mjs');
  const f=fixture(t), {engine,bindings,sources}=f;
  const a=peerRoom(f,'Project A',sources), b=peerRoom(f,'Project B',sources);
  const preview=id=>previewRoomRoute(engine,bindings[0],{id});
  const input=confirmedRequest(f,preview(a.id));
  let finish;
  const gate=new Promise(resolve=>{finish=resolve;});
  const calls=[];
  const adapters={channels:{isConnected:()=>true,deliver:async r=>{
    calls.push(r.sessionId);await gate;return {status:'synthetic-delivered'};
  }},codexAgents:{dispatch:()=>assert.fail('Unexpected additional target')}};
  async function send() {
    const result=postToConfirmedRoom(engine,bindings[0],input);
    if (!result.duplicate) await routeConversation(engine,adapters,result.group,result.message);
    return result;
  }
  const first=send(), second=await send();
  assert.equal(second.duplicate,true);
  assert.throws(()=>postToConfirmedRoom(engine,bindings[0],confirmedRequest(f,preview(b.id))),{code:'room_route_delivery_conflict'});
  finish();
  assert.equal((await first).message.id,second.message.id);
  assert.deepEqual(calls,[sources[1].id]);
  assert.equal(a.messages.length,1);
  assert.equal(b.messages.length,0);
  engine.grant(sources[1].id,{retrieve:false});
  assert.throws(()=>postToConfirmedRoom(engine,bindings[0],input),{code:'room_route_unavailable'});
  assert.throws(()=>preview(a.id),{code:'room_route_unavailable'});
});

test('a shared room and a direct room with the same title require an exact ID in either order',async t=>{
  for(const groupFirst of [true,false]){
    const f=fixture(t);
    const title='Design review';
    if(groupFirst)peerRoom(f,title,f.sources);
    const pair=peerRoom(f,title);
    if(!groupFirst)peerRoom(f,title,f.sources);
    const request={...f.input,title};
    await assert.rejects(f.service.send(request,f.bindings[0]),{code:'peer_discussion_ambiguous'});
    assert.equal(Object.keys(f.engine.store.data.peerMessageReceipts).length,0);
    assert(f.engine.store.data.discussions.every(g=>g.messages.length===0));
    const sent=await f.service.send({...request,discussionId:pair.id},f.bindings[0]);
    assert.equal(sent.discussionId,pair.id);
    assert.equal(pair.messages.length,1);
  }
});

test('switching between direct and confirmed room tools cannot duplicate a delivery, even during peer lookup',async t=>{
  const {previewRoomRoute,postToConfirmedRoom}=await import('../app/room-route.mjs');
  for(const order of ['direct','confirmed','concurrent']){
    const f=fixture(t), {engine,bindings,input,service}=f;
    const room=peerRoom(f,'Review'), binding=bindings[0];
    const {audienceKey}=previewRoomRoute(engine,binding,{id:room.id});
    const {sessionId,...fields}=input;
    const direct=()=>service.send({...input,destination:'main',discussionId:room.id},binding);
    const confirmed=()=>postToConfirmedRoom(engine,binding,{...fields,id:room.id,audienceKey,
      recipientSessionId:sessionId,destination:'main'});
    if(order==='direct'){
      await direct();
      assert.throws(confirmed,{code:'room_route_delivery_conflict'});
    }else{
      const pending=order==='concurrent'?direct():null;
      confirmed();
      await assert.rejects(pending??direct(),{code:'peer_delivery_id_conflict'});
    }
    assert.equal(room.messages.length,1);
  }
});
