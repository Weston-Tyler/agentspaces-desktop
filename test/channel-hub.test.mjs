import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../app/store.mjs";
import { Engine } from "../app/engine.mjs";
import { FabricAdapter } from "../app/fabric.mjs";
import { ChannelHub } from "../app/channel-hub.mjs";
import { startClaudeChannel } from "../app/claude-channel.mjs";
import { EventEmitter } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "agentspaces-channel-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const engine = new Engine(new Store(root), new FabricAdapter({ stateRoot: root })); engine.loadSample();
  const ids = ["sample-codex-old", "sample-claude-new"];
  for (const id of ids) engine.grant(id, { enrolled: true, content: true, retrieve: true, share: true });
  const group = engine.discussions.create({ title: "Channel review", sessionIds: ids });
  const posted = engine.discussions.post({ id: group.id, text: "Review our permitted work", deliveryId: "owner-message-0001" });
  const binding = engine.connector(engine.issueConnector(ids[1]).token);
  const hub = new ChannelHub(engine), sent = [];
  const connection = hub.connect(binding, async data => { sent.push(data); });
  const args = { sessionId: ids[1], discussionId: group.id, messageId: posted.messages[0].id, text: "Review our permitted work", requestId: "channel-request-0001" };
  return { engine, ids, binding, hub, sent, connection, args };
}
test("channel delivery allocates durable identity before transport and reports only transport acknowledgement", async t => {
  const f = setup(t);
  f.hub.connect(f.binding, async data => {
    assert.equal(f.engine.store.data.channelReceipts[f.args.requestId].status, "dispatch-allocated"); f.sent.push(data);
  });
  const receipt = await f.hub.deliver(f.args);
  assert.equal(receipt.status, "delivered-to-native-transport");
  assert.deepEqual(f.sent[0].meta, { request_id: f.args.requestId, discussion_id: f.args.discussionId, message_id: f.args.messageId });
  assert.ok(!JSON.stringify(receipt).includes(f.args.text));
  assert.equal(f.engine.modelCalls, 0);
  assert.equal((await f.hub.deliver(f.args)).replayed, false); assert.equal(f.sent.length, 1);
  await assert.rejects(f.hub.deliver({ ...f.args, text: "Different question" }), { code: "channel_request_id_collision" });
});
test("source grants, stale boundary, membership and connector revocation are rechecked", async t => {
  const f = setup(t);
  f.engine.grant(f.ids[0], { share: false });
  await assert.rejects(f.hub.deliver(f.args)); assert.equal(f.sent.length, 0);
  f.engine.grant(f.ids[0], { share: true });
  f.engine.store.data.connectors = {};
  assert.equal(f.hub.isConnected(f.ids[1]), false);
  await assert.rejects(f.hub.deliver(f.args));
  const g = setup(t); g.engine.session(g.ids[1]).account = "changed-account";
  await assert.rejects(g.hub.deliver(g.args));
  const h = setup(t);
  const other = h.engine.discussions.create({ title: "Other membership", sessionIds: [h.ids[0]] });
  await assert.rejects(h.hub.deliver({ ...h.args, discussionId: other.id }));
  assert.equal(h.sent.length, 0);
});
test("unknown parent and never-connected native channel never create pending work", async t => {
  const f = setup(t);
  await assert.rejects(f.hub.deliver({ ...f.args, messageId: "unknown" }), { code: "channel_message_parent_unknown" });
  f.connection.close(); assert.equal(f.hub.isConnected(f.ids[1]), false);
  delete f.engine.store.data.channelTransports[f.ids[1]];
  await assert.rejects(f.hub.deliver(f.args), { code: "native_channel_not_connected" });
  assert.equal(Object.keys(f.engine.store.data.channelReceipts).length, 0);
});
test("transport failure retains uncertain receipt with no automatic reconnect or replay", async t => {
  const f = setup(t); let attempts = 0;
  f.hub.connect(f.binding, async () => { attempts++; throw new Error("transport lost"); });
  await assert.rejects(f.hub.deliver(f.args), { code: "channel_transport_delivery_uncertain", uncertainOutcome: true });
  const duplicate = await f.hub.deliver(f.args);
  assert.equal(duplicate.status, "uncertain-native-transport"); assert.equal(duplicate.replayed, false); assert.equal(attempts, 1);
});
test("restart derives prior delivery from private receipts and never replays it", async t => {
  const f = setup(t); await f.hub.deliver(f.args);
  const reopenedStore = new Store(f.engine.store.root);
  f.engine.store.data.channelReceipts = reopenedStore.data.channelReceipts;
  const restarted = new ChannelHub(f.engine); let resent = 0;
  restarted.connect(f.binding, async () => { resent++; });
  const receipt = await restarted.deliver(f.args);
  assert.equal(receipt.duplicate, true); assert.equal(receipt.replayed, false); assert.equal(resent, 0);
});
test("reply is participant-bound, request-scoped, deduplicated and ancestry-preserving", async t => {
  const f = setup(t); await f.hub.deliver(f.args);
  const args = { requestId: f.args.requestId, discussionId: f.args.discussionId, text: "Native participant contribution", deliveryId: "channel-reply-0001" };
  const response = f.hub.reply(args, f.binding);
  const message = response.discussion.messages.at(-1);
  assert.equal(message.source.sessionId, f.ids[1]); assert.equal(message.replyTo, f.args.messageId);
  assert.equal(message.turnId, "unreported"); assert.ok(response.attribution.includes("not verified"));
  assert.equal(f.hub.reply(args, f.binding).discussion.version, response.discussion.version);
  assert.throws(() => f.hub.reply({ ...args, requestId: "another-request" }, f.binding), { code: "channel_reply_request_source_mismatch" });
  f.engine.grant(f.ids[1], { share: false }); assert.throws(() => f.hub.reply(args, f.binding));
});
test("closing an old connection cannot detach its replacement", t => {
  const f = setup(t); const replacement = f.hub.connect(f.binding, () => {});
  f.connection.close(); assert.equal(f.hub.isConnected(f.ids[1]), true);
  replacement.close(); assert.equal(f.hub.isConnected(f.ids[1]), false);
});
test("MCP channel declares only channel capability, authenticates app transport and preserves scoped reply routes", async t => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const sockets = [], calls = [];
  class FakeSocket extends EventEmitter { constructor(url, options) { super(); this.url = url; this.options = options; sockets.push(this); } terminate() { this.emit("close"); } }
  const channel = await startClaudeChannel({ address: "http://127.0.0.1:12345", token: "synthetic-participant-capability", WebSocketClass: FakeSocket, transport: serverTransport,
    fetchImpl: async (url, options) => { calls.push({ url, options }); return { ok: true, json: async () => ({ accepted: true }) }; } });
  const client = new Client({ name: "native-channel-fixture", version: "1" });
  t.after(async () => { await client.close(); await channel.close(); });
  const received = [];
  client.setNotificationHandler(z.object({ method: z.literal("notifications/claude/channel"), params: z.object({ content: z.string(), meta: z.record(z.string(), z.string()) }) }), event => received.push(event));
  await client.connect(clientTransport);
  assert.match(client.getInstructions(), /next safe boundary/);
  assert.match(client.getInstructions(), /Do not interrupt/);
  const capability = client.getServerCapabilities();
  assert.deepEqual(capability.experimental, { "claude/channel": {} });
  assert.ok(!("claude/channel/permission" in capability.experimental));
  assert.equal(sockets[0].url, "ws://127.0.0.1:12345/api/native/channel");
  const list = await client.listTools(); assert.ok(list.tools.some(tool => tool.name === "reply"));
  assert.ok(list.tools.some(tool => tool.name === "reply_native_channel"));
  assert.ok(list.tools.some(tool => tool.name === "contribute_to_discussion"));
  await client.callTool({ name: "reply", arguments: { requestId: "request-0001", discussionId: "00000000-0000-4000-8000-000000000001", text: "Reply", deliveryId: "reply-0001" } });
  assert.ok(calls[0].url.endsWith("/api/native/channel/reply"));
  assert.equal(calls[0].options.headers.Authorization, "Bearer synthetic-participant-capability");
  await client.callTool({name:'reply_native_channel',arguments:{requestId:'request-0002',discussionId:'00000000-0000-4000-8000-000000000001',text:'Native alias reply',deliveryId:'reply-0002'}});
  assert.ok(calls[1].url.endsWith('/api/native/channel/reply'));
  await client.callTool({name:'contribute_to_discussion',arguments:{id:'00000000-0000-4000-8000-000000000001',text:'Scoped contribution',nativeTurnId:'unreported',deliveryId:'contribute-0001'}});
  assert.ok(calls[2].url.endsWith('/api/discussions/contribute'));
  assert.equal(calls[2].options.headers.Authorization,'Bearer synthetic-participant-capability');
  const id='00000000-0000-4000-8000-000000000001';
  const checks=[
    ['preview_room_route',{id},'/api/discussions/preview-route'],
    ['post_to_confirmed_room',{id,recipientSessionId:'codex@local:fixture',text:'Review requested',destination:'main',
      audienceKey:'a'.repeat(64),nativeTurnId:'unreported',deliveryId:'fixture-post'},'/api/discussions/post-confirmed'],
    ['manage_message_delivery',{discussionId:id},'/api/agent/delivery'],
    ['read_wake_budget',{},'/api/agent/wake-budget'],
  ];
  for(const [name,args,path] of checks){
    assert.ok(list.tools.some(tool=>tool.name===name),name);
    const result=await client.callTool({name,arguments:args});
    assert.ok(!result.isError,name);
    assert.ok(calls.at(-1).url.endsWith(path));
    assert.equal(calls.at(-1).options.headers.Authorization,'Bearer synthetic-participant-capability');
    assert.deepEqual(JSON.parse(calls.at(-1).options.body),args);
  }
  const before=calls.length;
  assert.equal((await client.callTool({name:'manage_message_delivery',arguments:{cancel:true}})).isError,true);
  assert.equal(calls.length,before);
  sockets[0].emit("message", JSON.stringify({ content: "Question", meta: { request_id: "request-0001" } }));
  await new Promise(resolve => setImmediate(resolve)); assert.equal(received.length, 1);
  sockets[0].emit("message", JSON.stringify({ content: "Bad metadata", meta: { "bad-key": "ignored" } }));
  await new Promise(resolve => setImmediate(resolve)); assert.equal(received.length, 1);
  await assert.rejects(startClaudeChannel({ address: "http://localhost:12345", token: "synthetic" }));
});

test('disconnected known channel durably queues exact unsent message and sends once on reconnect', async t => {
  const f = setup(t); f.connection.close();
  const pending = await f.hub.deliver(f.args);
  assert.equal(pending.status, 'waiting-for-native-transport'); assert.equal(f.sent.length, 0);
  f.engine.store.data = new Store(f.engine.store.root).data;
  const binding = Object.values(f.engine.store.data.connectors).find(value => value.sessionId === f.ids[1]);
  const recovered = new ChannelHub(f.engine);
  recovered.connect(binding, async data => f.sent.push(data));
  await recovered.flush(f.ids[1]);
  assert.equal(f.sent.length, 1); assert(f.sent[0].content.startsWith('Owner: '+f.args.text));assert.match(f.sent[0].content,/reply_native_channel/);
  await recovered.flush(f.ids[1]); assert.equal(f.sent.length, 1);
});
test('queued messages recheck sender grants and refuse changed content at reconnect', async t => {
  for (const mutate of [f => f.engine.grant(f.ids[0], { share: false }), f => { f.engine.discussions.group(f.args.discussionId).messages[0].text += ' changed'; }]) {
    const f = setup(t); f.connection.close(); await f.hub.deliver(f.args); mutate(f);
    f.hub.connect(f.binding, async data => f.sent.push(data)); await f.hub.flush(f.ids[1]);
    assert.equal(f.sent.length, 0);
  }
});
test('MCP survives websocket outage and reconnects without replaying native notifications', async t => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const sockets = [];
  class FakeSocket extends EventEmitter { constructor() { super(); sockets.push(this); } terminate() { this.emit('close'); } }
  const channel = await startClaudeChannel({ address: 'http://127.0.0.1:12345', token: 'synthetic', WebSocketClass: FakeSocket, transport: serverTransport, reconnectMinMs: 5, reconnectMaxMs: 20 });
  const client = new Client({ name: 'reconnect-fixture', version: '1' });
  t.after(async () => { await channel.close(); await client.close(); });
  await client.connect(clientTransport); sockets[0].emit('open'); sockets[0].emit('close');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(sockets.length, 2); sockets[1].emit('open');
  assert.ok((await client.listTools()).tools.length); assert.equal(channel.health().status, 'connected');
  await channel.close(); await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(sockets.length, 2);
});

test('pending channel input cannot cross a changed source boundary through a fresh connector', async t => {
  const f = setup(t); f.connection.close(); await f.hub.deliver(f.args);
  f.engine.session(f.ids[1]).account = 'another-owner';
  const replacement = f.engine.connector(f.engine.issueConnector(f.ids[1]).token);
  f.hub.connect(replacement, async data => f.sent.push(data)); await f.hub.flush(f.ids[1]);
  assert.equal(f.sent.length, 0); assert.equal(f.engine.store.data.channelReceipts[f.args.requestId].status, 'channel-access-changed; not dispatched');
});
test('update drain retains known-unsent channel message and resumes exactly once', async t => {
  const f=setup(t); let allowed=false; f.engine.dispatchAllowed=()=>allowed;
  const receipt=await f.hub.deliver(f.args);
  assert.equal(receipt.status,'waiting-for-native-transport');assert.equal(f.sent.length,0);
  await f.hub.flush(f.ids[1]); assert.equal(f.sent.length,0);
  allowed=true; await f.hub.flush(f.ids[1]);await f.hub.flush(f.ids[1]);
  assert.equal(f.sent.length,1);assert.equal(f.sent[0].meta.request_id,f.args.requestId);
});

test('native wake hooks consume one queued effect while later messages wait for the next hook',async t=>{
 const f=setup(t);f.connection.close();const received=[];
 const connection=f.hub.connect(f.binding,async data=>{received.push(data);},{kind:'async-hook'});
 assert.equal(f.hub.transportKind(f.ids[1]),'async-hook');
 await f.hub.deliver(f.args);
 assert.equal(received.length,1);assert.equal(f.hub.isConnected(f.ids[1]),false);
 const group=f.engine.discussions.group(f.args.discussionId);
 const posted=f.engine.discussions.post({id:group.id,text:'Another addressed request',deliveryId:'hook-second-request'});
 const message=group.messages.at(-1);
 const second={...f.args,requestId:'hook-second-effect',messageId:message.id,text:message.text};
 assert.equal((await f.hub.deliver(second)).status,'waiting-for-native-transport');
 assert.equal(received.length,1);
 f.hub.connect(f.binding,async data=>{received.push(data);},{kind:'async-hook'});
 await f.hub.flush(f.ids[1]);assert.equal(received.length,2);
 await f.hub.deliver(f.args);assert.equal(received.length,2,'never replay an effect already written to a native hook');
 connection.close();
});

test('a registered source can queue before its first genuine Stop hook, without issuing credentials',async t=>{
 const f=setup(t);f.connection.close();delete f.engine.store.data.channelTransports[f.ids[1]];
 const source=f.engine.session(f.ids[1]);
 f.engine.store.data.nativeAutomaticInstallations={[source.host+':claude']:{hookWakeInstalled:true}};
 const key=Object.entries(f.engine.store.data.connectors).find(([,binding])=>binding===f.binding)[0];
 f.engine.store.data.nativeSourceBindings={fixture:{identity:{sessionId:f.ids[1]},connectorKey:key}};
 const before=Object.keys(f.engine.store.data.connectors);
 assert.equal(f.hub.canQueue(f.ids[1]),true);
 assert.equal((await f.hub.deliver(f.args)).status,'waiting-for-native-transport');
 assert.deepEqual(Object.keys(f.engine.store.data.connectors),before);
 const received=[];f.hub.connect(f.binding,async message=>{received.push(message);},{kind:'async-hook'});
 await f.hub.flush(f.ids[1]);assert.equal(received.length,1);
});

test('a refused queued message leaves the one-shot listener available for the next valid effect', async t => {
  const f = setup(t); f.connection.close(); await f.hub.deliver(f.args);
  const group = f.engine.discussions.group(f.args.discussionId);
  group.messages[0].text = 'Changed after allocation';
  f.engine.discussions.post({ id: group.id, text: 'Valid next message', deliveryId: 'hook-valid-followup' });
  const message = group.messages.at(-1);
  await f.hub.deliver({ ...f.args, requestId: 'hook-valid-followup', messageId: message.id, text: message.text });
  const received = [];
  f.hub.connect(f.binding, async data => { received.push(data); }, { kind: 'async-hook' });
  await f.hub.flush(f.ids[1]);
  assert.equal(f.engine.store.data.channelReceipts[f.args.requestId].status, 'channel-access-changed; not dispatched');
  assert.equal(received.length, 1); assert(received[0].content.startsWith('Owner: Valid next message'));
});

test('old channel delivery receipts do not consume undelivered inbox capacity',async t=>{
 const f=setup(t);for(let i=0;i<1000;i++)f.engine.store.data.channelReceipts['old-'+i]={status:'native-participant-contributed',inputHash:'retained-'+i};
 const receipt=await f.hub.deliver(f.args);assert.equal(receipt.status,'delivered-to-native-transport');assert.equal(f.engine.store.data.channelReceipts['old-0'].inputHash,'retained-0');assert.equal(f.sent.length,1);
});
test('channel replies return only a short receipt even for large retained rooms',async t=>{
 const f=setup(t);await f.hub.deliver(f.args);const group=f.engine.discussions.group(f.args.discussionId),seed=group.messages[0];
 for(let i=0;i<100;i++)group.messages.push({...structuredClone(seed),id:'history-'+i,deliveryId:'old-history-'+i,text:'PRIVATE-OLD-MESSAGE '.repeat(500)});
 const args={requestId:f.args.requestId,discussionId:group.id,text:'Brief current reply',deliveryId:'compact-channel-reply'};
 const result=f.hub.reply(args,f.binding),raw=JSON.stringify(result);assert(raw.length<10000);assert(!raw.includes('PRIVATE-OLD-MESSAGE'));assert.equal(result.discussion.messages.length,1);assert.equal(result.discussion.reference.messageId,group.messages.at(-1).id);
 const count=group.messages.length;assert.equal(f.hub.reply(args,f.binding).discussion.reference.messageId,result.discussion.reference.messageId);assert.equal(group.messages.length,count);
});
test('only undelivered channel inbox entries consume admission capacity',async t=>{
 const f=setup(t);f.connection.close();for(let i=0;i<1000;i++)f.engine.store.data.channelReceipts['pending-'+i]={status:'waiting-for-native-transport'};
 await assert.rejects(f.hub.deliver(f.args),e=>e.code==='channel_inbox_capacity_busy');assert.equal(f.engine.store.data.channelReceipts[f.args.requestId],undefined);assert.equal(Object.keys(f.engine.store.data.channelReceipts).length,1000);
});
test('stalled Claude transport becomes uncertain within a bound and never resends the native input',async t=>{
 const f=setup(t);let sends=0;f.hub.deliveryTimeoutMs=20;
 f.hub.connect(f.binding,()=>{sends++;return new Promise(()=>{});});
 const observed=f.hub.deliver(f.args).catch(error=>error);
 await new Promise(r=>setTimeout(r,60));
 assert.equal(f.engine.store.data.channelReceipts[f.args.requestId].status,'uncertain-native-transport');
 assert.equal((await observed).code,'channel_transport_delivery_uncertain');
 const duplicate=await f.hub.deliver(f.args);assert.equal(duplicate.replayed,false);assert.equal(sends,1);
});
test('posting can return its saved receipt without waiting for a native acknowledgement',async t=>{
 const f=setup(t);f.hub.deliveryTimeoutMs=20;let sends=0;
 f.hub.connect(f.binding,()=>{sends++;return new Promise(()=>{});});
 const receipt=await f.hub.deliver(f.args,{waitForTransport:false});
 assert.equal(receipt.status,'dispatch-allocated');assert.equal(receipt.retryAllowed,false);
 await new Promise(r=>setTimeout(r,60));assert.equal(f.engine.store.data.channelReceipts[f.args.requestId].status,'uncertain-native-transport');assert.equal(sends,1);
});
test('a source-bound reply reconciles an uncertain send and a late transport callback cannot regress it',async t=>{
 const f=setup(t);f.hub.deliveryTimeoutMs=20;let acknowledge;
 f.hub.connect(f.binding,()=>new Promise(resolve=>{acknowledge=resolve;}));
 await f.hub.deliver(f.args,{waitForTransport:false});await new Promise(r=>setTimeout(r,60));
 assert.equal(f.engine.store.data.channelReceipts[f.args.requestId].status,'uncertain-native-transport');
 f.hub.reply({requestId:f.args.requestId,discussionId:f.args.discussionId,text:'Actual source contribution',deliveryId:'late-ack-source-proof'},f.binding);
 acknowledge();await new Promise(r=>setImmediate(r));
 assert.equal(f.engine.store.data.channelReceipts[f.args.requestId].status,'native-participant-contributed');
});

async function waitingPeerChannel(t,{useRoomDefault=false}={}) {
  const {routeConversation} = await import('../app/conversation-routing.mjs');
  const {messageReference} = await import('../app/agent-message.mjs');
  const f = setup(t);
  f.connection.close();
  const group = f.engine.discussions.group(f.args.discussionId);
  f.engine.discussions.setPolicy({ id: group.id, agentInitiation: true, destination: 'main' });
  const sender = f.engine.connector(f.engine.issueConnector(f.ids[0]).token);
  f.engine.discussions.contribute({ id: group.id, text: '@claude1 Please review this result',
    deliveryId: 'queued-peer-request', nativeTurnId: 'unreported', destination:useRoomDefault ? undefined : 'main' }, sender);
  const message = group.messages.at(-1);
  await routeConversation(f.engine, { codexAgents: {}, channels: f.hub }, group, message);
  const target = message.targets[0];
  assert.equal(target.status, 'waiting-for-native-transport');
  const receipt = f.engine.store.data.channelReceipts[target.requestId];
  assert.equal(receipt.status, target.status);
  return { ...f, group, message, sender, target, receipt, reference: messageReference(group,message) };
}

test('only an exact fetch by the receiving participant suppresses an unsent Claude wake across restart', async t => {
  const f = await waitingPeerChannel(t);
  const before = structuredClone(f.engine.store.data.deliveryPolicy);
  f.hub.noteWaitingFetch(f.sender, f.reference);
  f.hub.noteWaitingFetch({...f.binding}, f.reference);
  f.hub.noteWaitingFetch(f.binding, { ...f.reference, sha256: '0'.repeat(64) });
  assert.equal(f.receipt.status, 'waiting-for-native-transport');
  f.hub.noteWaitingFetch(f.binding, f.reference);
  assert.equal(f.receipt.status, 'message fetched; not dispatched');
  assert.equal(f.target.status, f.receipt.status);
  const {messageDelivery} = await import('../app/conversation-routing.mjs');
  assert.equal(messageDelivery(f.message).wakeRequested, false);
  assert.deepEqual(f.engine.store.data.deliveryPolicy, before);
  assert.throws(() => f.hub.reply({ requestId:f.target.requestId, discussionId:f.group.id, text:'Not delivered',
    deliveryId:'no-transport-for-response' }, f.binding), { code:'channel_request_not_delivered' });
  const store = new Store(f.engine.store.root);
  const engine = new Engine(store, new FabricAdapter({ stateRoot:store.root }));
  engine.loadSample();
  const hub = new ChannelHub(engine);
  hub.connect(hub.knownBinding(f.ids[1]), data => f.sent.push(data), { kind:'async-hook' });
  await hub.flush(f.ids[1]);
  assert.equal(hub.health().waiting, 0);
  assert.equal(hub.transportKind(f.ids[1]), 'async-hook');
  assert.equal(f.sent.length, 0);
});

test('a linked recipient answer supersedes a queued peer wake without consuming the next Claude hook', async t => {
  const f = await waitingPeerChannel(t);
  f.engine.discussions.contribute({ id:f.group.id, text:'Already handled', replyTo:f.message.id,
    nativeTurnId:'unreported', deliveryId:'queued-peer-answer', destination:'side' }, f.binding);
  f.hub.connect(f.binding, data => f.sent.push(data), { kind:'async-hook' });
  await f.hub.flush(f.ids[1]);
  assert.equal(f.sent.length, 0);
  assert.equal(f.target.status, 'recipient replied; not dispatched');
  assert.equal(f.receipt.status, f.target.status);
  assert.equal(f.receipt.acceptedAt, undefined);
  assert.equal(f.hub.transportKind(f.ids[1]), 'async-hook');
  await f.hub.deliver(f.args);
  assert.deepEqual(f.sent.map(m=>m.meta.request_id),[f.args.requestId]);
});

test('other answers and late fetches cannot suppress or rewrite an allocated Claude peer delivery', async t => {
  const f = await waitingPeerChannel(t);
  f.engine.discussions.contribute({ id:f.group.id, text:'Unrelated answer', replyTo:f.args.messageId,
    nativeTurnId:'unreported', deliveryId:'queued-owner-answer', destination:'side' }, f.binding);
  f.engine.discussions.contribute({ id:f.group.id, text:'Clarification', replyTo:f.message.id,
    nativeTurnId:'unreported', deliveryId:'sender-follow-up', destination:'side' }, f.sender);
  f.hub.connect(f.binding, data => {
    f.sent.push(data);
    f.hub.noteWaitingFetch(f.binding, f.reference);
    assert.equal(f.receipt.status, 'dispatch-allocated');
  }, {kind:'async-hook'});
  await f.hub.flush(f.ids[1]);
  f.hub.noteWaitingFetch(f.binding, f.reference);
  assert.equal(f.receipt.status, 'delivered-to-native-transport');
  assert.equal(f.sent.length, 1);
});

test('a peer wake that inherited the room destination honors a move to side before reconnect', async t => {
  const f = await waitingPeerChannel(t, {useRoomDefault:true});
  f.engine.discussions.setPolicy({id:f.group.id, destination:'side'});
  f.hub.connect(f.binding, data=>f.sent.push(data), {kind:'async-hook'});
  await f.hub.flush(f.ids[1]);
  assert.equal(f.sent.length,0);
  assert.equal(f.receipt.status,'channel-access-changed; not dispatched');
  assert.equal(f.hub.transportKind(f.ids[1]),'async-hook');
});

test('explicit owner wake exceptions are unaffected by participant fetches and replies', async t => {
  const f = await waitingPeerChannel(t);
  f.target.wakeException = true;
  f.hub.noteWaitingFetch(f.binding,f.reference);
  f.engine.discussions.contribute({id:f.group.id, text:'In the room', replyTo:f.message.id,
    nativeTurnId:'unreported', deliveryId:'owner-exception-response', destination:'side'}, f.binding);
  f.hub.connect(f.binding, data=>f.sent.push(data), {kind:'async-hook'});
  await f.hub.flush(f.ids[1]);
  assert.equal(f.sent.length,1);
  assert.equal(f.receipt.status,'delivered-to-native-transport');
});
