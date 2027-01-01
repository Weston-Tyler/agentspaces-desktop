import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Engine} from '../app/engine.mjs';
import {Store} from '../app/store.mjs';
import {admitPeerWake, changeDeliveryPolicy, readWakeBudget, wakeBudget} from '../app/delivery-policy.mjs';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(),'as-budget-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  let now = Date.parse('2026-01-01T23:55:00Z'), serial = 0;
  const engine = new Engine(new Store(root), {}, {clock:()=>now,nativeFactory:()=>assert.fail('native read')});
  const providers = ['claude','codex','antigravity','grok'];
  const profile = {id:'test-scope',account:'test-owner',active:true,policy:'local-retrieval',
    hosts:['local'],providers,exclusions:{}};
  engine.workspace.index = {profile};
  const sessions = providers.map((provider,index)=>{
    const nativeThreadId = '00000000-0000-4000-8000-00000000000'+index;
    return {id:provider+'@local:'+nativeThreadId,nativeThreadId,provider,host:'local',
      cwd:join(root,provider),scopeId:profile.id,account:profile.account};
  });
  engine.workspace.restore(sessions);
  const [self,peer,antigravity,grok] = sessions.map(s=>s.id);
  const binding = engine.connector(engine.issueConnector(self).token);
  const read = sessionId=>readWakeBudget(engine,binding,{sessionId});
  const reserve = (sessionId,options={})=>{
    const target = {sessionId,requestId:'private-request-'+(++serial),destination:'main'};
    const message = {source:{sessionId:sessionId===self?peer:self},targets:[target],text:'private-text-'+serial};
    return admitPeerWake(engine,message,target,options) ? 'admitted' : target.reasonCode;
  };
  return {engine,binding,self,peer,antigravity,grok,read,reserve,advance:minutes=>{now+=minutes*60000;}};
}

test('participant wake budget reads defaults without changing state or exposing source information',t=>{
  const {engine,binding,self,peer,read} = setup(t);
  const before = structuredClone(engine.store.data);
  engine.store.save = ()=>assert.fail('read must not save');
  const result = readWakeBudget(engine,binding);
  assert.deepEqual(result,wakeBudget(engine,self));
  assert.deepEqual(read(peer),result);
  assert.deepEqual(result,{
    enabled:true,profile:'active',applies:true,status:'within-limits',
    dailyLimit:150,dailyRemaining:150,perThreadLimit:30,perThreadRemaining:30,
    cooldownMinutes:1,cooldownUntil:null,digestBroadcasts:true,duplicateWindowMinutes:10,
    observedAt:'2026-01-01T23:55:00.000Z',resetsAt:'2026-01-02T00:00:00.000Z',
    scope:'peer-notifications',
  });
  assert.deepEqual(engine.store.data,before);
  assert.equal(engine.modelCalls,0);
});

test('quiet allowances count reservations, exclude holds and carry only cooldown across UTC midnight',t=>{
  const {engine,binding,self,peer,read,reserve,advance} = setup(t);
  changeDeliveryPolicy(engine,{dailyLimit:3,perThreadLimit:2,cooldownMinutes:10});
  assert.equal(reserve(peer),'admitted');
  assert.equal(reserve(peer),'quiet_cooldown');
  const before = structuredClone(engine.store.data);
  const budget = read(peer);
  assert.equal(budget.profile,'custom');
  assert.equal(budget.status,'quiet_cooldown');
  assert.equal(budget.cooldownUntil,'2026-01-02T00:05:00.000Z');
  assert.equal(budget.dailyRemaining,2);
  assert.equal(budget.perThreadRemaining,1);
  assert.equal(readWakeBudget(engine,binding).perThreadRemaining,2);
  assert.equal(read(self).dailyRemaining,2);
  assert.equal(read(self).cooldownUntil,null);
  assert.doesNotMatch(JSON.stringify(budget),/private|@local|requestId|fingerprint|recipient|suppressed|reservations|reasons|[0-9a-f]{64}/);
  assert.deepEqual(engine.store.data,before);
  advance(5);
  assert.equal(read(peer).status,'quiet_cooldown');
  assert.equal(read(peer).dailyRemaining,3);
  assert.equal(read(peer).perThreadRemaining,2);
  assert.equal(read(peer).resetsAt,'2026-01-03T00:00:00.000Z');
  advance(5);
  assert.equal(read(peer).status,'within-limits');
  assert.equal(read(peer).cooldownUntil,null);
  assert.equal(reserve(peer),'admitted');
});

test('daily and recipient status follow admission precedence and current settings',t=>{
  const {engine,self,peer,read,reserve} = setup(t);
  changeDeliveryPolicy(engine,{dailyLimit:2,perThreadLimit:1});
  assert.equal(reserve(peer),'admitted');
  assert.equal(read(peer).status,'quiet_thread_limit');
  assert.equal(read(peer).perThreadRemaining,0);
  assert.equal(read(peer).status,reserve(peer));
  assert.equal(read(self).status,'within-limits');
  assert.equal(reserve(self),'admitted');
  assert.equal(read(peer).status,'quiet_daily_limit');
  assert.equal(read(peer).status,reserve(peer));
  changeDeliveryPolicy(engine,{dailyLimit:0,perThreadLimit:0});
  assert.equal(read(peer).dailyRemaining,0);
  assert.equal(read(peer).perThreadRemaining,0);
  changeDeliveryPolicy(engine,{profile:'high-volume'});
  const increased = read(peer);
  assert.equal(increased.profile,'high-volume');
  assert.equal(increased.dailyRemaining,498);
  assert.equal(increased.perThreadRemaining,99);
  assert.equal(increased.cooldownUntil,null);
  assert.equal(increased.status,'within-limits');
});

test('disabled peer limits still govern the Antigravity queue and never imply a Grok wake',t=>{
  const {engine,peer,antigravity,grok,read,reserve} = setup(t);
  changeDeliveryPolicy(engine,{enabled:false,dailyLimit:1});
  assert.equal(read(peer).applies,false);
  assert.equal(read(peer).status,'disabled');
  assert.equal(reserve(peer),'admitted');
  assert.equal(read(antigravity).dailyRemaining,1);
  assert.equal(read(antigravity).scope,'antigravity-native-queue');
  assert.equal(read(antigravity).enabled,false);
  assert.equal(read(antigravity).applies,true);
  assert.equal(reserve(antigravity,{requireBudget:true}),'admitted');
  assert.equal(read(antigravity).status,'quiet_daily_limit');
  assert.equal(read(antigravity).dailyRemaining,0);
  assert.equal(read(peer).status,'disabled');
  changeDeliveryPolicy(engine,{enabled:true});
  assert.equal(read(grok).applies,false);
  assert.equal(read(grok).status,'inbox-only');
});

test('budget lookups recheck current connector, scope, identity and grants without disclosing hidden peers',t=>{
  const {engine,binding,self,peer,read} = setup(t);
  for(const input of [null,[],false,{sessionId:''},{sessionId:42},{sessionId:null},{sessionId:'a'.repeat(301)},
    {nativeThreadId:'other'},{sessionId:peer,dailyLimit:0}])
    assert.throws(()=>readWakeBudget(engine,binding,input),/Invalid wake budget query/);
  assert.throws(()=>readWakeBudget(engine,null));
  assert.throws(()=>readWakeBudget(engine,{...binding,account:'unrelated'}));
  const unavailable = sessionId=>assert.throws(()=>read(sessionId),{message:'Wake budget unavailable for this chat'});
  unavailable('unknown');
  const source = engine.session(peer);
  for (const field of ['account','scopeId','nativeThreadId']) {
    const saved = source[field];
    source[field] = 'wrong';
    unavailable(peer);
    source[field] = saved;
  }
  engine.workspace.index.profile.exclusions.local = [source.cwd];
  unavailable(peer);
  engine.workspace.index.profile.exclusions.local = [];
  for (const key of ['share','retrieve','enrolled']) {
    engine.grant(peer,{[key]:false});
    unavailable(peer);
    assert.equal(wakeBudget(engine,peer),undefined);
    engine.grant(peer,{enrolled:true,content:true,retrieve:true,share:true});
  }
  engine.grant(self,{share:false});
  assert.throws(()=>read(peer),/sharing participant/);
});
