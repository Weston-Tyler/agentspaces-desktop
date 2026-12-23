import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Engine} from '../app/engine.mjs';
import {FabricAdapter} from '../app/fabric.mjs';
import {Store} from '../app/store.mjs';
import {startServer} from '../app/server.mjs';
import {assertStateDirectoryNames} from '../app/state-security.mjs';
import {createPairingHost} from '../app/device-pairing.mjs';

async function fixture(t,{backgroundNative=true,factory}={}){
  const root=mkdtempSync(join(tmpdir(),'as-pairing-owner-'));
  const engine=new Engine(new Store(root),new FabricAdapter({stateRoot:root}));
  const app=await startServer({root,port:0,engine,desktopDiscovery:false,backgroundNative,
    pairingFactory:factory??(opts=>createPairingHost({...opts,allowLoopbackForTests:true,
      interfaces:()=>({fixture:[{address:'127.0.0.1',family:'IPv4',internal:true}]})}))});
  t.after(async()=>{await app.close();rmSync(root,{recursive:true,force:true});});
  const headers={Authorization:'Bearer '+app.admin,'Content-Type':'application/json'};
  const url=app.address+'/api/device-pairing';
  const post=(data,options={})=>fetch(url,{method:'POST',headers,body:typeof data==='string'?data:JSON.stringify(data),...options});
  return {app,headers,post,url,root};
}
test('pairing API is private to local administration, bounded and never cached',async t=>{
  const {app,headers,post,url,root}=await fixture(t);
  const cookie=(await fetch(app.address)).headers.get('set-cookie').split(';')[0];
  for(const h of [{},{Cookie:cookie},{Authorization:'Bearer another'},{...headers,Origin:'https://untrusted.invalid'}]){
    assert.equal((await post({action:'status'},{headers:h})).status,403);
  }
  assert.equal((await fetch(url,{headers})).status,405);
  assert.equal((await post({action:'status'},{headers:{...headers,'Content-Type':'text/plain'}})).status,400);
  for(const body of ['{','malformed'.repeat(2000),[],null,{action:'enable',address:'127.0.0.1',port:80},{action:'approve'},{action:'pair'}]){
    assert.equal((await post(body)).status,400);
  }
  assert.equal((await fetch(url+'?token=unwanted',{method:'POST',headers,body:'{"action":"status"}'})).status,400);
  assert.equal((await (await post({action:'status'})).json()).enabled,false);
  assert.equal(existsSync(join(root,'device-pairing')),false);
  const enabled=await post({action:'enable',address:'127.0.0.1'});
  assert.equal((await enabled.json()).online,true);
  assert.doesNotThrow(()=>assertStateDirectoryNames(root));
  const invite=await post({action:'invite'});
  assert.equal(invite.headers.get('cache-control'),'no-store');
  assert.match((await invite.json()).invitation,/^AS1\./);
  const cancelled=await (await post({action:'cancel'})).json();
  assert.equal(cancelled.inviteExpiresAt,0);
  assert.equal((await (await post({action:'disable'})).json()).online,false);
});
test('pairing failures are sanitized and owner requests honor the update drain',async t=>{
  let started,finish;
  const waiting=new Promise(resolve=>{started=resolve;});
  const {app,headers,post}=await fixture(t,{factory:async()=>({
    control:async body=>{
      if(body.action==='enable')throw Error('private implementation details and paths');
      started();await new Promise(resolve=>{finish=resolve;});
      return {online:false};
    },close:async()=>{},
  })});
  const bad=await post({action:'enable',address:'127.0.0.1'});
  assert.equal(bad.status,400);
  assert.doesNotMatch(await bad.text(),/private implementation/);
  const active=post({action:'status'});
  await waiting;
  const prepared=await (await fetch(app.address+'/api/updates/prepare',{method:'POST',headers,
    body:JSON.stringify({candidate:'a'.repeat(64)})})).json();
  finish();
  assert.equal((await active).status,200);
  assert.ok(prepared.blockers.includes('request-in-progress'));
  assert.equal((await post({action:'invite'})).status,503);
});
test('preflight never activates an available pairing host',async t=>{
  let initialized=false;
  const {post}=await fixture(t,{backgroundNative:false,factory:()=>{initialized=true;}});
  const response=await post({action:'status'});
  assert.equal(response.status,503);
  assert.equal((await response.json()).unavailable,true);
  assert.equal(initialized,false);
});
