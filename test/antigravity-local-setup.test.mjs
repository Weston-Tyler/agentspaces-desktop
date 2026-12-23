import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, symlinkSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const win = process.platform === 'win32';
const supported = ['win32', 'linux'].includes(process.platform);
const address = 'http://127.0.0.1:1234';
const read = path => JSON.parse(readFileSync(path, 'utf8'));
async function fixture(t) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'as-fresh-pair-'));
  const env = { HOME:home, USERPROFILE:home, LOCALAPPDATA:join(home,'AppData','Local'),
    AGENTSPACES_HOST_CONFIG:'', AGENTSPACES_COMPANION_HOST:'local', AGENTSPACES_LOCAL_SSH_ALIAS:'' };
  const previous = Object.fromEntries(Object.keys(env).map(k => [k,process.env[k]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [k,v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    rmSync(home, {recursive:true,force:true});
  });
  assert.equal(homedir(), home);
  const {SourceBindings} = await import('../app/source-bindings.mjs');
  const {localAntigravityStatus, installLocalAntigravity} = await import('../app/antigravity-local-setup.mjs');
  const binary = win ? join(home,'AppData','Local','agy','bin','agy.exe') : join(home,'.local','bin','agy');
  const config = join(home,'.agentspaces-desktop-native','automatic','antigravity','device.json');
  const dir = join(home,'.gemini','config'), mcp = join(dir,'mcp_config.json'), hooks = join(dir,'hooks.json');
  mkdirSync(dir,{recursive:true,mode:0o700});
  const profile = {active:true,policy:'local-retrieval',hosts:['local'],providers:['codex'],id:'one',account:'fixture'};
  const engine = {store:{data:{},save(){}},workspace:{index:{profile},save(){}}};
  const sourceBindings = new SourceBindings(engine,{root:home,address});
  const status = () => localAntigravityStatus({sourceBindings});
  const install = (extra={}) => installLocalAntigravity({sourceBindings,address,...extra});
  const prepare = () => {
    mkdirSync(dirname(binary),{recursive:true,mode:0o700});
    writeFileSync(binary,'#!/bin/sh\ntouch "' + join(home,'launched') + '"\n',{mode:0o700});
  };
  return {home,binary,config,mcp,hooks,profile,sourceBindings,status,install,prepare,devices:engine.store.data.nativeRegistrationDevices};
}

test('fresh local setup uses the official CLI location and preserves review and unrelated tools', {skip:!supported}, async t => {
  const f = await fixture(t);
  assert.equal(f.status().status,'missing');
  f.prepare();
  assert.equal(f.status().status,'available');
  assert.equal(f.status().installed,true);
  assert.equal(f.status().paired,false);
  assert.equal(existsSync(f.config),false);
  const review = {command:'existing-review'};
  writeFileSync(f.mcp, JSON.stringify({mcpServers:{'agentspaces-desktop':review}}),{mode:0o600});
  writeFileSync(f.hooks, JSON.stringify({other:{PreInvocation:[]}}),{mode:0o600});
  const result = await f.install();
  assert.equal(result.status,'installed');
  assert.equal(result.nativeSessionsRestarted,false);
  assert.equal(result.liveConnectionVerified,false);
  assert.equal(existsSync(join(f.home,'launched')),false);
  assert.equal(f.status().status,'existing');
  assert.equal(f.status().installed,true);
  assert.equal(f.status().paired,true);
  const device=read(f.config), participant=read(f.mcp).mcpServers['agentspaces-participant'];
  assert.equal(f.sourceBindings.device(device.token).host,'local');
  assert.equal(device.nativeExecutable,realpathSync.native(f.binary));
  assert.equal(device.address,address);
  assert.equal(device.provider,'antigravity');
  assert.deepEqual(read(f.mcp).mcpServers['agentspaces-desktop'],review);
  assert.deepEqual(read(f.hooks).other,{PreInvocation:[]});
  assert.equal(participant.command,process.execPath);
  assert.equal(participant.tools.read_native_inbox.eager,true);
  assert.ok(read(f.hooks)['agentspaces-participant'].PreInvocation.length);
  assert.ok(read(f.hooks)['agentspaces-participant'].PreToolUse.length);
  assert.equal(f.profile.providers.includes('antigravity'),true);
  assert.ok(!JSON.stringify([result,f.status()]).includes(device.token));
  assert.ok(!JSON.stringify([result,f.status()]).includes(f.home));
  await assert.rejects(f.install());
  assert.equal(read(f.config).token,device.token);
  assert.equal(Object.keys(f.devices).length,1);
});

test('a competing pairing, missing consent or mismatched listener cannot be replaced by first-run', {skip:!supported}, async t => {
  const f = await fixture(t);
  f.prepare();
  f.profile.active=false;
  await assert.rejects(f.install());
  f.profile.active=true;
  await assert.rejects(f.install({address:'http://127.0.0.1:4567'}));
  assert.equal(existsSync(f.config),false);
  const hookKey=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'der'}).toString('base64');
  const existing=f.sourceBindings.issueAntigravityDevice({host:'local',hookKey});
  assert.equal(f.status().status,'existing');
  await assert.rejects(f.install());
  assert.equal(f.status().paired,false);
  assert.equal(f.sourceBindings.device(existing.token).hookKey,hookKey);
  assert.equal(existsSync(f.config),false);
});

test('a settings conflict cannot activate a registration, replace another connector or leak secrets', {skip:!supported}, async t => {
  const f = await fixture(t);
  f.prepare();
  const conflict = '{"mcpServers":{"agentspaces-participant":{"command":"existing"}}}';
  writeFileSync(f.mcp,conflict,{mode:0o600});
  await assert.rejects(f.install(), e => !e.message.includes(f.home) && !/[a-f0-9]{64}/.test(e.message));
  assert.equal(readFileSync(f.mcp,'utf8'),conflict);
  assert.equal(existsSync(f.hooks),false);
  assert.equal(existsSync(f.config),false);
  assert.deepEqual(f.devices,{});
  assert.deepEqual(f.profile.providers,['codex']);
});

test('pending first pairing excludes a competing grant and refuses a changed profile', {skip:!supported}, async t => {
  const f = await fixture(t);
  const hookKey=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'der'}).toString('base64');
  let staged = false;
  await assert.rejects(f.sourceBindings.pairFirstLocalAntigravity(hookKey, async device => {
    assert.throws(() => f.sourceBindings.device(device.token));
    assert.throws(() => f.sourceBindings.issueAntigravityDevice({host:'local',hookKey}));
    f.profile.account='different';
    staged=true;
  }));
  assert.ok(staged);
  assert.deepEqual(f.devices,{});
  assert.deepEqual(f.profile.providers,['codex']);
});

test('an unsuccessful save leaves no usable in-memory registration', {skip:!supported}, async t => {
  const f = await fixture(t);
  const hookKey=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'der'}).toString('base64');
  f.sourceBindings.engine.store.save = () => { throw Error('store unavailable'); };
  await assert.rejects(f.sourceBindings.pairFirstLocalAntigravity(hookKey, async () => {}));
  assert.deepEqual(f.devices,{});
  assert.deepEqual(f.profile.providers,['codex']);
});

test('the owner setup screen pairs one inert local CLI without opening a chat or returning device data', {skip:!supported}, async t => {
  const f = await fixture(t);
  f.prepare();
  const {Store} = await import('../app/store.mjs');
  const {Engine} = await import('../app/engine.mjs');
  const {FabricAdapter} = await import('../app/fabric.mjs');
  const {startServer} = await import('../app/server.mjs');
  const root = join(f.home, 'companion');
  const engine = new Engine(new Store(root), new FabricAdapter({stateRoot:root}));
  engine.probe = async () => [];
  engine.nativeFactory = () => ({async open(){},async discover(){return {sessions:[],cursor:null};},close(){}});
  const app = await startServer({root,engine,port:0,desktopDiscovery:true,backgroundNative:false,
    automaticInstallLocal:async () => assert.fail('No other connector should be configured')});
  try {
    await app.desktopDiscovery.promise;
    const page = await fetch(app.address);
    const headers = {Cookie:page.headers.get('set-cookie').split(';')[0], Origin:app.address,
      'X-AgentSpaces':'local-companion','Content-Type':'application/json'};
    const setup = async body => {
      const response = await fetch(app.address+'/api/desktop/setup',{method:'POST', headers,body:JSON.stringify(body)});
      const value = await response.json();
      assert.equal(response.status,200);
      assert.ok(!JSON.stringify(value).includes(f.home));
      assert.doesNotMatch(JSON.stringify(value),/device\.json|hookKey|[a-f0-9]{64}/);
      return value;
    };
    const first = await setup({action:'status'});
    assert.equal(first.apps.find(a => a.provider==='antigravity').reason,'available');
    assert.equal(existsSync(f.config),false);
    const connect={action:'connect',provider:'antigravity',allowSharedChats:true};
    const connected = await setup(connect);
    assert.equal(connected.status,'configured');
    const cli = connected.apps.find(a => a.provider==='antigravity');
    assert.equal(cli.configured,true);
    assert.equal(cli.registered,0);
    assert.deepEqual(engine.workspace.index.profile.providers,['antigravity']);
    assert.equal(read(f.config).address,app.address);
    const token = read(f.config).token;
    assert.equal((await setup(connect)).status,'configured');
    assert.equal(read(f.config).token,token);
    assert.equal(engine.modelCalls,0);
    assert.equal(existsSync(join(f.home,'launched')),false);
  } finally {
    await app.close();
  }
});

async function addNative(f, provider) {
  const {installOnCurrentHost} = await import('../app/native-auto-install.mjs');
  const {dependencyVersions} = await import('../app/dependency-versions.mjs');
  const result = await installOnCurrentHost({
    home:f.home, config:{schemaVersion:1,host:'local',address,provider,token:'c'.repeat(64),authority:new URL(address).host},
    sources:{bootstrap:'// test',channel:'// test',hook:'// test'}, versions:dependencyVersions(),
    installDependencies:false, resolveExecutable:() => join(f.home,provider), runCLI:async () => null,
  });
  assert.equal(result.status,'native-config-installed');
}

test('Antigravity first leaves the managed runtime available to Codex and Claude', {skip:!supported}, async t => {
  const f = await fixture(t);
  f.prepare();
  await f.install();
  const original=readFileSync(f.config,'utf8');
  for(const provider of ['codex','claude']) await addNative(f,provider);
  assert.equal(readFileSync(f.config,'utf8'),original);
});

test('a prior managed runtime can add Antigravity without changing its device', {skip:!supported}, async t => {
  const f = await fixture(t);
  f.prepare();
  await addNative(f,'claude');
  const prior=join(dirname(dirname(f.config)),'claude','device.json');
  const original=readFileSync(prior,'utf8');
  await f.install();
  assert.equal(readFileSync(prior,'utf8'),original);
});

test('a failed final activation restores exact original settings and permits another provider', {skip:!supported}, async t => {
  const f = await fixture(t);
  f.prepare();
  const original='{"mcpServers":{"existing":{"command":"old"}}}\n';
  writeFileSync(f.mcp,original,{mode:0o600});
  f.sourceBindings.engine.store.save = () => { throw Error('store unavailable'); };
  await assert.rejects(f.install());
  assert.equal(readFileSync(f.mcp,'utf8'),original);
  assert.equal(existsSync(f.hooks),false);
  assert.equal(existsSync(f.config),false);
  assert.deepEqual(f.devices,{});
  await addNative(f,'codex');
});

test('activation rollback preserves a newer settings edit', {skip:!supported}, async t => {
  const f = await fixture(t);
  f.prepare();
  const updated='{"mcpServers":{"owner-change":{}}}';
  f.sourceBindings.engine.store.save = () => {
    writeFileSync(f.mcp,updated);
    throw Error('store unavailable');
  };
  await assert.rejects(f.install());
  assert.equal(readFileSync(f.mcp,'utf8'),updated);
  assert.equal(existsSync(f.hooks),false);
  assert.equal(existsSync(f.config),false);
});

test('a pre-existing unmanaged runtime is never taken over', {skip:!supported}, async t => {
  const f = await fixture(t);
  f.prepare();
  const base=dirname(dirname(f.config));
  mkdirSync(base,{recursive:true,mode:0o700});
  writeFileSync(join(base,'other'),'owner data');
  await assert.rejects(f.install());
  assert.equal(existsSync(join(base,'OWNER')),false);
  assert.equal(existsSync(f.config),false);
  assert.equal(readFileSync(join(base,'other'),'utf8'),'owner data');
});

function inert(path) {
  mkdirSync(dirname(path),{recursive:true,mode:0o700});
  writeFileSync(path,'fixture only',{mode:0o700});
  return path;
}

test('a fresh Gemini folder CLI is detected and each installed CLI is pinned, never a PATH executable', {skip:!supported}, async t => {
  const f=await fixture(t);
  const exe=win?'agy.exe':'agy';
  const project=inert(join(f.home,'project',exe)), oldPath=process.env.PATH;
  process.env.PATH=dirname(project)+(win?';':':')+oldPath;
  t.after(() => {process.env.PATH=oldPath;});
  assert.equal(f.status().status,'missing');
  const alternate=inert(join(f.home,'.gemini','bin',exe));
  assert.deepEqual(f.status().surfaces,['cli']);
  f.prepare();
  const result=await f.install();
  assert.deepEqual(result.surfaces,['cli']);
  const device=read(f.config);
  assert.deepEqual([device.nativeExecutable,...device.nativeExecutables],
    [f.binary,alternate].map(path=>realpathSync.native(path)));
  assert.ok(!JSON.stringify(f.status()).includes(f.home));
});

test('Windows local App and language server must be installed together, with optional CLI pins', {skip:!supported}, async t => {
  const f=await fixture(t);
  const {antigravityBinaries}=await import('../app/antigravity-local-setup.mjs');
  const base=join(f.home,'AppData','Local','Programs','Antigravity');
  const server=inert(join(base,'resources','bin','language_server.exe'));
  assert.deepEqual(antigravityBinaries('win32').surfaces,[]);
  const app=inert(join(base,'Antigravity.exe'));
  assert.deepEqual(antigravityBinaries('win32').surfaces,['app']);
  const cli=inert(join(f.home,'.gemini','bin','agy.exe'));
  const inspection=antigravityBinaries('win32');
  assert.deepEqual(inspection.surfaces,['cli','app']);
  const expected=[cli,app,server].map(path=>realpathSync.native(path));
  assert.deepEqual(inspection.pins.map(pin=>pin.path),expected);
  if (win) {
    assert.deepEqual((await f.install()).surfaces,['cli','app']);
    const device=read(f.config);
    assert.deepEqual([device.nativeExecutable,...device.nativeExecutables],expected);
  }
});

test('linked CLI files and linked install folders cannot introduce new pins', {skip:!supported}, async t => {
  const f=await fixture(t);
  const exe=win?'agy.exe':'agy';
  const unrelated=inert(join(f.home,'project',exe));
  const target=join(f.home,'.gemini','bin',exe);
  mkdirSync(dirname(target),{recursive:true,mode:0o700});
  linkSync(unrelated,target);
  assert.equal(f.status().status,'blocked');
  rmSync(dirname(target),{recursive:true,force:true});
  symlinkSync(dirname(unrelated),dirname(target),win?'junction':'dir');
  assert.equal(f.status().status,'blocked');
  await assert.rejects(f.install());
  assert.equal(existsSync(f.config),false);
});

test('an executable replaced at the same path mid-pairing is never activated', {skip:!supported}, async t => {
  const f=await fixture(t);
  f.prepare();
  const pair=f.sourceBindings.pairFirstLocalAntigravity.bind(f.sourceBindings);
  f.sourceBindings.pairFirstLocalAntigravity=(key,install)=>pair(key,async device=>{
    writeFileSync(f.binary,'changed provider in the middle of setup');
    await install(device);
  });
  await assert.rejects(f.install());
  assert.deepEqual(f.devices,{});
  assert.equal(existsSync(f.config),false);
  assert.equal(existsSync(f.hooks),false);
});

test('a computer with only the bundled CLI can pair without a standalone CLI', {skip:!supported}, async t => {
  const f=await fixture(t);
  const binary=inert(join(f.home,'.gemini','bin',win?'agy.exe':'agy'));
  assert.deepEqual((await f.install()).surfaces,['cli']);
  const saved=read(f.config);
  assert.equal(saved.nativeExecutable,realpathSync.native(binary));
  assert.deepEqual(saved.nativeExecutables,[]);
});

test('the Windows app can pair without any CLI', {skip:!win}, async t => {
  const f=await fixture(t);
  const base=join(f.home,'AppData','Local','Programs','Antigravity');
  const app=inert(join(base,'Antigravity.exe'));
  const server=inert(join(base,'resources','bin','language_server.exe'));
  assert.deepEqual((await f.install()).surfaces,['app']);
  const saved=read(f.config);
  assert.deepEqual([saved.nativeExecutable,...saved.nativeExecutables],[app,server].map(path=>realpathSync.native(path)));
});
