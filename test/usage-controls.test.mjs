import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Engine} from '../app/engine.mjs';
import {Store} from '../app/store.mjs';
import {changeUsageControls,usageControls} from '../app/usage-controls.mjs';

const success={text:'Fixture response.',usage:{known:true,inputTokens:100,outputTokens:10}};
function setup(t,answer=async()=>success){
  const root=mkdtempSync(join(tmpdir(),'usage-controls-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  let now=Date.parse('2026-01-25T00:00:00Z'),count=0;
  const open=()=>new Engine(new Store(root),{diagnostics:()=>({})},{
    clock:()=>now,answerFactory:async()=>({answer:async opts=>{count++;return answer(opts);}}),
  });
  let engine=open();
  const ask=(id,extra={})=>engine.ask.answer({
    deliveryId:'usage-test-'+id,executionGranted:true,question:'A local fixture only.',provider:'codex',mode:'general',
    budget:{maxOutputTokens:100,inputChars:2000,outputChars:3000,timeoutMs:1000},...extra});
  return {ask,open,get count(){return count;},get engine(){return engine;},
    controls:()=>usageControls(engine),change:patch=>changeUsageControls(engine,patch),
    advance:ms=>now+=ms,restart:()=>{engine=open();}};
}
test('limits are opt-in and changes cannot clear daily use or fabricate costs',async t=>{
  const f=setup(t);
  const unlimited={dailyCalls:null,dailyPaidCalls:null,dailyOutputTokens:null};
  assert.deepEqual(f.engine.snapshot().usageControls.settings,unlimited);
  assert.deepEqual(f.controls().remaining,unlimited);
  for(const patch of [null,[],{},true,{wrong:1},{dailyCalls:-1},{dailyPaidCalls:0.5},{dailyCalls:'0'},
    {dailyCalls:10001},{dailyOutputTokens:20000001},{dailyPaidCalls:undefined}])assert.throws(()=>f.change(patch));
  const first=await f.ask(1);
  assert.equal(first.text,success.text);
  f.change({dailyCalls:1,dailyOutputTokens:60});
  assert.equal((await f.ask(1)).duplicate,true);
  await assert.rejects(f.ask(2),/daily.*limit/i);
  assert.equal(f.count,1);assert.equal(f.controls().calls,1);
  assert.equal(f.controls().reportedCostUsd,null);assert.equal(f.controls().unknownCostCalls,1);
  assert.equal(f.controls().knownUsageCalls,1);assert.equal(f.controls().outputTokens,10);
  assert.equal(f.controls().remaining.dailyOutputTokens,50);
  f.restart();
  f.change({dailyCalls:2});
  await assert.rejects(f.ask(2),/output.*limit/i);
  f.change({dailyOutputTokens:110});
  await f.ask(2);
  assert.equal(f.controls().calls,2);
  f.advance(86400000);
  assert.equal(f.controls().day,'2026-01-26');assert.equal(f.controls().calls,0);
  assert.equal(f.controls().remaining.dailyCalls,2);
  await f.ask(3);assert.equal(f.count,3);
});

test('one atomic reservation survives overlapping requests, a restart, and a lost response',async t=>{
  let release,started;
  const wait=new Promise(resolve=>{release=resolve;});
  const entered=new Promise(resolve=>{started=resolve;});
  const f=setup(t,async ({beforeDispatch})=>{
    await beforeDispatch();started();await wait;
    throw Object.assign(Error('Response lost'),{uncertainOutcome:true});
  });
  f.change({dailyCalls:1,dailyOutputTokens:100});
  const first=f.ask(1);
  await entered;
  assert.equal(f.controls().pending,1);
  assert.equal(f.controls().reservedOutputTokens,100);
  assert.equal(f.controls().remaining.dailyOutputTokens,0);
  const restored=f.open();
  assert.equal(usageControls(restored).pending,0);
  assert.equal(usageControls(restored).uncertain,1);
  const next=await Promise.allSettled([f.ask(2),f.ask(3),f.ask(1)]);
  assert.ok(next.every(r=>r.status==='rejected'));assert.equal(f.count,1);
  f.change({dailyCalls:0});
  release();await assert.rejects(first,/lost/);
  f.restart();
  const current=f.controls();
  assert.equal(current.calls,1);assert.equal(current.pending,0);assert.equal(current.uncertain,1);
  assert.equal(current.unknownUsageCalls,1);assert.equal(current.reservedOutputTokens,100);
  await assert.rejects(f.ask(1),/no automatic retry/);
  f.change({dailyCalls:null});
  await assert.rejects(f.ask(4),/output.*limit/i);
  assert.equal(f.count,1);
});

test('only clear pre-dispatch refusals and fixtures release a reservation',async t=>{
  let i=0;
  const f=setup(t,async()=>{
    if(!i++)throw Object.assign(Error('Not authenticated'),{uncertainOutcome:false});
    if(i===2)return {text:'No model',fixture:true};
    return {text:'No reported usage.'};
  });
  f.change({dailyCalls:1});
  await assert.rejects(f.ask(1),/Not authenticated/);
  assert.equal(f.controls().calls,0);
  await f.ask(2);assert.equal(f.controls().calls,0);
  await f.ask(3);assert.equal(f.controls().unknownUsageCalls,1);
  assert.equal(f.controls().reservedOutputTokens,100);
  await assert.rejects(f.ask(4),/daily.*limit/i);
});

test('direct API consent and Claude API mode share a paid-call limit, separate from native reviews',async t=>{
  let i=0;
  const f=setup(t,async()=>++i===1?{...success,usage:{...success.usage,costUsd:0.035}}:success);
  const paid=provider=>({provider,host:'companion',apiConsent:{provider,model:'fixture-model',billing:true,shareWork:false}});
  const claude={provider:'claude',budget:{maxOutputTokens:100,inputChars:2000,outputChars:3000,timeoutMs:1000,maxCostUsd:0.20}};
  f.change({dailyPaidCalls:0});
  for(const extra of [paid('openai-api'),paid('anthropic-api'),claude])await assert.rejects(f.ask(1,extra),/api.*limit/i);
  assert.equal(f.count,0);
  f.change({dailyPaidCalls:3});
  await f.ask(1,claude);await f.ask(2,claude);await f.ask(3,paid('openai-api'));
  await f.ask(4);
  await assert.rejects(f.ask(5,paid('anthropic-api')),/api.*limit/i);
  f.restart();
  const current=f.controls();
  assert.equal(current.calls,4);assert.equal(current.paidCalls,3);
  assert.equal(current.reportedCostUsd,0.035);assert.equal(current.reservedCostUsd,0.20);
  assert.equal(current.unknownCostCalls,3);assert.equal(current.unpricedCalls,2);
  assert.equal(current.remaining.dailyPaidCalls,0);
});
test('failed saves leave no in-memory grant to spend or duplicate reservation',async t=>{
  const f=setup(t);f.change({dailyCalls:1});
  const {store}=f.engine;
  const save=store.save;
  store.save=()=>{throw Error('Disk unavailable');};
  assert.throws(()=>f.change({dailyCalls:null}),/Disk unavailable/);
  assert.equal(f.controls().settings.dailyCalls,1);
  await assert.rejects(f.ask(1),/Disk unavailable/);
  assert.equal(f.count,0);assert.equal(f.controls().calls,0);
  store.save=save;
  await f.ask(1);
  assert.equal(f.count,1);
});

test('UTC rollover rechecks unsent preflight and never moves already started work',async t=>{
  let awaitPreflight,ready;
  const firstPending=new Promise(resolve=>{ready=resolve;});
  const approval=new Promise(resolve=>{awaitPreflight=resolve;});
  let starts=0,requested=0;
  const f=setup(t,async ({beforeDispatch})=>{
    if(!requested++){ready();await approval;}
    await beforeDispatch();starts++;return success;
  });
  f.advance(86_399_500);
  f.change({dailyCalls:1});
  const old=f.ask(1);
  await firstPending;
  f.advance(1000);
  await f.ask(2);
  awaitPreflight();
  await assert.rejects(old,/daily.*limit/i);
  assert.equal(starts,1);assert.equal(f.controls().calls,1);
  assert.equal(f.controls().uncertain,0);
});
test('an over-budget native response retains the reported usage while its answer stays unavailable',async t=>{
  const f=setup(t,async ({beforeDispatch})=>{
    await beforeDispatch();
    throw Object.assign(Error('answer_token_budget_exceeded'),{uncertainOutcome:true,
      reportedUsage:{known:true,inputTokens:75,outputTokens:225,extra:'private'}});
  });
  f.change({dailyOutputTokens:200});
  await assert.rejects(f.ask(1),/answer_token_budget_exceeded/);
  f.restart();
  const state=f.controls();
  assert.equal(state.uncertain,1);assert.equal(state.outputTokens,225);
  assert.equal(state.remaining.dailyOutputTokens,0);
  assert.doesNotMatch(JSON.stringify(f.engine.store.data.askReceipts),/private/);
  await assert.rejects(f.ask(2),/daily.*limit/i);
  assert.equal(f.count,1);
});
test('partial legacy records cannot silently reset today’s remaining allowance',async t=>{
  const f=setup(t),at=f.engine.clock();
  const old={at:new Date(at).toISOString(),dispatchCounted:true};
  f.engine.store.data.askReceipts={
    a:{...old,state:'redacted'},b:{...old,state:'completed',result:{provider:'codex',usage:success.usage}},
    c:{...old,state:'failed-before-dispatch'},d:{...old,state:'completed',dispatchCounted:false,result:{fixture:true}},
  };
  f.engine.store.data.handoffAttempts={e:{at,status:'pending'},f:{at,status:'not-sent'}};
  f.change({dailyCalls:3,dailyPaidCalls:1});
  f.restart();
  assert.equal(f.controls().calls,3);assert.equal(f.controls().paidCalls,1);
  assert.equal(f.controls().knownUsageCalls,1);assert.equal(f.controls().uncertain,1);
  assert.equal(f.controls().reservedOutputTokens,3000);
  await assert.rejects(f.ask(1),/daily.*limit/i);
});
