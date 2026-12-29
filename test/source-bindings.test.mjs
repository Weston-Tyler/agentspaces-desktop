import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, mkdirSync, symlinkSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { SourceBindings } from "../app/source-bindings.mjs";
import { Engine } from "../app/engine.mjs";
import { Store } from "../app/store.mjs";

const thread = "00000000-0000-4000-8000-000000000001", nativeSessionId = "00000000-0000-4000-8000-000000000002";
function fixture(t, { known = true, resolveMetadata = async () => null } = {}) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "agentspaces-bindings-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  const engine = new Engine(new Store(root), { diagnostics: () => ({ status: "disconnected" }) }, { nativeFactory: () => { throw new Error("No native/model call allowed"); } });
  engine.workspace.index = { schema: 1, fixture: false, profile: { id: "owned-scope", active: true, account: "owner-boundary", hosts: ["local", "remote"], providers: ["codex", "claude"], policy: "local-retrieval", indexFiles: true, roots: {}, exclusions: {} }, nodes: [{ id: "host:remote", kind: "host", host: "remote" }], edges: [], sessions: [] };
  const source = { id: "claude@remote:" + thread, nativeThreadId: thread, host: "remote", provider: "claude", cwd: "/home/owner/work", account: "owner-boundary", scopeId: "owned-scope", fixture: false, status: "current", title: "Native metadata", sourceVersion: "1" };
  if (known) { engine.workspace.restore([source]); engine.workspace.index.sessions.push(source); }
  const service = new SourceBindings(engine, { root, address: "http://127.0.0.1:43127", resolveMetadata });
  const issued = service.issueDevice({ host: "remote", provider: "claude" });
  return { root, engine, service, source, device: issued };
}
test("registration device is host/provider-bound and cannot authenticate as any content connector", t => {
  const f = fixture(t); const device = f.service.device(f.device.token);
  assert.equal(device.role, "native-registration-only"); assert.equal(device.host, "remote"); assert.equal(device.provider, "claude");
  assert.ok(!JSON.stringify(f.engine.store.data.nativeRegistrationDevices).includes(f.device.token));
  assert.throws(() => f.engine.connector(f.device.token), /denied/);
  assert.throws(() => f.service.issueDevice({ host: "other", provider: "claude" }));
  f.engine.workspace.index.profile.active = false;
  assert.throws(() => f.service.device(f.device.token), { code: "native_registration_scope_unavailable" });
});
test('Grok registration requires the exact live observation, including when a connector already exists', {skip:process.platform !== 'linux'}, async t => {
  const f = fixture(t);
  const config = f.service.issueGrokDevice({
    nativeExecutable:'/fixture/grok', nodeExecutable:'/fixture/node', nativeVersion:'1.0.88',
    entry:'/fixture/bootstrap.mjs', configPath:'/fixture/device.json',
  });
  const id = 'grok@local:' + thread;
  f.service.observeGrok = async ({ pid, nativeThreadId }) => pid === 7 ? {
    nativeObserved:true, nativeThreadId, cwd:'/fixture/work', host:'local', provider:'grok',
  } : null;
  const proof = { nativeThreadId:thread, sourceProof:{ kind:'grok-stdio', mcpPid:7 } };
  await assert.rejects(f.service.register(config.token,{nativeThreadId:thread}), {code:'grok_native_session_required'});
  await assert.rejects(f.service.register(f.device.token,{...proof,provider:'grok'}), {code:'native_registration_device_identity_mismatch'});
  const bound = await f.service.register(config.token,proof);
  assert.equal(bound.sessionId,id);
  assert.equal((await f.service.register(config.token,proof)).token,bound.token);
  await assert.rejects(f.service.register(config.token,{...proof,sourceProof:{...proof.sourceProof,mcpPid:8}}), {code:'grok_native_session_required'});
  f.engine.grant(id,{share:false});
  await assert.rejects(f.service.register(config.token,proof), {code:'native_registration_source_revoked'});
});
test('a running workspace inventory preserves newly enabled Grok setup', {skip:process.platform !== 'linux'}, async t => {
  const f = fixture(t);
  f.engine.probe = async () => {
    assert(f.engine.workspace.running);
    if (!f.engine.workspace.index.profile.providers.includes('grok')) {
      f.service.issueGrokDevice({
        nativeExecutable:'/fixture/grok', nodeExecutable:'/fixture/node', nativeVersion:'1.0.88',
        entry:'/fixture/bootstrap.mjs', configPath:'/fixture/device.json',
      });
    }
  };
  await f.engine.workspace.scan(f.engine.workspace.index.profile,{catalogOnly:true});
  assert(f.engine.workspace.index.profile.providers.includes('grok'));
  // A later explicit provider restriction is still honored.
  await f.engine.workspace.scan({...f.engine.workspace.index.profile,providers:['codex','claude']},{catalogOnly:true});
  assert(!f.engine.workspace.index.profile.providers.includes('grok'));
});
test('Grok upgrades preserve loaded device credentials, approved runtimes and source sharing blocks', {skip:process.platform !== 'linux'}, async t => {
  const f = fixture(t), configPath = join(f.root,'grok-device.json');
  const options = {nativeExecutable:'/fixture/grok-1.0.88',nodeExecutable:'/fixture/node',nativeVersion:'1.0.88',entry:'/fixture/old/bootstrap.mjs',configPath};
  const first = f.service.issueGrokDevice(options);
  writeFileSync(configPath,JSON.stringify(first),{mode:0o600});
  const id = 'grok@local:' + thread;
  f.service.observeGrok = async ({nativeThreadId}) => ({nativeObserved:true,nativeThreadId,cwd:'/fixture/work',host:'local',provider:'grok'});
  const proof = {nativeThreadId:thread,sourceProof:{kind:'grok-stdio',mcpPid:7}};
  const bound = await f.service.register(first.token,proof);
  const updated = f.service.issueGrokDevice({...options,nativeExecutable:'/fixture/grok-1.0.92',nativeVersion:'1.0.92',entry:'/fixture/new/bootstrap.mjs'});
  assert.equal(updated.token,first.token);
  const device = f.service.device(first.token);
  assert.deepEqual(device.entries,['/fixture/new/bootstrap.mjs','/fixture/old/bootstrap.mjs']);
  assert.equal(device.nativeRuntimes.length,2);
  const current = {...options,nativeExecutable:'/fixture/grok-1.0.97',nativeVersion:'1.0.97',entry:'/fixture/current/bootstrap.mjs'};
  assert.equal(f.service.issueGrokDevice(current).token,first.token);
  const upgraded = f.service.device(first.token);
  assert.deepEqual(upgraded.entries,[current.entry,...device.entries]);
  assert.deepEqual(upgraded.nativeRuntimes.map(r=>r.version).sort(),['1.0.88','1.0.92','1.0.97']);
  assert.throws(()=>f.service.issueGrokDevice({...current,nativeVersion:'9.9.9'}),{code:'grok_device_setup_unavailable'});
  assert.equal((await f.service.register(first.token,proof)).token,bound.token);
  f.engine.grant(id,{share:false});
  f.service.issueGrokDevice(options);
  await assert.rejects(f.service.register(first.token,proof),{code:'native_registration_source_revoked'});
  // An explicit device revocation is never revived by finding an old private file.
  delete f.engine.store.data.nativeRegistrationDevices[createHash('sha256').update(first.token).digest('hex')];
  assert.notEqual(f.service.issueGrokDevice(options).token,first.token);
  assert.throws(()=>f.service.device(first.token),{code:'native_registration_device_revoked'});
});
test("known native source creates private source-only configuration and idempotently reuses its connector", async t => {
  const f = fixture(t), input = { nativeThreadId: thread, cwd: f.source.cwd, observedProcess: 123 };
  const first = await f.service.register(f.device.token, input), second = await f.service.register(f.device.token, input);
  assert.equal(first.cached, false); assert.equal(second.cached, true); assert.equal(first.token, second.token); assert.equal(first.configPath, second.configPath);
  assert.equal(Object.keys(f.engine.store.data.connectors).length, 1);
  assert.deepEqual(JSON.parse(readFileSync(first.configPath, "utf8")), first.config);
  assert.equal(first.config.nativeThreadId, thread); assert.equal(first.config.sessionId, f.source.id);
  assert.ok(first.attribution.includes("not cryptographically verified"));
  assert.ok(!JSON.stringify(f.engine.store.data.nativeSourceBindings).includes(first.token));
  const restarted = new SourceBindings(f.engine, { root: f.root, address: "http://127.0.0.1:43127" });
  assert.equal((await restarted.register(f.device.token, input)).token, first.token);
});
test("wrong host/provider/cwd and excluded or account-mismatched sources cannot mint a connector", async t => {
  const f = fixture(t);
  await assert.rejects(f.service.register(f.device.token, { nativeThreadId: thread, host: "local" }));
  await assert.rejects(f.service.register(f.device.token, { nativeThreadId: thread, provider: "codex" }));
  await assert.rejects(f.service.register(f.device.token, { nativeThreadId: thread, cwd: "/different" }), { code: "native_registration_source_cwd_mismatch" });
  f.engine.workspace.index.profile.exclusions.remote = ["/home/owner/work"];
  await assert.rejects(f.service.register(f.device.token, { nativeThreadId: thread }), { code: "native_registration_source_excluded" });
  f.engine.workspace.index.profile.exclusions = {}; f.source.account = "another-account";
  await assert.rejects(f.service.register(f.device.token, { nativeThreadId: thread }), { code: "native_registration_source_scope_denied" });
  assert.equal(Object.keys(f.engine.store.data.connectors).length, 0);
});
test("incomplete Claude catalog rows recover through owning native metadata", async t => {
  const observations = [];
  const f = fixture(t, { resolveMetadata: async input => {
    observations.push(input);
    return { nativeThreadId: thread, cwd: "/home", host: "remote", provider: "claude", nativeObserved: true };
  } });
  f.source.cwd = null;
  f.engine.workspace.index.sessions[0].cwd = null;
  const registered = await f.service.register(f.device.token, {
    nativeThreadId: thread,
    workingCwd: "/home/owner/working-folder",
    sourceProof: { kind: "claude-lifecycle" },
  });
  assert.equal(registered.sourceCwd, "/home");
  assert.equal(f.engine.session(f.source.id).cwd, "/home");
  assert.equal(observations.length, 1);
  assert.equal(observations[0].cwd, undefined);
  assert.equal((await f.service.register(f.device.token, { nativeThreadId: thread })).cached, true);
  assert.equal(observations.length, 1);

  f.engine.probe = async () => {};
  f.engine.tools = [{host:"remote",provider:"claude",adapterCompatible:true}];
  f.engine.nativeFactory = () => ({
    open: async () => {},
    close() {},
    discover: async () => ({ sessions: [{ nativeThreadId: thread, cwd: null }], nextCursor: null }),
  });
  await f.engine.workspace.scan(f.engine.workspace.index.profile, {catalogOnly:true});
  assert.equal(f.engine.session(f.source.id).cwd, "/home");
  assert.equal((await f.service.register(f.device.token, { nativeThreadId: thread })).cached, true);
  assert.equal(observations.length, 1);
});

test("unknown, missing or client-only observation remains pending with no source/grant promotion", async t => {
  for (const resolveMetadata of [async () => null, async () => ({ nativeThreadId: thread, cwd: "/home/owner/work", host: "remote", provider: "claude" }), async () => { throw new Error("PRIVATE provider diagnostic"); }]) {
    const f = fixture(t, { known: false, resolveMetadata });
    await assert.rejects(f.service.register(f.device.token, { nativeThreadId: thread, cwd: "/home/owner/work" }), { code: "source_pending" });
    assert.equal(f.engine.catalog.length, 0); assert.equal(f.engine.workspace.index.sessions.length, 0); assert.equal(Object.keys(f.engine.store.data.connectors).length, 0); assert.deepEqual(f.engine.store.data.grants, {});
  }
});
test("native observation adds owning derived metadata while retaining current scope and source denials", async t => {
  const observed = { nativeObserved: true, nativeThreadId: thread, cwd: "/home/owner/work", host: "remote", provider: "claude", sourceVersion: "native-revision" };
  const f = fixture(t, { known: false, resolveMetadata: async () => observed });
  const result = await f.service.register(f.device.token, { nativeThreadId: thread });
  assert.equal(f.engine.catalog.length, 1); assert.equal(f.engine.workspace.index.sessions[0].sourceVersion, "native-revision");
  assert.ok(f.engine.workspace.index.nodes.some(node => node.kind === "session" && node.nativeThreadId === thread));
  assert.equal(result.config.nativeThreadId, thread); assert.deepEqual(f.engine.store.data.grants, {}, "registration never overrides explicit grant storage");
  const g = fixture(t, { known: false, resolveMetadata: async () => observed });
  g.engine.store.data.grants["claude@remote:" + thread] = { enrolled: false };
  await assert.rejects(g.service.register(g.device.token, { nativeThreadId: thread }), { code: "native_registration_source_revoked" });
  assert.equal(g.engine.catalog.length, 0); assert.equal(Object.keys(g.engine.store.data.connectors).length, 0);
});
test("native session tree identifier is resolved explicitly and never guessed as a thread UUID", async t => {
  let request;
  const f = fixture(t, { known: false, resolveMetadata: async args => { request = args; return { nativeObserved: true, nativeThreadId: thread, nativeSessionId, host: "remote", provider: "claude", cwd: "/home/owner/work" }; } });
  const result = await f.service.register(f.device.token, { nativeSessionId });
  assert.equal(request.nativeThreadId, undefined); assert.equal(request.nativeSessionId, nativeSessionId);
  assert.equal(result.nativeThreadId, thread); assert.notEqual(result.nativeThreadId, nativeSessionId);
  const g = fixture(t, { known: false, resolveMetadata: async () => ({ nativeObserved: true, nativeThreadId: nativeSessionId, host: "remote", provider: "claude", cwd: "/home/owner/work" }) });
  await assert.rejects(g.service.register(g.device.token, { nativeSessionId }), { code: "source_pending" });
});
test("source/token revocation is honored and registration devices cannot undo it", async t => {
  const f = fixture(t), first = await f.service.register(f.device.token, { nativeThreadId: thread });
  delete f.engine.store.data.connectors[createHash("sha256").update(first.token).digest("hex")];
  await assert.rejects(f.service.register(f.device.token, { nativeThreadId: thread }), { code: "source_connector_revoked" });
  assert.equal(Object.keys(f.engine.store.data.connectors).length, 0);
  const g = fixture(t); g.engine.grant(g.source.id, { enrolled: false });
  await assert.rejects(g.service.register(g.device.token, { nativeThreadId: thread }), { code: "native_registration_source_revoked" });
});
test("scope change during resolution and linked private parents cannot authorize registration", async t => {
  const f = fixture(t, { known: false });
  f.service.resolveMetadata = async () => { f.engine.workspace.index.profile.account = "changed-owner"; return { nativeObserved: true, nativeThreadId: thread, cwd: "/home/owner/work", host: "remote", provider: "claude" }; };
  await assert.rejects(f.service.register(f.device.token, { nativeThreadId: thread }), { code: "native_registration_device_revoked" });
  assert.equal(f.engine.catalog.length, 0);
  const g = fixture(t), outside = join(g.root, "outside"); mkdirSync(outside);
  symlinkSync(outside, join(g.root, "native-connections"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(g.service.register(g.device.token, { nativeThreadId: thread }), /unlinked/); assert.equal(Object.keys(g.engine.store.data.connectors).length, 0);
});
test("changed loopback address cannot recreate a deliberately revoked source connector", async t => {
  const f = fixture(t), first = await f.service.register(f.device.token, { nativeThreadId: thread });
  delete f.engine.store.data.connectors[createHash("sha256").update(first.token).digest("hex")];
  const restarted = new SourceBindings(f.engine, { root: f.root, address: "http://127.0.0.1:43128" });
  await assert.rejects(restarted.register(f.device.token, { nativeThreadId: thread }), { code: "source_connector_revoked" });
  assert.equal(Object.keys(f.engine.store.data.connectors).length, 0);
});
test("concurrent wrong-cwd registration cannot inherit another request's scoped connector", async t => {
  let release, observations = 0; const gate = new Promise(resolve => { release = resolve; });
  const f = fixture(t, { known: false, resolveMetadata: async () => { observations++; await gate; return { nativeObserved: true, nativeThreadId: thread, host: "remote", provider: "claude", cwd: "/home/owner/work" }; } });
  const valid = f.service.register(f.device.token, { nativeThreadId: thread, cwd: "/home/owner/work" });
  const wrong = f.service.register(f.device.token, { nativeThreadId: thread, cwd: "/different" });
  const refusal = assert.rejects(wrong, { code: "native_registration_source_cwd_mismatch" });
  release(); await valid; await refusal;
  assert.equal(observations, 2); assert.equal(Object.keys(f.engine.store.data.connectors).length, 1);
});
test('background discovery cannot erase a source that self-registers while inventory is running', async t => {
  const observed={nativeObserved:true,nativeThreadId:thread,cwd:'/home/owner/work',host:'remote',provider:'claude',sourceVersion:'registered-during-scan'};
  const f=fixture(t,{known:false,resolveMetadata:async()=>observed});let registered,room;
  f.engine.probe=async()=>{
    if(registered)return;
    registered=await f.service.register(f.device.token,{nativeThreadId:thread});
    room=f.engine.discussions.create({title:'Registration race fixture',sessionIds:[registered.sessionId],agentInitiation:true,selfRegistration:true});
  };
  await f.engine.workspace.scan(f.engine.workspace.index.profile,{continuePages:true,catalogOnly:true});
  assert.equal(f.engine.session(registered.sessionId).nativeThreadId,thread);
  assert.equal(f.engine.workspace.index.sessions.some(s=>s.id===registered.sessionId),true);
  assert.equal(f.engine.discussions.context(room.id,f.engine.connector(registered.token)).available,true);
  // A prior affected installation can recover missing derived metadata from its
  // exact retained source binding without issuing a grant or starting a model.
  f.engine.workspace.index.sessions=[];f.engine.catalog=[];
  // A later incomplete first page must also retain registered metadata.
  await f.engine.workspace.scan(f.engine.workspace.index.profile,{catalogOnly:true});
  assert.equal(f.engine.discussions.context(room.id,f.engine.connector(registered.token)).available,true);
});

test('working-directory changes and service restart retain canonical source, grants and connector', async t => {
  const f = fixture(t), before = structuredClone(f.engine.store.data.grants);
  const first = await f.service.register(f.device.token, { nativeThreadId: thread, workingCwd: '/home/owner/one' });
  assert.equal(first.sourceCwd, f.source.cwd);
  const restarted = new SourceBindings(f.engine, { root: f.root, address: 'http://127.0.0.1:43127' });
  const next = await restarted.register(f.device.token, { nativeThreadId: thread, workingCwd: '/home/owner/two' });
  assert.equal(next.token, first.token);
  assert.equal(next.cached, true);
  assert.equal(next.sourceCwd, f.source.cwd);
  assert.equal(f.engine.session(f.source.id).cwd, '/home/owner/work');
  assert.deepEqual(f.engine.store.data.grants, before);
  assert.equal(Object.keys(f.engine.store.data.connectors).length, 1);
});

test('working-directory hints cannot bypass invalid paths, exclusions, source or connector revocation', async t => {
  const f = fixture(t);
  for (const workingCwd of [null, 12, '', 'relative', '/too-long/' + 'x'.repeat(4096), '/bad\0path']) {
    await assert.rejects(f.service.register(f.device.token, { nativeThreadId: thread, workingCwd }), { code: 'native_registration_working_cwd_invalid' });
  }
  f.engine.workspace.index.profile.exclusions.remote = ['/home/owner/private'];
  await assert.rejects(f.service.register(f.device.token, { nativeThreadId: thread, workingCwd: '/home/owner/private/child' }), { code: 'native_registration_source_excluded' });
  const first = await f.service.register(f.device.token, { nativeThreadId: thread, workingCwd: '/home/owner/allowed' });
  delete f.engine.store.data.connectors[createHash('sha256').update(first.token).digest('hex')];
  await assert.rejects(f.service.register(f.device.token, { nativeThreadId: thread, workingCwd: '/home/owner/other' }), { code: 'source_connector_revoked' });
  const g = fixture(t); g.engine.grant(g.source.id, { retrieve: false });
  await assert.rejects(g.service.register(g.device.token, { nativeThreadId: thread, workingCwd: '/home/owner/other' }), { code: 'native_registration_source_revoked' });
  const unknown = fixture(t, { known: false });
  await assert.rejects(unknown.service.register(unknown.device.token, { nativeThreadId: thread, workingCwd: '/home/owner/allowed' }), { code: 'source_pending' });
  assert.equal(unknown.engine.catalog.length, 0);
});

test('already loaded managed clients reconnect across cwd changes without changing their protocol or grants', async t => {
  const f = fixture(t), input = cwd => ({nativeThreadId:thread,cwd,sourceProof:{kind:'claude-lifecycle'}});
  const first = await f.service.register(f.device.token, input('/home/owner/project-one'));
  const next = await f.service.register(f.device.token, input('/home/owner/project-two'));
  assert.equal(next.token, first.token); assert.equal(next.cached, true);
  assert.equal(next.sourceCwd, '/home/owner/work');
  assert.equal(f.engine.session(f.source.id).cwd, '/home/owner/work');
  f.engine.workspace.index.profile.exclusions.remote = ['/home/owner/private'];
  await assert.rejects(f.service.register(f.device.token, input('/home/owner/private')), {code:'native_registration_source_excluded'});
  // A self-reported protocol marker cannot supply an unknown source identity.
  await assert.rejects(f.service.register(f.device.token, {...input('/home/owner/project-two'),nativeThreadId:nativeSessionId}), {code:'source_pending'});
  f.engine.grant(f.source.id, {share:false});
  await assert.rejects(f.service.register(f.device.token, input('/home/owner/project-three')), {code:'native_registration_source_revoked'});
});

test('Codex lifecycle folders also remain separate from the independently resolved native session', async t => {
  const f = fixture(t, {known:false,resolveMetadata:async()=>({nativeObserved:true,nativeThreadId:thread,nativeSessionId,host:'remote',provider:'codex',cwd:'/home/owner/origin'})});
  const device = f.service.issueDevice({host:'remote',provider:'codex'});
  const first = await f.service.register(device.token,{nativeSessionId,cwd:'/home/owner/live-one',sourceProof:{kind:'codex-lifecycle'}});
  const next = await f.service.register(device.token,{nativeThreadId:thread,workingCwd:'/home/owner/live-two'});
  assert.equal(next.token,first.token);assert.equal(next.sourceCwd,'/home/owner/origin');
  assert.equal(f.engine.session(first.sessionId).provider,'codex');
  assert.equal(f.engine.catalog.length,1);assert.deepEqual(f.engine.store.data.grants,{});
});

test('an exclusion added during metadata resolution refuses a folder hint before catalog or connector writes', async t => {
  let release;
  const gate = new Promise(resolve=>{release=resolve;});
  const f = fixture(t,{known:false,resolveMetadata:async()=>{await gate;return {nativeObserved:true,nativeThreadId:thread,host:'remote',provider:'claude',cwd:'/home/owner/origin'};}});
  const pending = f.service.register(f.device.token,{nativeThreadId:thread,workingCwd:'/home/owner/live'});
  f.engine.workspace.index.profile = {...f.engine.workspace.index.profile,exclusions:{remote:['/home/owner/live']}};
  release();
  await assert.rejects(pending,{code:'native_registration_source_excluded'});
  assert.equal(f.engine.catalog.length,0);assert.equal(Object.keys(f.engine.store.data.connectors).length,0);
});

test("Antigravity opt-in binds one signed hook call to one chat and checks revocation",async t=>{
  const {generateKeyPairSync,sign,randomBytes}=await import('node:crypto');
  const f=fixture(t);
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const hookKey=publicKey.export({format:'der',type:'spki'}).toString("base64");
  const device=f.service.issueAntigravityDevice({host:"remote",hookKey});
  assert.throws(()=>f.service.issueDevice({host:'remote',provider:'antigravity'}));
  assert.throws(()=>f.service.issueAntigravityDevice({host:'remote',hookKey:'other'}));
  function request(issuedAt=Date.now()){
    const nonce=randomBytes(32).toString("hex"),workingCwd="/fixture/project";
    const signature=sign(null,Buffer.from(JSON.stringify(['antigravity-hook','remote',thread,workingCwd,issuedAt,nonce])),privateKey).toString('base64');
    return {nativeThreadId:thread,workingCwd,sourceProof:{kind:'antigravity-hook',issuedAt,nonce,signature}};
  }
  const invalid={code:'antigravity_native_session_required'};
  for (const input of [{nativeThreadId:thread},{...request(),nativeThreadId:nativeSessionId},
    {...request(),workingCwd:'/other'},request(Date.now()-120000),request(Date.now()+120000)])
    await assert.rejects(f.service.register(device.token,input),invalid);
  assert(!f.engine.catalog.some(s=>s.provider==="antigravity"));
  await assert.rejects(f.service.register(device.token,{...request(),existingOnly:true}),invalid);
  const input=request(),first=await f.service.register(device.token,input);
  const row=f.engine.session(first.sessionId);
  assert(Number.isFinite(Date.parse(row.updatedAt)));
  row.updatedAt='2001-01-01T00:00:00.000Z';
  await f.service.register(device.token,{...request(),existingOnly:true});
  assert.equal(row.updatedAt,'2001-01-01T00:00:00.000Z');
  await f.service.register(device.token,request());
  assert(Date.parse(row.updatedAt)>Date.parse('2001-01-01'));
  assert.equal(first.sessionId,'antigravity@remote:'+thread);
  assert.equal(first.provider,'antigravity');
  await assert.rejects(f.service.register(device.token,input),invalid);
  const reopened=new SourceBindings(f.engine,{root:f.root,address:"http://127.0.0.1:43127"});
  await assert.rejects(reopened.register(device.token,input),invalid);
  assert.equal((await f.service.register(device.token,request())).token,first.token);
  f.engine.grant(first.sessionId,{share:false});
  await assert.rejects(f.service.register(device.token,request()),{code:'native_registration_source_revoked'});
  f.engine.workspace.index.profile.providers=['claude','codex'];
  assert.throws(()=>f.service.device(device.token),{code:'native_registration_device_revoked'});
});

test('only a signed Hub start after local opt-in enables a new chat, preserving the original pairing and scope',async t=>{
  const {generateKeyPairSync,sign,randomBytes,randomUUID}=await import('node:crypto');
  const {createAntigravityQueue}=await import('../app/antigravity-queue.mjs');
  const f=fixture(t,{known:false}),{privateKey,publicKey}=generateKeyPairSync('ed25519');
  const hookKey=publicKey.export({format:'der',type:'spki'}).toString('base64');
  const device=f.service.issueAntigravityDevice({host:'remote',hookKey});
  const deviceKey=createHash('sha256').update(device.token).digest('hex');
  const since=Date.now()-100;
  const make=(nativeThreadId=thread,kind='antigravity-hub-start',startedAt=Date.now())=>{
    const nonce=randomBytes(32).toString('hex'),workingCwd='/fixture/example',issuedAt=Date.now();
    const fields=[kind,device.host,nativeThreadId,workingCwd,issuedAt,nonce];
    const app=kind==='antigravity-hub-start';
    if(app)fields.push(startedAt);
    return {nativeThreadId,workingCwd,sourceProof:{kind,issuedAt,nonce,...(app?{startedAt}:{}),
      signature:sign(null,Buffer.from(JSON.stringify(fields)),privateKey).toString('base64')}};
  };
  const register=body=>f.service.register(device.token,body);
  const denied={code:'antigravity_native_session_required'};
  await assert.rejects(register(make()),denied);
  assert.equal(f.engine.catalog.length,0);
  const prior=await register(make(nativeSessionId,'antigravity-hook'));
  const config={threads:[],host:'remote',enabledAt:since,newChats:{deviceKey,since}};
  const q=f.engine.antigravityQueue=createAntigravityQueue(f.engine,config);
  assert.equal(q.claim(),null);
  assert.equal(q.ready(prior.sessionId),false);
  await assert.rejects(register(make(thread,undefined,since-1)),denied);
  const forged=make(); forged.sourceProof.startedAt--;
  await assert.rejects(register(forged),denied);
  const spoof=make(thread,'antigravity-hook');spoof.sourceProof.kind='antigravity-hub-start';spoof.sourceProof.startedAt=Date.now();
  await assert.rejects(register(spoof),denied);
  const input=make(),first=await register(input);
  await assert.rejects(register(input),denied);
  assert.equal(q.ready(first.sessionId),true);
  assert.equal((await register(make())).token,first.token);
  assert.equal((await register(make(thread,'antigravity-hook'))).token,first.token);
  const again=createAntigravityQueue(f.engine,config);again.claim();
  assert.equal(again.ready(first.sessionId),true);
  assert.equal(again.ready(prior.sessionId),false);
  const blocked=randomUUID();
  f.engine.store.data.grants['antigravity@remote:'+blocked]={share:false};
  await assert.rejects(register(make(blocked)),{code:'native_registration_source_revoked'});
  assert(!f.engine.catalog.some(s=>s.nativeThreadId===blocked));
  f.engine.workspace.index.profile.exclusions.remote=['/fixture'];
  assert.equal(q.ready(first.sessionId),false);
  f.engine.workspace.index.profile.exclusions.remote=[];
  assert.equal(q.ready(first.sessionId),true);
  f.service.issueAntigravityDevice({host:'remote',hookKey});
  assert.equal(q.ready(first.sessionId),false);
});
