import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createFederation} from '../app/company-federation.mjs';

function fixture(){
  let time=1700000000000,sharing=true,onCall;
  const profile={id:'scope',account:'owner',active:true,policy:'local-retrieval'};
  const source=id=>({id,account:profile.account,project:'one',nativeThreadId:id,scopeId:profile.id,title:'Example',provider:'codex'});
  const sources=[source('one'),source('two')],calls=[];
  const store={root:tmpdir(),data:{},save(){}};
  const engine={store,clock:()=>time,catalog:sources,workspace:{index:{profile},sessionAllowed:()=>true},
    permissions:()=>({enrolled:true,share:sharing,content:true,retrieve:true})};
  const connection=s=>({sessionId:s.id,account:s.account,scopeId:s.scopeId,project:s.project});
  const contents='["signed-fixture"]',sha256=createHash('sha256').update(contents).digest('hex');
  const backend={
    async createManagedPairing({directory}){calls.push('exchange');return {file:join(directory,'agent-'+'a'.repeat(24),'device.json'),agentId:randomUUID(),spaceId:randomUUID(),company:'Studio',title:'Example'};},
    async openBusinessAgent(){return {async call(name,args){calls.push([name,args]);onCall?.();return {total:0,otherCompany:'Partner',messages:[],revision:'a'.repeat(64)};}}},
    async listManagedDrafts(){return [{sha256,reference:'a'.repeat(64)}];},
    async exportManagedDraft(){return {contents,name:'draft.json'};}
  };
  const make=()=>createFederation(engine,{backend});
  const api=make();
  const pair={action:'pair',sourceId:'one',label:'Sample',origin:'https://partner.example',code:'as3:disposable',mode:'reply',days:2};
  const draft={action:'draft',deliveryId:'draft-id-012345678',text:'Sample',replyTo:randomUUID()};
  return {store,profile,calls,pair,make,api,draft,first:connection(sources[0]),second:connection(sources[1]),sha256,
    advance:()=>time+=3*86400000,block:()=>sharing=false,hook:fn=>{onCall=fn;}};
}

test('Business grants are per thread, survive restart, and recheck current sharing and account',async()=>{
  const f=fixture();
  const {grants:[{id}]}=await f.api.owner(f.pair);
  assert.ok(!JSON.stringify(f.store.data).includes('as3:'));
  assert.ok(!JSON.stringify(f.store.data).includes('device.json'));
  const next=f.make();
  assert.equal((await next.agent(f.first,{action:'list'})).grants[0].id,id);
  assert.deepEqual((await next.agent(f.second,{action:'list'})).grants,[]);
  await assert.rejects(next.agent(f.second,{action:'inbox',id}));
  await assert.rejects(next.agent(f.first,{action:'inbox',id,sourceId:'two'}));
  await assert.rejects(next.agent(f.first,{action:'export',id}));
  await assert.rejects(next.agent(f.first,{...f.draft,id,classification:'SHARED_JV'}));
  assert.deepEqual(f.calls,['exchange']);
  await next.agent(f.first,{...f.draft,id});
  assert.equal(f.calls.at(-1)[1].classification,'SUMMARY_ONLY');
  f.profile.account='other';assert.equal((await next.owner({action:'list'})).grants.length,0);
  f.profile.account='owner';f.block();
  await assert.rejects(next.agent(f.first,{action:'inbox',id}));
  assert.equal((await next.owner({action:'list'})).grants[0].status,'unavailable');
  await next.owner({action:'revoke',id});
  assert.equal((await next.owner({action:'list'})).grants[0].status,'revoked');
});
test('owner review is exact, time bounded and unavailable on read-only or revoked grants',async()=>{
  const f=fixture(),{grants:[{id}]}=await f.api.owner(f.pair);
  const ref={id,action:'export',reference:'a'.repeat(64),sha256:f.sha256};
  assert.equal((await f.api.owner(ref)).contents,'["signed-fixture"]');
  await assert.rejects(f.api.owner({...ref,sha256:'b'.repeat(64)}));
  f.advance();
  await assert.rejects(f.api.owner(ref));
  await assert.rejects(f.api.agent(f.first,{action:'inbox',id}));
  const g=fixture(),readonly=(await g.api.owner({...g.pair,mode:'read'})).grants[0];
  await assert.rejects(g.api.agent(g.first,{...g.draft,id:readonly.id}));
  await assert.rejects(g.api.owner({action:'drafts',id:readonly.id}));
  await g.api.agent(g.first,{action:'inbox',id:readonly.id});
  await g.api.owner({action:'revoke',id:readonly.id});
  await assert.rejects(g.api.agent(g.first,{action:'read',id:readonly.id,messageId:randomUUID()}));
});
test('invalid pairings are denied before contact and revoked access cannot return an in-flight response',async()=>{
  const f=fixture();
  for(const bad of [{mode:'owner'},{days:31},{days:0},{code:'synthetic'},{origin:'http://partner.example'},{sourceId:'missing'},{origin:'https://bad.example/?token=x'}])
    await assert.rejects(f.api.owner({...f.pair,...bad}));
  assert.deepEqual(f.calls,[]);
  const {grants:[{id}]}=await f.api.owner(f.pair);
  f.hook(f.block);
  await assert.rejects(f.api.agent(f.first,{action:'inbox',id}));
});

test('owner activity identifies the exact grant and file digest without content, codes or credentials',async()=>{
  const f=fixture(),{grants:[{id}]}=await f.api.owner(f.pair);
  const ref={id,action:'export',reference:'a'.repeat(64),sha256:f.sha256};
  await f.api.owner(ref);
  await f.api.owner({id,action:'revoke'});
  const rows=f.store.data.audit;
  assert.deepEqual(rows.map(r=>r.action),['Company thread paired','Signed company draft exported','Company thread access revoked']);
  assert.ok(rows.every(r=>r.grantId===id));
  assert.equal(rows[1].sha256,f.sha256);
  assert.doesNotMatch(JSON.stringify(rows),/as3:|fixture|device.json|partner.example|Studio/);
});
