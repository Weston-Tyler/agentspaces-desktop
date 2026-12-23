import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createProviderInventory, observeProviderApps, providerDefinitions} from '../app/provider-inventory.mjs';
import {REMOTE_HOST, COMPANION_SOURCE_HOST} from '../app/remote-host.mjs';

const host = COMPANION_SOURCE_HOST, remote = host === 'local' ? REMOTE_HOST : 'local';
function fixture() {
  const session = {id:'visible',host,provider:'codex',scopeId:'scope',account:'owner'};
  return {
    catalog:[session,{...session,id:'blocked'},{...session,id:'missing'},{...session,id:'old',scopeId:'wrong'}],
    workspace:{index:{profile:{id:'scope',account:'owner',active:true,hosts:[host],providers:['codex','claude']}},
      sessionAllowed:s=>s.scopeId==='scope' },
    permissions:s=>({enrolled:true,retrieve:true,content:true,share:s.id!=='blocked'}),
    store:{data:{nativeSourceBindings:Object.fromEntries(['visible','blocked','old'].map(id=>[id,{identity:{...session,sessionId:id},connectorKey:id}])),connectors:Object.fromEntries(['visible','blocked','old'].map(id=>[id,{...session,sessionId:id}]))}}
  };
}
const sample = (id,running=false)=>({id,installed:true,running});
test('only a permitted participant can make a detected Antigravity app show a native connection',async t=>{
 const engine=fixture(),session=engine.catalog[0];
 const api=inventory(t,{engine,observe:async()=>result(sample('antigravity'))});
 const read=()=>api.snapshot().providers.find(row=>row.id==='antigravity');
 await api.refresh();
 assert.equal(read().connection,'unconfigured');
 engine.workspace.index.profile.providers.push('antigravity');
 session.provider='antigravity';
 assert.equal(read().sessions,0);
 engine.store.data.nativeSourceBindings.visible.identity.provider='antigravity';
 assert.equal(read().connection,'native');
 assert.equal(read().sessions,1);
 assert.match(read().description,/inbox/i);
 engine.permissions=()=>({share:false});
 assert.equal(read().connection,'unconfigured');
});
const result = (...providers)=>({platform:'linux',providers});
function inventory(t,opts) {
 const api=createProviderInventory({engine:fixture(),background:false,inventoryHosts:()=>null,...opts});
 t.after(()=>api.close());return api;
}
test('inventory is lazy, deduplicates probes, reports scoped registration and never publishes identifiers',async t=>{
 let count=0,release;
 const gate=new Promise(r=>release=r);
 const api=inventory(t,{observe:async()=>{count++;await gate;return result(sample('codex',true),sample('gemini'));}});
 assert.equal(api.snapshot().status,'idle');assert.equal(count,0);
 const a=api.refresh(),b=api.refresh();assert.equal(api.snapshot().refreshing,true);
 release();const view=await a;await b;assert.equal(count,1);
 assert.equal(view.providers.find(x=>x.id==='codex').sessions,1);
 assert.equal(view.providers.find(x=>x.id==='gemini').connection,'unconfigured');
 assert.equal(view.providers.find(x=>x.id==='codex').connection,'native');
 assert.doesNotMatch(JSON.stringify(view),/visible|blocked|connectorKey|wrong/);
 view.providers[0].name='spoof';assert.notEqual(api.snapshot().providers[0].name,'spoof');
});
test('new apps and process transitions are announced once and never guessed on loss of contact',async t=>{
 let now=1000,rows=result();
 const api=inventory(t,{clock:()=>now,observe:async()=>{if(!rows)throw Error('sensitive failure');return rows;}});
 await api.refresh();now+=10000;rows=result(sample('cursor'));await api.refresh();
 now+=10000;rows=result(sample('cursor',true));await api.refresh();
 now+=10000;rows=null;const stale=await api.refresh();
 assert.equal(stale.hosts[0].status,'stale');assert.equal(stale.providers[0].running,false);
 assert.doesNotMatch(JSON.stringify(stale),/sensitive failure/);
 now+=10000;rows=result(sample('cursor',false));await api.refresh();
 now+=10000;rows=result();const v=await api.refresh();
 assert.deepEqual(v.changes.map(x=>x.type),['removed','stopped','started','detected']);
});
test('a peer must be explicitly connected, and losing scope clears stale data, including late observations',async t=>{
 const engine=fixture();const probes=[];let release;
 const api=inventory(t,{engine,observe:async h=>{probes.push(h);if(h===remote)await new Promise(r=>release=r);return result(sample('cursor'));}});
 await api.refresh();assert.deepEqual(probes,[host]);
 engine.workspace.index.profile.hosts.push(remote);const pending=api.refresh();
 await new Promise(resolve=>setImmediate(resolve));engine.workspace.index.profile.hosts=[host];release();
 await pending;assert.equal(api.snapshot().hosts.some(x=>x.id===remote),false);
 engine.workspace.index.profile.active=false;assert.equal(api.snapshot().providers.length,0);
 await api.refresh();assert.equal(probes.length,3);
});
test('malformed or unrecognized remote data cannot publish arbitrary provider strings',async t=>{
 const api=inventory(t,{observe:async()=>result({id:'sensitive-path',installed:true,running:true})});
 const v=await api.refresh();assert.equal(v.status,'unavailable');assert.equal(v.providers.every(p=>p.connection==='unavailable'&&p.sessions>0),true);
 assert.doesNotMatch(JSON.stringify(v),/sensitive-path/);
});
test('local scan detects a newly installed CLI without running it or reading private history',async t=>{
 const root=await mkdtemp(join(tmpdir(),'as-inventory-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const bin=join(root,'bin');await mkdir(bin);const exe=join(bin,process.platform==='win32'?'gemini.cmd':'gemini');
 await writeFile(exe,'never execute this file',{mode:0o700});
 const snapshot=await observeProviderApps(providerDefinitions,{home:root,env:{PATH:bin},processNames:[]});
 assert.ok(snapshot.providers.some(x=>x.id==='gemini'&&x.installed&&!x.running));assert.doesNotMatch(JSON.stringify(snapshot),/as-inventory-/);
});
test('a nearby or differently paired client cannot make an unpaired app appear connected',async t=>{
 const engine=fixture(),realm=JSON.stringify(['scope','owner']);
 const a='a'.repeat(64),b='b'.repeat(64);
 const devices=engine.store.data.antigravityReviews={devices:{[a]:{realm,client:'gemini'},[b]:{realm:'another',client:'cursor'}}};
 const api=inventory(t,{engine,observe:async()=>({...result(sample('antigravity'),sample('cursor'),sample('gemini')),
    legacyAntigravity:true,reviewDevices:[{client:'gemini',id:a},{client:'cursor',id:b},{client:'antigravity',id:a}]})});
 const lookup=id=>api.snapshot().providers.find(x=>x.id===id).connection;
 await api.refresh();assert.equal(lookup('gemini'),'handoff');assert.equal(lookup('antigravity'),'unconfigured');
 assert.equal(lookup('cursor'),'unconfigured');assert.ok(!JSON.stringify(api.snapshot()).includes(a));delete devices.devices[a];assert.equal(lookup('gemini'),'unconfigured');
});
test('one scoped native refresh signal per host, never at startup, on stale results, or after close',async t=>{
 const engine=fixture(),seen=[];let next=result(sample('codex'));
 const api=inventory(t,{engine,observe:async()=>next,onChange:change=>seen.push(change)});
 await api.refresh();assert.deepEqual(seen,[]);
 next=result(sample('codex',true),sample('codex-app',true),sample('claude-app'),sample('grok'),sample('gemini'));
 await api.refresh();await api.refresh();
 assert.deepEqual(seen,[{host,providers:['codex','claude']}]);
 next=null;await api.refresh();next=result(sample('codex',true),sample('claude-app',true));await api.refresh();
 assert.equal(seen.length,2);assert.deepEqual(seen.at(-1),{host,providers:['claude']});
 api.close();next=result(sample('claude',true));await api.refresh();assert.equal(seen.length,2);
});
test('versioned Windows Codex CLI delivered by Desktop is visible even when the service PATH omits it', async t=>{
 const home=await mkdtemp(join(tmpdir(),'inventory-win-'));t.after(()=>rm(home,{recursive:true,force:true}));
 const dir=join(home,'AppData','Local','OpenAI','Codex','bin','1.0.0');await mkdir(dir,{recursive:true});
 await writeFile(join(dir,'codex.exe'),'a synthetic file, never executed');
 const v=await observeProviderApps(providerDefinitions.filter(x=>x.id==='codex'),{platform:'win32',home,env:{},processNames:[]});
 assert.equal(v.platform,'win32');assert.deepEqual(v.providers,[{id:'codex',installed:true,running:false}]);
 await rm(join(dir,'codex.exe'));
 const removed=await observeProviderApps(providerDefinitions.filter(x=>x.id==='codex'),{platform:'win32',home,env:{},processNames:[]});
 assert.deepEqual(removed.providers,[]);
});

test('extra hosts are presence only, bound to one workspace and never cause a metadata refresh', async t=>{
 const engine=fixture(),inspect=[],events=[];
 let n=0,authorized;
 const api=inventory(t,{engine,
   inventoryHosts:()=>({hosts:[{id:'studio',sshAlias:'private-alias'},{id:'lab',sshAlias:'second-alias'}],scope:authorized}),
   observe:async(id,{inventoryAlias})=>{
     inspect.push([id,inventoryAlias]);
     return {...result(sample('codex',!!n)),legacyAntigravity:true};
   },onChange:e=>events.push(e)});
 const scope=authorized=api.snapshot().inventoryScope;
 assert.match(scope,/^[0-9a-f]{64}$/);
 await api.refresh(); n++;const view=await api.refresh();
 assert.equal(inspect.filter(([,alias])=>alias).length,4);
 assert.equal(view.providers.filter(p=>p.connection==='inventory-only'&&!p.sessions).length,2);
 assert.deepEqual(events.map(e=>e.host),[host]);
 assert(!JSON.stringify(view).includes('private-alias'));
 engine.workspace.index.profile.account="new-account";await api.refresh();assert.deepEqual(api.snapshot().hosts.map(h=>h.id),[host]);
 engine.workspace.index.profile.active=false;
 assert.deepEqual(api.snapshot().hosts,[]);
});

test('configured inventory requires a private, bounded, fully valid owner file',{skip:process.platform==='win32'},async t=>{
 const {readInventoryHosts}=await import('../app/inventory-hosts.mjs');
 const {chmod,symlink,realpath}=await import('node:fs/promises');
 const root=await mkdtemp(join(await realpath(tmpdir()),'as-presence-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const file=join(root,'inventory-hosts.json'),scope='b'.repeat(64);
 const valid={schema:1,scope,hosts:[{id:'studio',sshAlias:'private-alias'}]};
 await writeFile(file,JSON.stringify(valid),{mode:0o600});assert.deepEqual(await readInventoryHosts(file),valid);
 for(const hosts of [[{id:'local',sshAlias:'second'}],[{id:REMOTE_HOST,sshAlias:'third'}],
   [{id:'dup',sshAlias:'alpha'},{id:'DUP',sshAlias:'other'}],[{id:'a',sshAlias:'s'},{id:'b',sshAlias:'S'}],
   [{id:'test',sshAlias:'-other'}],[{id:'test',sshAlias:'test',command:'none'}],Array(17).fill(valid.hosts[0])]){
   await writeFile(file,JSON.stringify({...valid,hosts}));await assert.rejects(()=>readInventoryHosts(file));
 }
 await writeFile(file,JSON.stringify(valid));await chmod(file,0o644);await assert.rejects(()=>readInventoryHosts(file));
 await chmod(file,0o600);const alias=join(root,'link');await symlink(file,alias);await assert.rejects(()=>readInventoryHosts(alias));
});

test('additional inventory has a fixed subsystem, no request body and no command fallback',async()=>{
 const {inventorySshArgs}=await import('../app/inventory-hosts.mjs');
 const args=inventorySshArgs('sample-alias');
 assert.deepEqual(args.slice(-3),['-s','sample-alias','agentspaces-inventory-v1']);
 for(const v of ['-T','-n','BatchMode=yes','StrictHostKeyChecking=yes','ClearAllForwardings=yes','ForwardAgent=no','PermitLocalCommand=no'])assert.ok(args.includes(v));
 assert.throws(()=>inventorySshArgs('host rejected'));
 const snapshot=await observeProviderApps([],{presenceOnly:true,processNames:[]});
 assert.deepEqual(Object.keys(snapshot).sort(),['platform','processCheck','providers']);
});

test('inventory file removal, invalid settings and stale extra-host data fail closed while the primary remains available', async t=>{
 const engine=fixture();
 let settings,blocked=false;
 const api=inventory(t,{engine,inventoryHosts:()=>{if(!settings)throw Error('private config details');return settings;},
   observe:async id=>{if(id===host)return result(sample('codex'));if(blocked)throw Error('private route details');return result(sample('gemini',true));}});
 settings={hosts:[{id:'studio',sshAlias:'inventory-demo'}],scope:api.snapshot().inventoryScope};
 assert.equal((await api.refresh()).hosts.length,2);
 blocked=true;const second=await api.refresh();assert.equal(second.hosts[1].status,'stale');
 assert.equal(second.providers.find(p=>p.host==='studio').running,false);
 settings=null;const reduced=await api.refresh();assert.equal(reduced.hosts.length,1);
 assert.equal(reduced.hosts[0].status,'ready');assert.match(reduced.configProblem,/disabled/);
 assert.doesNotMatch(JSON.stringify(reduced),/studio|inventory-demo|private (config|route) details/);
});

test('pending extra observations are dropped when a profile is revoked', async t=>{
 const engine=fixture(),probe=Promise.withResolvers(),ready=Promise.withResolvers();
 let scope;
 const api=inventory(t,{engine,inventoryHosts:()=>({hosts:[{id:'studio',sshAlias:'inventory-demo'}],scope}),
   observe:async id=>{if(id===host)return result();ready.resolve();await probe.promise;return result(sample('codex',true));}});
 scope=api.snapshot().inventoryScope;
 const response=api.refresh();await ready.promise;engine.workspace.index.profile.active=false;probe.resolve();
 assert.deepEqual((await response).hosts,[]);assert.deepEqual(api.snapshot().providers,[]);
});

test('client detection never attributes a family registration to every app or to the Gemini CLI',async t=>{
 const engine=fixture(),session=engine.catalog[0];
 engine.workspace.index.profile.providers.push('antigravity');
 session.provider=engine.store.data.nativeSourceBindings.visible.identity.provider='antigravity';
 const paired='c'.repeat(64),realm=JSON.stringify(['scope','owner']);
 engine.store.data.antigravityReviews={devices:{[paired]:{realm,client:'gemini'}}};
 const api=inventory(t,{engine,observe:async()=>({...result(sample('agy',true),sample('antigravity-ide'),sample('gemini',true)),
   reviewDevices:[{id:paired,client:'gemini'}]})});
 const {providers}=await api.refresh();
 const family=providers.filter(p=>p.family==='antigravity');
 assert.equal(family.length,3);
 assert.equal(family.reduce((total,p)=>total+p.sessions,0),1);
 const primary=family.find(p=>p.sessions);
 assert.equal(primary.installed,false);
 assert.equal(primary.accessLabel,'1 chat registered');
 assert.equal(primary.inbound,'inbox');assert.equal(primary.inboundLabel,'Inbox only');
 assert.match(primary.description,/idle/i);
 for(const row of family.filter(p=>!p.sessions)){
   assert.equal(row.connection,'unconfigured');
   assert.equal(row.inbound,'unknown');
   assert.match(row.description,/Threads/);
 }
 const gemini=providers.find(p=>p.id==='gemini');
 assert.equal(gemini.family,null);
 assert.equal(gemini.inbound,'none');assert.equal(gemini.accessLabel,'Shared reviews only');
 assert.match(gemini.description,/Antigravity/);
 engine.permissions=()=>({share:false});
 assert.ok(api.snapshot().providers.every(p=>!p.sessions&&p.inbound==='none'));
});

test('provider access reflects active grants, review pairing and stale hosts without checking chat routes',async t=>{
 const engine=fixture(),session=engine.catalog[0];
 engine.nativeWakeReadiness=()=>assert.fail('Only inspect a route on the specific chat');
 const pair='f'.repeat(64);
 engine.store.data.antigravityReviews={devices:{[pair]:{client:'antigravity',realm:JSON.stringify(['scope','owner'])}}};
 let connected=true;
 const api=inventory(t,{engine,observe:async()=>connected?{...result(sample('antigravity'),sample('codex-app'),sample('claude-app'),sample('grok')),reviewDevices:[{client:'antigravity',id:pair}]}:null});
 await api.refresh();
 for(const [provider,inbound] of Object.entries({codex:'per-chat',claude:'per-chat',grok:'monitor',antigravity:'inbox'})){
   session.provider=engine.store.data.nativeSourceBindings.visible.identity.provider=provider;
   const rows=api.snapshot().providers;
   const matched=rows.filter(p=>p.sessions);
   assert.equal(matched.length,1);
   assert.equal(matched[0].family,provider);
   assert.equal(matched[0].inbound,inbound);
   assert.equal(matched[0].reviewPaired,provider==='antigravity');
 }
 connected=false;
 const stale=await api.refresh();
 assert.ok(stale.providers.every(p=>p.inbound==='unknown'&&!p.reviewPaired&&p.connection==='unavailable'));
});
