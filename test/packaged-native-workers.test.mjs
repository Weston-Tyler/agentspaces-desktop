import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'as-worker-'));
  const resources = join(root, 'Desktop Resources');
  const node = join(resources, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
  mkdirSync(dirname(node), {recursive:true});
  writeFileSync(node, 'fixture only');
  const env = {HOME:root, USERPROFILE:root, AGENTSPACES_HOST_CONFIG:'', AGENTSPACES_COMPANION_HOST:'local',
    AGENTSPACES_LOCAL_SSH_ALIAS:'', AGENTSPACES_COMPANION_ROLE:'primary', AGENTSPACES_NODE_BINARY:node};
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    delete process.versions.electron;
    delete process.resourcesPath;
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, {recursive:true, force:true});
  });
  return {root, node, packaged() {
    process.versions.electron = '44.0.0';
    process.resourcesPath = resources;
  }};
}

test('local reply fallback names the bundled Node worker under Electron and the current Node when headless', async t => {
  const f = fixture(t);
  const {replyFallbackFor} = await import('../app/reply-fallback.mjs');
  const nativeThreadId = randomUUID();
  const source = {id:'codex@local:' + nativeThreadId, nativeThreadId, provider:'codex', host:'local', scopeId:'scope', account:'owner'};
  const configPath = join(f.root, 'native-connections', 'own', 'participant.json');
  const identity = {...source, sessionId:source.id};
  mkdirSync(dirname(configPath), {recursive:true});
  writeFileSync(configPath, JSON.stringify({...identity, token:'fixture-token'}), {mode:0o600});
  const engine = {
    store:{root:f.root, data:{nativeSourceBindings:{own:{configPath, identity}}}},
    permissions:() => ({enrolled:true, content:true, share:true, retrieve:true}),
    connector:() => identity,
  };
  const args = {discussionId:randomUUID(), messageId:randomUUID(), requestId:'fixture-request'};
  const command = () => replyFallbackFor(engine, source, args).trim().split('\n').at(-1);
  assert.ok(command().includes(process.execPath));
  f.packaged();
  assert.ok(command().includes(f.node));
  assert.ok(!command().includes(process.execPath));
  assert.ok(!command().includes('fixture-token'));
});

test('Grok setup records and returns the packaged Node worker for native process verification', {skip:process.platform !== 'linux'}, async t => {
  const f = fixture(t);
  const {Store} = await import('../app/store.mjs');
  const {Engine} = await import('../app/engine.mjs');
  const {startServer} = await import('../app/server.mjs');
  const root = join(f.root, 'workspace');
  const engine = new Engine(new Store(root), {diagnostics:() => ({}), close() {}}, {
    nativeFactory:() => { throw Error('No native work permitted'); },
  });
  engine.workspace.index = {fixture:false, profile:{active:true, id:'scope', account:'owner', hosts:['local'],
    providers:['grok'], policy:'local-retrieval'}, sessions:[], nodes:[], edges:[]};
  const app = await startServer({root, port:0, engine, desktopDiscovery:false, backgroundNative:false});
  try {
    const configPath = join(f.root, '.agentspaces-desktop-native', 'automatic', 'grok', 'device.json');
    mkdirSync(dirname(configPath), {recursive:true, mode:0o700});
    f.packaged();
    const res = await fetch(app.address + '/api/native/grok/setup', {
      method:'POST', headers:{Authorization:'Bearer ' + app.admin, 'Content-Type':'application/json'},
      body:JSON.stringify({nativeExecutable:process.execPath, nativeVersion:'1.0.92', configPath}),
    });
    assert.equal(res.status, 200);
    const device = await res.json();
    assert.equal(device.nodeExecutable, realpathSync(f.node));
    assert.equal(app.sourceBindings.device(device.token).nodeExecutable, device.nodeExecutable);
    assert.equal(engine.modelCalls, 0);
  } finally {
    await app.close();
  }
});
