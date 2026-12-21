import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "../app/engine.mjs";
import { Store } from "../app/store.mjs";
import { FabricAdapter } from "../app/fabric.mjs";
import { CodexDiscussionHub } from "../app/codex-discussions.mjs";

const THREAD = "11111111-2222-4333-8444-555555555555";
const TURN = "66666666-7777-4888-8999-000000000000";
const fail = (code, uncertainOutcome = false) => Object.assign(new Error(code), { code, uncertainOutcome });
function setup({ root = mkdtempSync(join(tmpdir(), "as-codex-discussion-")), controls = {} } = {}) {
  const engine = new Engine(new Store(root), new FabricAdapter({ stateRoot: root }));
  engine.loadSample(); engine.mode = "workspace-connected";
  const source = engine.session("sample-codex-old");
  Object.assign(source, { fixture: false, nativeThreadId: THREAD, host: "remote", cwd: "/tmp/agentspaces-discussion-fixture", status: "unknown" });
  engine.store.data.projects[source.project].fixture = false;
  engine.store.data.projects[source.project].targets = { "remote:codex": { path: source.cwd, host: "remote", provider: "codex" } };
  for (const id of [source.id, "sample-claude-new"])
    engine.grant(id, { enrolled: true, content: true, share: true, retrieve: true });
  const counters = { factory: 0, open: 0, bind: 0, answer: 0, close: 0 }, adapters = [];
  const factory = options => {
    counters.factory++;
    const adapter = { events: new EventEmitter(),
      async open() { counters.open++; await controls.open?.(); },
      async bindExistingThread(args) {
        counters.bind++; adapter.binding = args;
        if (controls.bind) return controls.bind(args, options);
        const proof = { nativeThreadId: args.threadId, host: "remote", cwd: args.cwd,
          sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "on-request",
          source: "existing-native-thread-resume-response", verifiedAt: new Date().toISOString() };
        await options.persistPermissionProof?.(proof);
        return { nativeThreadId: args.threadId, permissionProof: proof };
      },
      async answer(args) {
        counters.answer++; adapter.answerArgs = args;
        assert(engine.store.data.codexDiscussionDeliveries[args.clientId],
          "Delivery allocation must be durable before a native effect");
        if (controls.answer) return controls.answer(args, options, adapter);
        const receipt = { clientId: args.clientId, nativeThreadId: args.threadId, nativeTurnId: TURN,
          queuedSubmissionId: "fixture-native-queued", status: "completed", retryAllowed: false };
        await options.persistReceipt?.(receipt);
        return { nativeThreadId: args.threadId, nativeTurnId: TURN, text: "Fixture adapter contribution",
          queuedSubmissionId: receipt.queuedSubmissionId, usage: { known: true, inputTokens: 10, outputTokens: 4, totalTokens: 14 }, receipt };
      },
      close() { counters.close++; },
    };
    adapters.push(adapter); return adapter;
  };
  const hub = new CodexDiscussionHub(engine, { adapterFactory: factory });
  const group = engine.discussions.create({ title: "Native discussion integration fixture", sessionIds: [source.id, "sample-claude-new"] });
  const posted = engine.discussions.post({ id: group.id, text: "Explain the topic", deliveryId: "owner-message-0001" });
  const args = { sessionId: source.id, discussionId: group.id, messageId: posted.messages[0].id,
    text: "Explain the topic", requestId: "discussion-request-0001", budget: { timeoutMs: 90000, maxOutputTokens: 800 } };
  return { engine, source, root, counters, adapters, hub, args, factory };
}
const until = async predicate => {
  for (let i = 0; i < 100; i++) { if (predicate()) return; await new Promise(r => setTimeout(r, 5)); }
  throw new Error("Expected fake native adapter phase");
};
const settle = async (hub, id) => { try { return await hub.wait(id); } catch (error) { return { error }; } };

test('recorded native-policy grant prefers loaded input without resume and exposes only acknowledged queue status', async t => {
  let release; const gate = new Promise(yes => release = yes);
  const f = setup({ controls: { answer: async (args, options, adapter) => { adapter.events.emit('queued', { threadId: args.threadId, clientId: args.clientId, queuedSubmissionId: 'own-queued' }); await gate; return { nativeThreadId: args.threadId, nativeTurnId: TURN, text: 'Own fixture reply' }; } } });
  t.after(() => { release(); f.hub.close(); });
  f.engine.store.data.desktopPreferences = { allowNativeFullAccess: true };
  const factory = f.hub.adapterFactory; let loadedCalls = 0;
  f.hub.adapterFactory = options => { const adapter = factory(options); adapter.bindLoadedThread = async input => { loadedCalls++; assert.deepEqual(input.grant, { execution: true, allowExistingNativePolicy: true }); return { nativeThreadId: input.threadId }; }; return adapter; };
  f.hub.dispatch(f.args); await until(() => f.engine.store.data.codexDiscussionDeliveries[f.args.requestId].status === 'queued');
  assert.equal(loadedCalls, 1); assert.equal(f.counters.bind, 0); release();
  assert.equal((await f.hub.wait(f.args.requestId)).status, 'native-agent-replied');
});

test('revoking acceptance of the existing native policy fences a loaded delivery after binding', async t => {
  const f = setup(); t.after(() => f.hub.close()); f.engine.store.data.desktopPreferences = { allowNativeFullAccess: true };
  const factory = f.hub.adapterFactory;
  f.hub.adapterFactory = options => { const adapter = factory(options); adapter.bindLoadedThread = async () => { f.engine.store.data.desktopPreferences.allowNativeFullAccess = false; }; return adapter; };
  f.hub.dispatch(f.args); const result = await f.hub.wait(f.args.requestId);
  assert.equal(result.status, 'native-agent-unavailable'); assert.equal(f.counters.answer, 0); assert.equal(f.counters.bind, 0);
});

test('a binding transport error is known not to have queued this conversation message', async t => {
  const f = setup({ controls: { bind: async () => { throw fail('native_rpc_rejected', true); } } }); t.after(() => f.hub.close());
  f.hub.dispatch(f.args); const result = await f.hub.wait(f.args.requestId);
  assert.equal(f.counters.answer, 0); assert.equal(result.uncertainOutcome, false); assert.equal(result.undispatched, true); assert.equal(result.status, 'native-agent-unavailable');
});

test("targeted native adapter reply retains exact source thread/turn and original discussion parent", async t => {
  const { engine, source, counters, adapters, hub, args } = setup(); t.after(() => hub.close());
  const effect = hub.dispatch(args); assert.equal(effect.status, "connecting-native-agent");
  await hub.wait(args.requestId);
  assert.equal(counters.answer, 1); assert.equal(adapters[0].binding.threadId, THREAD);
  const group = engine.discussions.group(args.discussionId);
  assert.equal(group.messages.length, 2);
  const reply = group.messages[1]; assert.equal(reply.source.sessionId, source.id);
  assert.equal(reply.source.nativeThreadId, THREAD); assert.equal(reply.turnId, TURN);
  assert.equal(reply.replyTo, args.messageId); assert.match(reply.deliveryId, /^codex-[a-zA-Z0-9-]+$/);
  assert.equal(reply.synthetic, false);
  assert(engine.store.data.codexDiscussionDeliveries[args.requestId]);
  assert(Object.keys(engine.store.data.codexDiscussionNativeReceipts).length > 0);
});

test("duplicate request delivery and restart never reexecute acknowledged native work", async t => {
  const { engine, root, hub, args, counters, factory } = setup(); t.after(() => hub.close());
  hub.dispatch(args); await hub.wait(args.requestId);
  hub.dispatch(args); await settle(hub, args.requestId);
  assert.equal(counters.answer, 1); assert.equal(engine.discussions.group(args.discussionId).messages.length, 2);
  const restoredEngine = new Engine(new Store(root), new FabricAdapter({ stateRoot: root }));
  restoredEngine.catalog = structuredClone(engine.catalog);
  const restarted = new CodexDiscussionHub(restoredEngine, { adapterFactory: factory }); t.after(() => restarted.close());
  restarted.dispatch(args); await settle(restarted, args.requestId);
  assert.equal(counters.answer, 1); assert.equal(counters.factory, 1);
  assert.throws(() => restarted.dispatch({ ...args, text: "Different content" }), /collision|different|reus/i);
});

test("unknown member, foreign account and withdrawn sharing reject before any adapter effect", async t => {
  const { engine, source, hub, args, counters } = setup(); t.after(() => hub.close());
  assert.throws(() => hub.dispatch({ ...args, sessionId: "sample-codex-new" }), /participant|member|share|grant|qualified|native/i);
  const other = engine.session("sample-claude-new"); other.account = "another-account";
  assert.throws(() => hub.dispatch(args), /account|boundary|scope|share|stale/i);
  other.account = source.account;
  engine.grant(source.id, { share: false });
  assert.throws(() => hub.dispatch(args), /share|grant|permission|revoked|unavailable/i);
  assert.equal(counters.answer, 0); assert.equal(counters.factory, 0);
});

test("revocation while native binding is pending stops before queue dispatch", async t => {
  let release;
  const binding = new Promise(yes => release = yes);
  const { engine, source, hub, args, counters } = setup({ controls: { bind: async input => {
    await binding; return { nativeThreadId: input.threadId, permissionProof: { nativeThreadId: input.threadId } };
  } } }); t.after(() => { release(); hub.close(); });
  hub.dispatch(args); await until(() => counters.bind === 1);
  engine.grant(source.id, { share: false }); release(); await settle(hub, args.requestId);
  assert.equal(counters.answer, 0); assert.equal(engine.discussions.group(args.discussionId).messages.length, 1);
});

test("source identity or another participant sharing change during open prevents native binding", async t => {
  for (const change of ["identity", "other-share"]) {
    let release; const opening = new Promise(yes => release = yes);
    const { engine, source, hub, args, counters } = setup({ controls: { open: async () => opening } });
    t.after(() => { release(); hub.close(); }); hub.dispatch(args); await until(() => counters.open === 1);
    if (change === "identity") source.nativeThreadId = "99999999-2222-4333-8444-555555555555";
    else engine.grant("sample-claude-new", { share: false });
    release(); await settle(hub, args.requestId);
    assert.equal(counters.bind, 0, "Changed identity/sharing must stop before native resume, not just before queue.answer");
    assert.equal(counters.answer, 0); assert.equal(engine.discussions.group(args.discussionId).messages.length, 1);
  }
});

test("excluded native source paths cannot dispatch or bind", async t => {
  const { engine, source, hub, args, counters } = setup(); t.after(() => hub.close());
  source.scopeId = "scope-exclusion-fixture";
  engine.discussions.group(args.discussionId).members.find(member => member.sessionId === source.id).scopeId = source.scopeId;
  engine.workspace.index = { profile: { id: source.scopeId, active: true, account: source.account,
    hosts: ["remote"], providers: ["codex"], policy: "local-retrieval", exclusions: { remote: ["/tmp"] } },
    nodes: [], edges: [], sessions: [], fixture: false };
  assert.throws(() => hub.dispatch(args), /scope|permits|grant|excluded/i);
  assert.equal(counters.factory, 0); assert.equal(counters.answer, 0);
});

test("revocation after native result prevents its contribution to cached group content", async t => {
  let release;
  const answer = new Promise(yes => release = yes);
  const { engine, source, hub, args, counters } = setup({ controls: { answer: async input => {
    await answer; return { nativeThreadId: input.threadId, nativeTurnId: TURN, text: "Must not disclose after revocation", usage: { known: false } };
  } } }); t.after(() => { release(); hub.close(); });
  hub.dispatch(args); await until(() => counters.answer === 1);
  engine.grant(source.id, { enrolled: false }); release(); await settle(hub, args.requestId);
  assert.equal(engine.discussions.group(args.discussionId).messages.length, 1);
});

test("busy or unqualified native policy refuses without answering or manufacturing a reply", async t => {
  for (const code of ["native_existing_thread_busy_or_unavailable", "native_existing_permission_policy_not_qualified"]) {
    const { engine, hub, args, counters } = setup({ controls: { bind: async () => { throw fail(code); } } });
    t.after(() => hub.close()); hub.dispatch(args); await settle(hub, args.requestId);
    assert.equal(counters.answer, 0); assert.equal(engine.discussions.group(args.discussionId).messages.length, 1);
    assert(engine.store.data.codexDiscussionDeliveries[args.requestId]);
  }
});

test("native identity mismatch, uncertain outcome and approval attention never produce fake replies or retries", async t => {
  for (const kind of ["mismatch", "uncertain", "attention"]) {
    const controls = { answer: async (input, _options, adapter) => {
      if (kind === "mismatch") return { nativeThreadId: "99999999-2222-4333-8444-555555555555", nativeTurnId: TURN, text: "Wrong source", usage: { known: false } };
      if (kind === "attention") adapter.events.emit("native-attention", { kind: "approval-required", nativeThreadId: input.threadId, action: "native owner response required; client approval preserved" });
      throw fail(kind === "attention" ? "native_queue_turn_failed" : "native_proxy_disconnected", true);
    } };
    const { engine, hub, args, counters } = setup({ controls }); t.after(() => hub.close());
    hub.dispatch(args); await settle(hub, args.requestId);
    assert.equal(engine.discussions.group(args.discussionId).messages.length, 1);
    hub.dispatch(args); await settle(hub, args.requestId); assert.equal(counters.answer, 1);
    assert.equal(engine.store.data.codexDiscussionDeliveries[args.requestId].retryAllowed, false);
    if (kind === "uncertain") assert.equal(engine.store.data.codexDiscussionDeliveries[args.requestId].uncertainOutcome, true);
    if (kind === "attention") {
      assert.equal(engine.store.data.codexDiscussionDeliveries[args.requestId].attentionRequired, true);
      assert.equal(engine.store.data.codexDiscussionDeliveries[args.requestId].status, "needs-native-attention");
    }
  }
});


test("shutdown ignores legacy cancellation requests and preserves acknowledged native input", async () => {
  let observedAbort = false, rejectAnswer;
  const f = setup({ controls: { answer: async (input, options, adapter) => {
    await options.persistReceipt({ clientId: input.clientId, nativeThreadId: input.threadId,
      queuedSubmissionId: "durable-detached-queue-id", status: "queued", retryAllowed: false });
    adapter.events.emit("queued", { clientId: input.clientId, threadId: input.threadId });
    input.signal.addEventListener("abort", () => { observedAbort = true; }, { once: true });
    return new Promise((_yes, no) => { rejectAnswer = no; });
  } } });
  const factory = f.hub.adapterFactory;
  f.hub.adapterFactory = options => {
    const adapter = factory(options), close = adapter.close;
    adapter.close = () => { close(); adapter.events.emit("disconnect"); rejectAnswer?.(fail("native_proxy_disconnected", true)); };
    return adapter;
  };
  f.hub.dispatch(f.args); await until(() => f.engine.store.data.codexDiscussionDeliveries[f.args.requestId].status === "queued");
  const signal = f.adapters[0].answerArgs.signal, closed = await f.hub.close({cancelNative:true});
  assert.equal(closed.nativeCancellationRequested, false); assert.equal(observedAbort, false); assert.equal(signal.aborted, false);
  assert(f.counters.close > 0); assert.equal(f.engine.discussions.group(f.args.discussionId).messages.length, 1);
  const persisted = new Store(f.root).data;
  assert.equal(persisted.codexDiscussionNativeReceipts[f.args.requestId].queuedSubmissionId, "durable-detached-queue-id");
  assert.equal(persisted.codexDiscussionNativeReceipts[f.args.requestId].clientId, f.args.requestId);
  assert.equal(persisted.codexDiscussionDeliveries[f.args.requestId].uncertainOutcome, true);
});

test("a detached queued receipt is reconciled after restart without submitting or cancelling native input", async () => {
  let rejectAnswer;
  const f = setup({ controls: { answer: async (input, options, adapter) => {
    await options.persistReceipt({ clientId: input.clientId, nativeThreadId: input.threadId,
      queuedSubmissionId: "restart-owned-queue-id", status: "queued", retryAllowed: false });
    adapter.events.emit("queued", { clientId: input.clientId, threadId: input.threadId });
    return new Promise((_yes, no) => { rejectAnswer = no; });
  } } });
  const factory = f.hub.adapterFactory;
  f.hub.adapterFactory = options => {
    const adapter = factory(options);
    adapter.close = () => { adapter.events.emit("disconnect"); rejectAnswer?.(fail("native_proxy_disconnected", true)); };
    return adapter;
  };
  f.hub.dispatch(f.args); await until(() => f.engine.store.data.codexDiscussionDeliveries[f.args.requestId].status === "queued");
  await f.hub.close();
  f.engine.store = new Store(f.root); f.engine.discussions.store = f.engine.store;
  f.engine.store.data.desktopPreferences = { allowNativeFullAccess: true };
  const calls = [];
  const restarted = new CodexDiscussionHub(f.engine, { adapterFactory: () => ({
    open: async () => {}, close() {},
    bindReadTarget: async input => { calls.push({ method: "metadata-bind", ...input }); },
    reconcileAnswer: async input => { calls.push({ method: "read-owned-completion", ...input }); return {
      status: "completed", clientId: input.clientId, nativeThreadId: input.threadId,
      nativeTurnId: TURN, text: "Completed after companion restart", usage: { known: false },
    }; },
    answer() { throw new Error("Restart reconciliation must not enqueue or cancel a turn"); },
  }) });
  const result = await restarted.reconcileSubmitted();
  assert.deepEqual(result.reconciled, [f.args.requestId]); assert.equal(result.nativeInputRetried, false);
  assert.deepEqual(calls.map(call => call.method), ["metadata-bind", "read-owned-completion"]);
  const group = f.engine.discussions.group(f.args.discussionId);
  assert.equal(group.messages.length, 2); assert.equal(group.messages.at(-1).replyTo, f.args.messageId);
  assert.equal(group.messages.at(-1).source.nativeThreadId, THREAD);
  assert.equal(f.engine.store.data.codexDiscussionNativeReceipts[f.args.requestId].queuedSubmissionId, "restart-owned-queue-id");
  await restarted.reconcileSubmitted(); assert.equal(group.messages.length, 2); assert.equal(calls.length, 2);
  await restarted.close();
});

test("native validation uses the addressed message epoch while retaining historical-root grant checks", async t => {
  const { engine, hub, args, counters } = setup(); t.after(() => hub.close());
  const author = "sample-claude-new";
  engine.discussions.contribute({ id: args.discussionId, text: "Historical participant root", nativeTurnId: "historical-turn",
    deliveryId: "native-old-participant-root" }, { sessionId: author });
  const group = engine.discussions.group(args.discussionId), root = group.messages.at(-1);
  engine.discussions.setPolicy({ id: group.id, agentInitiation: true });
  assert.throws(() => hub.dispatch({ ...args, messageId: root.id, requestId: "native-old-root-request" }), /policy/);
  engine.discussions.contribute({ id: group.id, text: "@codex1 answer this new reply", nativeTurnId: "new-reply-turn",
    replyTo: root.id, deliveryId: "native-new-participant-reply" }, { sessionId: author });
  const reply = group.messages.at(-1), request = { ...args, messageId: reply.id, text: reply.text, requestId: "native-new-root-reply-request" };
  hub.dispatch(request); await hub.wait(request.requestId); assert.equal(counters.answer, 1);
  assert.equal(group.messages.at(-1).replyTo, reply.id);
});

test("a revoked historical root author blocks native dispatch before adapter creation", async t => {
  const { engine, hub, args, counters } = setup(); t.after(() => hub.close());
  engine.grant("sample-claude-old", { enrolled: true, content: true, share: true, retrieve: true });
  const group = engine.discussions.group(args.discussionId);
  group.members.push({ ...engine.discussions.member("sample-claude-old"), alias: "claude2" });
  engine.discussions.contribute({ id: group.id, text: "Historical root", nativeTurnId: "old-root-turn",
    deliveryId: "native-revoked-history-root" }, { sessionId: "sample-claude-new" });
  const root = group.messages.at(-1); engine.discussions.setPolicy({ id: group.id, agentInitiation: true });
  engine.discussions.contribute({ id: group.id, text: "@codex1 inspect this ancestry", nativeTurnId: "current-reply-turn",
    replyTo: root.id, deliveryId: "native-current-history-reply" }, { sessionId: "sample-claude-old" });
  const reply = group.messages.at(-1); engine.grant("sample-claude-new", { retrieve: false });
  assert.throws(() => hub.dispatch({ ...args, messageId: reply.id, requestId: "native-revoked-ancestor-request" }), /retrieval|grant|revoked/);
  assert.equal(counters.factory, 0); assert.equal(counters.answer, 0);
});

test('observation timeout reports native reply pending and never retries accepted input',async t=>{
 const {engine,hub,args,counters}=setup({controls:{answer:async()=>{throw Object.assign(fail('native_queue_timeout',true),{receipt:{observationEnded:true,observationReason:'native_queue_timeout',nativeCancellationRequested:false}});}}});
 t.after(()=>hub.close());hub.dispatch(args);await settle(hub,args.requestId);
 assert.equal(engine.store.data.codexDiscussionDeliveries[args.requestId].status,'native-reply-pending');
 assert.match(engine.store.data.codexDiscussionDeliveries[args.requestId].reason,/not interrupted/);
 hub.dispatch(args);await settle(hub,args.requestId);assert.equal(counters.answer,1);
});

function enableLoadedRecovery(f){
 f.engine.store.data.desktopPreferences={allowNativeFullAccess:true};
 const factory=f.hub.adapterFactory;
 f.hub.adapterFactory=opts=>{const a=factory(opts);return {...a,bindLoadedThread:async()=>({}),queueMessage:a.answer,bindExistingThread:()=>assert.fail('no resume')};};
}
test('pre-dispatch transport failure remains recoverable beyond three attempts without replaying accepted work', async t => {
  let offline = true;
  const f = setup({ controls: { open: async () => { if (offline) throw fail('native_proxy_disconnected', true); } } });
  t.after(() => f.hub.close()); f.hub.dispatch(f.args);
  const result = await f.hub.wait(f.args.requestId); assert.equal(result.undispatched, true);
  const effect = f.engine.store.data.codexDiscussionDeliveries[f.args.requestId];
  assert.equal(effect.reasonCode, 'native_proxy_disconnected'); assert.ok(effect.nextRetryAt);
  assert.deepEqual((await f.hub.recoverUndispatched()).recovered, []);
  effect.retryCount = 5; effect.nextRetryAt = new Date(0).toISOString(); offline = false;enableLoadedRecovery(f);
  assert.deepEqual((await f.hub.recoverUndispatched()).recovered, [f.args.requestId]);
  await f.hub.wait(f.args.requestId); assert.equal(f.counters.answer, 1);
  await f.hub.recoverUndispatched(); assert.equal(f.counters.answer, 1);
});
test('update drain records known-unsent Codex input without opening native client and recovers once', async t => {
  const f=setup();t.after(()=>f.hub.close());let allowed=false;f.engine.dispatchAllowed=()=>allowed;
  f.hub.dispatch(f.args);const receipt=await f.hub.wait(f.args.requestId);
  assert.equal(receipt.reasonCode,'companion_update_deferred');assert.equal(receipt.undispatched,true);
  assert.equal(f.adapters.length,0);assert.deepEqual((await f.hub.recoverUndispatched()).recovered,[]);
  allowed=true;f.engine.store.data.codexDiscussionDeliveries[f.args.requestId].nextRetryAt=new Date(0).toISOString();
  assert.deepEqual((await f.hub.recoverUndispatched()).recovered,[f.args.requestId]);
  await f.hub.wait(f.args.requestId);assert.deepEqual((await f.hub.recoverUndispatched()).recovered,[]);
  assert.equal(f.adapters.length,1);
});


test('update drain blocks reconciliation before adapter allocation and after each awaited native boundary', async t => {
  for (const boundary of ['entry', 'open', 'bind', 'answer']) await t.test(boundary, async () => {
    const f = setup(); f.engine.store.data.desktopPreferences = {allowNativeFullAccess:true};
    let allowed = boundary !== 'entry'; f.engine.dispatchAllowed = () => allowed;
    f.engine.store.data.codexDiscussionDeliveries[f.args.requestId] = {...f.args, status:'queued'};
    f.engine.store.data.codexDiscussionNativeReceipts[f.args.requestId] = {clientId:f.args.requestId,nativeThreadId:THREAD,queuedSubmissionId:'synthetic-existing-submission',status:'queued'};
    const calls=[]; const before=structuredClone(f.engine.store.data.connectors);
    f.hub.adapterFactory = () => { calls.push('factory'); return {
      open:async()=>{calls.push('open');if(boundary==='open')allowed=false;},
      bindReadTarget:async()=>{calls.push('bind');if(boundary==='bind')allowed=false;},
      reconcileAnswer:async()=>{calls.push('answer');if(boundary==='answer')allowed=false;return {status:'completed',clientId:f.args.requestId,nativeThreadId:THREAD,nativeTurnId:TURN,text:'Fixture completed reply'};},
      close(){calls.push('close');}, answer(){assert.fail('Never enqueue native input during reconciliation');},
    }; };
    try {
      const result=await f.hub.reconcileSubmitted();
      assert.deepEqual(result.reconciled,[]);assert.notEqual(f.hub.reconciling,true);
      const expected=boundary==='entry'?[]:boundary==='open'?['factory','open','close']:boundary==='bind'?['factory','open','bind','close']:['factory','open','bind','answer','close'];
      assert.deepEqual(calls,expected);assert.deepEqual(f.engine.store.data.connectors,before);
      assert.equal(f.engine.discussions.group(f.args.discussionId).messages.length,1);
      assert.equal(f.engine.store.data.codexDiscussionNativeReceipts[f.args.requestId].status,'queued');
      assert.equal(f.engine.store.data.codexDiscussionDeliveries[f.args.requestId].status,'queued');
    } finally { await f.hub.close(); }
  });
});

function steeringHub(){
 const f=setup();f.engine.store.data.desktopPreferences={allowNativeFullAccess:true};let steerCalls=0;
 const factory=f.hub.adapterFactory;f.hub.adapterFactory=options=>{const a=factory(options);a.bindLoadedThread=async()=>({nativeThreadId:THREAD});a.steer=async args=>{steerCalls++;a.steerArgs=args;await options.persistReceipt({clientId:args.clientId,nativeThreadId:THREAD,nativeTurnId:TURN,deliveryMode:'steer',status:'steered',expectExplicitReply:true});return {supported:true,nativeThreadId:THREAD,nativeTurnId:TURN};};return a;};
 const group=f.engine.discussions.group(f.args.discussionId),message=group.messages[0];message.deliveryClass='addressed';for(const target of message.targets)delete target.implicitSubscription;
 return {...f,group,steerCalls:()=>steerCalls};
}
test('steered discussion waits for an exact explicit contribution and never publishes the owner task final',async t=>{
 const f=steeringHub();t.after(()=>f.hub.close());f.hub.dispatch(f.args);let effect=await f.hub.wait(f.args.requestId);
 assert.equal(f.steerCalls(),1);assert.equal(f.counters.answer,0);assert.equal(effect.status,'steered-awaiting-reply');assert.match(f.adapters[0].steerArgs.question,/^Owner: Explain the topic/);assert.match(f.adapters[0].steerArgs.question,/Do not publish your main task/);
 f.adapters[0].events.emit('notification',{method:'turn/completed',params:{threadId:THREAD,turn:{id:TURN,status:'completed',items:[{type:'agentMessage',text:'Private owner task final'}]}}});assert.equal(f.group.messages.length,1);
 const binding=f.engine.connector(f.engine.issueConnector(f.source.id).token);f.engine.discussions.contribute({id:f.group.id,text:'Exact peer reply',nativeTurnId:'unreported',deliveryId:'steered-peer-reply-01',replyTo:f.args.messageId},binding);
 const reply=f.group.messages.at(-1);assert.equal(f.hub.observeContribution(f.group,reply),true);effect=f.engine.store.data.codexDiscussionDeliveries[f.args.requestId];assert.equal(effect.status,'native-participant-contributed');assert.equal(effect.replyMessageId,reply.id);assert.equal(f.group.messages.length,2);
 assert.equal(f.hub.observeContribution(f.group,reply),false);assert(!f.group.messages.some(m=>m.text.includes('Private owner')));
});
test('routine broadcast queues and keeps an understandable native preview',async t=>{
 const f=steeringHub();t.after(()=>f.hub.close());let queuedArgs;const factory=f.hub.adapterFactory;
 f.hub.adapterFactory=options=>{const a=factory(options);a.queueMessage=async args=>{queuedArgs=args;await options.persistReceipt({clientId:args.clientId,nativeThreadId:THREAD,queuedSubmissionId:'synthetic-queued',deliveryMode:'queue',expectExplicitReply:true,status:'queued'});return {supported:true};};return a;};
 const target = { sessionId:f.source.id, status:'pending native eligibility check; no wake dispatched' };
 f.group.messages[0].targets.push(target);
 Object.assign(target, { reasonCode:'native_proxy_disconnected', undispatched:true, reason:'Earlier connection failed' });
 f.group.messages[0].deliveryClass='broadcast';f.hub.dispatch(f.args);const effect=await f.hub.wait(f.args.requestId);
 assert.equal(target.reasonCode, undefined);
 assert.equal(target.undispatched, undefined);assert.equal(f.steerCalls(),0);assert.equal(f.counters.answer,0);assert.equal(effect.status,'queued-awaiting-reply');assert.match(queuedArgs.question,/^Owner: Explain the topic/);assert.match(queuedArgs.question,/contribute_to_discussion/);
 assert.deepEqual((await f.hub.reconcileSubmitted()).reconciled,[]);assert.equal(f.group.messages.length,1);
 const binding=f.engine.connector(f.engine.issueConnector(f.source.id).token);f.engine.discussions.contribute({id:f.group.id,text:'Explicit broadcast reply',nativeTurnId:'unreported',deliveryId:'queued-explicit-reply-001',replyTo:f.args.messageId},binding);assert.equal(f.hub.observeContribution(f.group,f.group.messages.at(-1)),true);
});
test('native steering fallback queues only before an effect was dispatched',async t=>{
 const f=steeringHub();t.after(()=>f.hub.close());let queues=0;const factory=f.hub.adapterFactory;
 f.hub.adapterFactory=options=>{const a=factory(options);a.steer=async()=>({supported:false,reason:'native_target_not_active'});a.queueMessage=async args=>{queues++;await options.persistReceipt({clientId:args.clientId,nativeThreadId:THREAD,deliveryMode:'queue',status:'queued',expectExplicitReply:true});return {supported:true};};return a;};
 f.hub.dispatch(f.args);const effect=await f.hub.wait(f.args.requestId);assert.equal(effect.status,'queued-awaiting-reply');assert.equal(effect.deliveryFallback,'native_target_not_active');assert.equal(effect.deliveryMode,'queue');assert.equal(queues,1);
});
test('an explicit reply racing the native acknowledgement is not overwritten as pending',async t=>{
 const f=steeringHub();t.after(()=>f.hub.close());const factory=f.hub.adapterFactory;
 f.hub.adapterFactory=options=>{const a=factory(options),steer=a.steer;a.steer=async args=>{const result=await steer(args),binding=f.engine.connector(f.engine.issueConnector(f.source.id).token);f.engine.discussions.contribute({id:f.group.id,text:'Fast exact reply',nativeTurnId:'unreported',deliveryId:'racing-steered-reply-01',replyTo:f.args.messageId},binding);f.hub.observeContribution(f.group,f.group.messages.at(-1));return result;};return a;};
 f.hub.dispatch(f.args);assert.equal((await f.hub.wait(f.args.requestId)).status,'native-participant-contributed');
});
test('a peer cannot settle another thread steered request and revocation still hides replies',async t=>{
 const f=steeringHub();t.after(()=>f.hub.close());f.hub.dispatch(f.args);await f.hub.wait(f.args.requestId);
 const binding=f.engine.connector(f.engine.issueConnector('sample-claude-new').token);f.engine.discussions.contribute({id:f.group.id,text:'Wrong author',nativeTurnId:'unreported',deliveryId:'steered-peer-wrong-01',replyTo:f.args.messageId},binding);assert.equal(f.hub.observeContribution(f.group,f.group.messages.at(-1)),false);
 f.engine.grant(f.source.id,{share:false});assert.equal(f.hub.observeContribution(f.group,{...f.group.messages.at(-1),source:{...f.group.members.find(m=>m.sessionId===f.source.id)}}),false);
});
test('a changed working directory cannot settle an earlier explicit reply request',async t=>{
 const f=steeringHub();t.after(()=>f.hub.close());f.hub.dispatch(f.args);await f.hub.wait(f.args.requestId);f.source.cwd='/tmp/agentspaces-different-fixture';
 const binding=f.engine.connector(f.engine.issueConnector(f.source.id).token);f.engine.discussions.contribute({id:f.group.id,text:'Reply after identity changed',nativeTurnId:'unreported',deliveryId:'changed-source-reply-01',replyTo:f.args.messageId},binding);
 assert.equal(f.hub.observeContribution(f.group,f.group.messages.at(-1)),false);assert.equal(f.engine.store.data.codexDiscussionDeliveries[f.args.requestId].status,'steered-awaiting-reply');
});

function makeLocal(f){
 f.source.host='local';f.engine.store.data.projects[f.source.project].targets['local:codex']={path:f.source.cwd,host:'local',provider:'codex'};
 const member=f.engine.discussions.group(f.args.discussionId).members.find(m=>m.sessionId===f.source.id);member.host='local';
 f.engine.store.data.desktopPreferences={allowNativeFullAccess:true};return f;
}
test('local discussion delivery uses a loaded target and retains sharing revocation fences',async t=>{
 const f=makeLocal(setup());t.after(()=>f.hub.close());const factory=f.hub.adapterFactory;let loaded=0;
 f.hub.adapterFactory=options=>{assert.equal(options.host,'local');const a=factory(options);a.bindLoadedThread=async()=>{loaded++;};return a;};
 f.hub.dispatch(f.args);assert.equal((await f.hub.wait(f.args.requestId)).status,'native-agent-replied');assert.equal(loaded,1);assert.equal(f.counters.bind,0);
 const g=makeLocal(setup());t.after(()=>g.hub.close());g.engine.grant(g.source.id,{share:false});assert.throws(()=>g.hub.dispatch(g.args));assert.equal(g.counters.factory,0);
});
test('local dormant or unavailable targets are retained as undispatched and never cold-resumed',async t=>{
 const f=makeLocal(setup());t.after(()=>f.hub.close());const factory=f.hub.adapterFactory;
 f.hub.adapterFactory=options=>{const a=factory(options);a.bindLoadedThread=async()=>{throw fail('native_loaded_target_not_available');};return a;};
 f.hub.dispatch(f.args);const r=await f.hub.wait(f.args.requestId);assert.equal(r.status,'native-agent-unavailable');assert.equal(r.reasonCode,'local_native_loaded_target_required');assert.equal(r.undispatched,true);assert.equal(r.uncertainOutcome,false);assert(r.nextRetryAt);assert.equal(f.counters.bind,0);assert.equal(f.counters.answer,0);
});
test('local routing cannot acquire existing native policy acceptance implicitly',async t=>{
 const f=makeLocal(setup());t.after(()=>f.hub.close());f.engine.store.data.desktopPreferences.allowNativeFullAccess=false;f.hub.dispatch(f.args);const r=await f.hub.wait(f.args.requestId);assert.equal(r.reasonCode,'local_native_policy_acceptance_required');assert.equal(f.counters.factory,0);assert.equal(f.counters.bind,0);assert.equal(f.counters.answer,0);assert.equal(r.nextRetryAt,undefined);
});

test('completed delivery history does not block the next native message and exact duplicates stay deduplicated',async t=>{
 const f=setup();t.after(()=>f.hub.close());
 for(let i=0;i<1000;i++)f.engine.store.data.codexDiscussionDeliveries['old-'+i]={requestId:'old-'+i,status:'native-agent-replied',inputHash:'retained-'+i};
 f.hub.dispatch(f.args);await f.hub.wait(f.args.requestId);assert.equal(f.counters.answer,1);assert.equal(Object.keys(f.engine.store.data.codexDiscussionDeliveries).length,1001);
 assert.equal(f.hub.pending.size,0);assert.equal(f.hub.aborters.size,0);
 assert.equal(f.hub.dispatch(f.args).duplicate,true);assert.equal(f.counters.answer,1);assert.equal(f.engine.store.data.codexDiscussionDeliveries['old-0'].inputHash,'retained-0');
});
test('busy native admission defers durably, then recovers once without replaying duplicates',async t=>{
 const f=setup();t.after(()=>{f.hub.aborters.clear();f.hub.close();});f.args.budget={timeoutMs:90000,maxOutputTokens:800};
 for(let i=0;i<1000;i++)f.hub.aborters.set('active-'+i,new AbortController());
 enableLoadedRecovery(f);
 const waiting=f.hub.dispatch(f.args);assert.equal(waiting.status,'waiting-for-native-delivery-capacity');assert.equal(waiting.undispatched,true);assert.equal(f.counters.factory,0);assert.equal(f.hub.dispatch(f.args).duplicate,true);
 assert.equal((await f.hub.recoverUndispatched()).skipped,true);f.hub.aborters.clear();f.engine.store.data.codexDiscussionDeliveries[f.args.requestId].nextRetryAt=new Date(0).toISOString();
 assert.deepEqual((await f.hub.recoverUndispatched()).recovered,[f.args.requestId]);await f.hub.wait(f.args.requestId);assert.equal(f.counters.answer,1);assert.equal(f.hub.pending.size,0);assert.equal(f.hub.dispatch(f.args).duplicate,true);assert.equal(f.counters.answer,1);
});
test('deferred native capacity never bypasses subsequent sharing revocation',async t=>{
 const f=setup();t.after(()=>{f.hub.aborters.clear();f.hub.close();});f.args.budget={timeoutMs:90000,maxOutputTokens:800};for(let i=0;i<1000;i++)f.hub.aborters.set('active-'+i,new AbortController());f.hub.dispatch(f.args);f.hub.aborters.clear();f.engine.store.data.codexDiscussionDeliveries[f.args.requestId].nextRetryAt=new Date(0).toISOString();f.engine.grant(f.source.id,{share:false});assert.deepEqual((await f.hub.recoverUndispatched()).recovered,[]);assert.equal(f.counters.factory,0);assert.equal(f.counters.answer,0);
});

test('side delivery stores one attributed room answer without steering or queuing its parent', async t => {
  const f=setup(), child='12345678-1234-4234-8234-123456789012', calls=[];
  t.after(()=>f.hub.close());
  f.engine.store.data.desktopPreferences={allowNativeFullAccess:true};
  const factory=f.hub.adapterFactory;
  f.hub.adapterFactory=options=>{
    const adapter=factory(options);
    adapter.request=async(method,params)=>{
      calls.push([method,params.threadId]);
      if(method==='thread/read')return {thread:{id:THREAD,cwd:f.source.cwd,status:{type:'active'}}};
      if(method==='config/read')return {config:{}};
      if(method==='thread/fork')return {thread:{id:child,forkedFromId:THREAD,cwd:f.source.cwd,ephemeral:true},cwd:f.source.cwd,sandbox:{type:'readOnly'},approvalPolicy:'never'};
      if(method==='mcpServerStatus/list')return {data:[],nextCursor:null};
      if(method==='turn/start'){
        const receipt=f.engine.store.data.codexDiscussionDeliveries[f.args.requestId];
        assert.equal(receipt.status,'side-chat-submitting');assert.equal(receipt.uncertainOutcome,true);
        adapter.events.emit('notification',{method:'item/completed',params:{threadId:child,turnId:TURN,item:{type:'agentMessage',phase:'final_answer',text:'Fixture side reply'}}});
        adapter.events.emit('notification',{method:'turn/completed',params:{threadId:child,turn:{id:TURN,status:'completed'}}});
        return {turn:{id:TURN}};
      }
      if(method==='thread/unsubscribe')return {};
      throw Error('Unexpected RPC');
    };
    return adapter;
  };
  const args={...f.args,destination:'side'};
  f.hub.dispatch(args);
  const effect=await f.hub.wait(args.requestId);
  assert.equal(effect.status,'native-agent-replied');
  assert.equal(effect.sideThreadId,child);
  assert.equal(effect.uncertainOutcome,false);
  const group=f.engine.discussions.group(args.discussionId);
  const replies=group.messages.filter(m=>m.replyTo===args.messageId);
  assert.equal(replies.length,1);
  assert.equal(replies[0].text,'Fixture side reply');
  assert.equal(replies[0].nativeSideReply,true);
  assert.equal(replies[0].source.nativeThreadId,THREAD);
  assert.equal(replies[0].replyNotificationVersion,0);
  assert.deepEqual(calls.filter(([m])=>m==='turn/start'),[['turn/start',child]]);
  assert.equal(f.counters.bind,0);assert.equal(f.counters.answer,0);
  assert.equal(f.hub.dispatch(args).duplicate,true);
  assert.throws(()=>f.hub.dispatch({...args,destination:'main'}),/reused/);
});

test('a schema-verified unfamiliar daemon uses loaded-thread delivery, never a restart or cold resume', async t => {
  const f=setup();t.after(()=>f.hub.close());
  f.engine.store.data.desktopPreferences={allowNativeFullAccess:true};
  f.engine.probe=async()=>{};
  f.engine.tools=[{provider:'codex',host:'remote',version:'codex-cli 0.167.0',adapterCompatible:true}];
  f.hub.verifyProvider=true;
  f.hub.daemonProtocolCheck=async(_,opts)=>({version:opts.version,compatible:false,loadedQueue:true});
  const factory=f.hub.adapterFactory;
  let queued=0;
  f.hub.adapterFactory=options=>{
    const adapter=factory(options);
    adapter.serverInfo={userAgent:'fixture/0.901.0'};
    adapter.bindLoadedThread=async()=>{};
    adapter.queueMessage=async(args)=>{queued++;assert.equal(args.threadId,THREAD);};
    return adapter;
  };
  f.hub.dispatch(f.args);
  const effect=await f.hub.wait(f.args.requestId);
  assert.equal(effect.status,'queued-awaiting-reply');
  assert.equal(effect.daemonVersion,'0.901.0');
  assert.equal(effect.nativeContractSource,'running-daemon-contract');
  assert.equal(queued,1);
  assert.equal(f.counters.bind,0);
});

test('loaded-only proof never opens a dormant thread', async t => {
  const f=setup();t.after(()=>f.hub.close());
  f.engine.store.data.desktopPreferences={allowNativeFullAccess:true};
  f.engine.probe=async()=>{};
  f.engine.tools=[{provider:'codex',host:'remote',version:'codex-cli 0.167.0'}];
  f.hub.verifyProvider=true;
  f.hub.daemonProtocolCheck=async(_,opts)=>({version:opts.version,loadedQueue:true});
  const factory=f.hub.adapterFactory;
  f.hub.adapterFactory=options=>{
    const adapter=factory(options);
    adapter.serverInfo={userAgent:'fixture/0.901.1'};
    adapter.bindLoadedThread=async()=>{throw fail('native_loaded_target_not_available');};
    return adapter;
  };
  f.hub.dispatch(f.args);
  const effect=await f.hub.wait(f.args.requestId);
  assert.equal(effect.undispatched,true);
  assert.equal(effect.reasonCode,'native_loaded_target_not_available');
  assert.equal(f.counters.bind,0);
  assert.equal(f.counters.answer,0);
});

test('an owner-selected retry revalidates only an exact known-unsent request; accepted or uncertain input is never replayed',async t=>{
 let offline=true;const f=setup({controls:{open:async()=>{if(offline)throw fail('native_proxy_disconnected');}}});t.after(()=>f.hub.close());
 f.args.budget={timeoutMs:90000,maxOutputTokens:800};f.hub.dispatch(f.args);await f.hub.wait(f.args.requestId);
 const effect=f.engine.store.data.codexDiscussionDeliveries[f.args.requestId];effect.reasonCode='native_access_or_binding_unavailable';
 assert.deepEqual((await f.hub.recoverUndispatched()).recovered,[]);offline=false;enableLoadedRecovery(f);
 assert.deepEqual((await f.hub.recoverUndispatched({requestIds:['another-request']})).recovered,[]);
 assert.deepEqual((await f.hub.recoverUndispatched({requestIds:[f.args.requestId]})).recovered,[f.args.requestId]);await f.hub.wait(f.args.requestId);assert.equal(f.counters.answer,1);
 effect.undispatched=true;effect.uncertainOutcome=true;assert.deepEqual((await f.hub.recoverUndispatched({requestIds:[f.args.requestId]})).recovered,[]);
 assert.equal(f.counters.answer,1);
});
