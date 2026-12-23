import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../app/store.mjs';
import {Engine} from '../app/engine.mjs';
import {FabricAdapter} from '../app/fabric.mjs';
import {startServer} from '../app/server.mjs';

async function fresh(t,{prior=false,install,antigravity,failOnce=false}={}) {
  const root=mkdtempSync(join(tmpdir(),'as-first-run-'));

  const engine=new Engine(new Store(root),new FabricAdapter({stateRoot:root}));
  const effects=[];
  if(failOnce){
    const scan=engine.workspace.scan.bind(engine.workspace);
    engine.workspace.scan=async()=>{engine.workspace.scan=scan;throw Error('Temporary discovery failure');};
  }
  engine.probe=async host=>{
    assert.equal(host,'local');
    return engine.tools=['claude','codex'].map(provider=>({host,provider,installed:true,readAdapterCompatible:true}));
  };
  engine.nativeFactory=()=>({async open(){},async discover(){return {sessions:[],cursor:null};},close(){}});
  if(prior)await engine.workspace.scan({hosts:['local'],providers:['claude'],account:'existing',policy:'metadata',indexFiles:false},{catalogOnly:true});
  const app=await startServer({engine,root,port:0,desktopDiscovery:true,backgroundNative:false,
    localAntigravity:{testPlatform:'linux',localAntigravityStatus:()=>({status:'missing',available:false}),...antigravity},
    automaticInstallLocal:async({config})=>{
      effects.push([config.host,config.provider]);
      if(install)await install();
      return {status:'native-config-installed',configPath:'PRIVATE-PATH',token:'PRIVATE-TOKEN'};
    }});
  app.codexAgents.refreshTools=async()=>({status:'fixture'});
  t.after(async()=>{await app.close();rmSync(root,{recursive:true,force:true});});
  await app.desktopDiscovery.promise;
  const page=await fetch(app.address);
  const headers={Cookie:page.headers.get('set-cookie').split(';')[0],Origin:app.address,'X-AgentSpaces':'local-companion','Content-Type':'application/json'};
  const raw=(data,h=headers)=>fetch(app.address+'/api/desktop/setup',{method:'POST',headers:h,body:JSON.stringify(data)});
  async function setup(data={action:'status'}){
    const res=await raw(data), value=await res.json();
    assert.equal(res.status,200,JSON.stringify(value));
    assert.doesNotMatch(JSON.stringify(value),/PRIVATE|configPath|nativeThreadId/);
    return value;
  }
  const state=async()=>await (await fetch(app.address+'/api/state',{headers})).json();
  return {app,engine,effects,state,setup,raw,root};
}
const approve=provider=>({action:'connect',provider,allowSharedChats:true});

test('a fresh Desktop offers setup with a shipped plain text guide and leaves all native apps alone',async t=>{
  const {app,state,setup,raw,effects,engine}=await fresh(t);
  assert.equal((await state()).desktopPreferences.showSetup,true);
  assert.equal((await setup()).apps.length,3);
  const guide=await fetch(app.address+'/setup-guide.txt');
  assert.match(guide.headers.get('content-type'),/^text\/plain/);
  assert.match(await guide.text(),/Help me set up AgentSpaces/);
  for(const body of [{action:'connect',provider:'claude'},approve('unknown'),{...approve('codex'),host:'other'},{...approve('claude'),nativePolicyGranted:true}])
    assert.equal((await raw(body)).ok,false);
  assert.equal((await raw(approve('claude'),{})).status,401);
  assert.equal(engine.workspace.index.profile.policy,'metadata');
  await setup({action:'later'});
  assert.equal((await state()).desktopPreferences.showSetup,false);
  assert.deepEqual(effects,[]);assert.equal(engine.modelCalls,0);
});

test('only the selected local app gets a connector, with persistent progress, no file inventory and no verified wake',async t=>{
  const {setup,engine,effects,root}=await fresh(t);
  engine.store.data.grants.blocked={enrolled:false,share:false};
  const result=await setup(approve('claude'));
  assert.equal(result.status,'configured');
  assert.equal(result.apps.find(item=>item.provider==='claude').registered,0);
  const p=engine.workspace.index.profile;
  assert.deepEqual(p.providers,['claude']);
  assert.equal(p.indexFiles,false);assert.equal(p.policy,'local-retrieval');
  assert.equal(new Store(root).data.desktopPreferences.guidedSetup.provider,'claude');
  assert.equal((await setup(approve('claude'))).status,'configured');
  await setup(approve('codex'));
  assert.deepEqual(effects,[['local','claude'],['local','codex']]);
  assert.deepEqual(new Set(engine.workspace.index.profile.providers),new Set(['claude','codex']));
  assert.equal(engine.store.data.desktopPreferences.allowNativeFullAccess,undefined);
  assert.equal(engine.store.data.grants.blocked.share,false);
  assert.equal(engine.modelCalls,0);
});

test('an existing scope, fixture, revoked consent or missing app never gets silently widened',async t=>{
  const {state,setup,engine,effects}=await fresh(t,{prior:true});
  assert.equal((await state()).desktopPreferences.showSetup,false);
  assert.equal((await setup(approve('claude'))).status,'scope');
  engine.workspace.index.profile.active=false;
  assert.equal((await setup(approve('codex'))).status,'scope');
  engine.workspace.index.fixture=true;
  assert.equal((await setup(approve('codex'))).status,'scope');
  assert.deepEqual(effects,[]);
  const clean=await fresh(t);
  clean.engine.probe=async()=>clean.engine.tools=[];
  assert.equal((await clean.setup(approve('codex'))).status,'missing');
  assert.equal(clean.engine.workspace.index.profile.policy,'metadata');
});

test('failed setup can be retried deliberately, never by reopening or double clicking',async t=>{
  let release,fail=true;
  const pending=new Promise(done=>release=done);
  const {setup,effects,engine}=await fresh(t,{install:async()=>{await pending;if(fail)throw Error('PRIVATE');}});
  const ongoing=setup(approve('claude'));
  await t.waitFor(()=>assert.equal(effects.length,1),{timeout:3000});
  try{assert.equal((await setup(approve('claude'))).status,'busy');}
  finally{release();}
  assert.equal((await ongoing).status,'failed');
  assert.equal((await setup()).apps[1].configured,false);
  assert.equal(engine.store.data.desktopPreferences.nativeAutoSetup,undefined);
  fail=false;assert.equal((await setup(approve('claude'))).status,'configured');
  assert.equal(effects.length,2);
});

test('a local Antigravity opt-in uses its own installer and leaves other connectors untouched',async t=>{
  let calls=0;
  const {setup,effects,engine}=await fresh(t,{antigravity:{
    localAntigravityStatus:()=>({status:calls?'existing':'available',available:!calls,installed:true,surfaces:['cli','app'],paired:calls>0}),
    installLocalAntigravity:async({sourceBindings})=>{
      assert.ok(sourceBindings.profile().providers.includes('antigravity'));
      calls++;return {status:'installed'};
    }
  }});
  assert.deepEqual((await setup()).apps.find(a=>a.provider==='antigravity').surfaces,['cli','app']);
  assert.equal((await setup(approve('antigravity'))).status,'configured');
  assert.deepEqual(engine.workspace.index.profile.providers,['antigravity']);
  assert.equal(calls,1);assert.deepEqual(effects,[]);
});

test('a changed account during probe invalidates the entire consent',async t=>{
  const {engine,setup,effects}=await fresh(t);
  const p=engine.workspace.index.profile;
  p.policy='local-retrieval';p.account='first';
  const probe=engine.probe;
  engine.probe=async host=>{p.account='other';return probe(host);};
  assert.equal((await setup(approve('claude'))).status,'scope');
  assert.deepEqual(effects,[]);
  assert.equal(Object.keys(engine.store.data.nativeRegistrationDevices).length,0);
});

test('a revoked device cannot be shown as configured or recreated on retry',async t=>{
  const {engine,setup,effects}=await fresh(t);
  assert.equal((await setup(approve('claude'))).status,'configured');
  engine.store.data.nativeRegistrationDevices={};
  const app=(await setup()).apps.find(a=>a.provider==='claude');
  assert.equal(app.configured,false);
  assert.equal(app.reason,'existing');
  assert.equal((await setup(approve('claude'))).status,'existing');
  assert.equal(effects.length,1);
});

test('check again clears the startup error following a recovered metadata scan',async t=>{
  const {setup,state}=await fresh(t,{failOnce:true});
  assert.equal((await state()).desktopStartup.retryRequired,true);
  await setup({action:'check'});
  const {desktopStartup}=await state();
  assert.equal(desktopStartup.retryRequired,false);
  assert.equal(desktopStartup.ready,true);
});

test('a fresh workspace defers to a previously paired device before sharing any chats',async t=>{
  const {app,engine,setup,effects}=await fresh(t);
  app.automaticConnections.hasLocalDevice=provider=>provider==='codex';
  assert.equal((await setup()).apps.find(a=>a.provider==='codex').reason,'existing');
  assert.equal((await setup(approve('codex'))).status,'existing');
  assert.equal(engine.workspace.index.profile.policy,'metadata');
  assert.deepEqual(effects,[]);
});
