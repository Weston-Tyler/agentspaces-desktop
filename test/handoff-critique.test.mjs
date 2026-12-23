import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Engine} from '../app/engine.mjs';
import {Store} from '../app/store.mjs';
import {FabricAdapter} from '../app/fabric.mjs';
import {workstreamBrief} from '../app/coordinator.mjs';
import {handoff} from '../ui/review-handoff.js';
import {reviewAction,reviewView,sendForReview} from '../app/handoff-return.mjs';

async function setup(t) {
  const root=mkdtempSync(join(tmpdir(),'review-cycle-'));
  let engine;
  const open=()=>{
    engine=new Engine(new Store(root),new FabricAdapter({stateRoot:root}));
    engine.workspace.index={profile:{active:true,id:'scope',account:'pilot',policy:'local-retrieval'}};
  };
  const close=()=>{engine.workBoard.close();engine.fabric.close();};
  t.after(()=>{close();rmSync(root,{recursive:true,force:true});});
  open();
  const b=engine.workBoard;
  const {entryId:workId}=await b.mutate({action:'create',title:'Onboarding',repository:'Desktop',brief:'Test restart safety.',allowedFiles:'docs',base:'abc',deliveryId:'review-cycle-test-create'},null);
  const base={workId,scope:{repositories:['Desktop']}};
  const draft={question:'Is the result reproducible?',include:['brief']};
  await reviewAction(b,'track',{...base,draft,expected:handoff(workstreamBrief(b,null,{entryId:workId}),draft)});
  const view=()=>reviewView(engine.workBoard,base).requests[0];
  const single={...base,requestId:view().id,provider:'codex',confirm:true};
  const cycle={...single,cycle:'critique',sourceHash:view().sourceHash};
  const calls=[];
  const invoke=async args=>{
    await args.beforeDispatch();
    calls.push(args);
    return {text:'Saved provider answer '+calls.length,nativeThreadId:'test-'+calls.length,
      usage:calls.length===1?{known:true,inputTokens:42,outputTokens:7,extra:'private'}:undefined};
  };
  return {get engine(){return engine;},reopen(){close();open();},view,single,cycle,calls,invoke,
    send:(input=cycle,call=invoke)=>sendForReview(engine.workBoard,input,call)};
}

test('owner-approved review runs once in order and reopens with exact returned evidence',async t=>{
  const f=await setup(t);
  const r=await f.send();
  assert.equal(r.status,'returned');
  assert.equal(r.cycle,'critique');
  assert.equal(r.duplicate,false);
  assert.deepEqual(r.steps.map(s=>s.stage),['draft','critique','revision']);
  assert.deepEqual(f.calls.map(c=>c.provider),['codex','claude','codex']);
  assert.match(f.calls[1].question,/challenge/i);
  assert.match(f.calls[2].question,/revise/i);
  assert.doesNotMatch(f.calls[0].context,/Saved provider answer/);
  assert.match(f.calls[1].context,/Saved provider answer 1/);
  assert.match(f.calls[2].context,/Saved provider answer 1/);
  assert.match(f.calls[2].context,/Saved provider answer 2/);
  for(const args of f.calls) {
    assert.match(args.context,/Test restart safety/);
    assert.equal(args.budget.maxOutputTokens,1000);
    assert.ok(args.question.length+args.context.length+300<args.budget.inputChars);
  }
  assert.doesNotMatch(JSON.stringify(f.engine.store.data.handoffAttempts),/Saved provider answer|Test restart safety/);
  f.reopen();
  const answers=f.view().replies;
  assert.equal(answers.length,3);
  assert.deepEqual(answers.find(a=>a.stage==='draft').usage,{known:true,inputTokens:42,outputTokens:7,totalTokens:49});
  assert.deepEqual(answers.find(a=>a.stage==='critique').usage,{known:false});
  for(const step of r.steps)assert(answers.some(a=>a.id===step.id&&a.hash===step.hash&&!a.decision));
  assert.equal((await f.send()).duplicate,true);
  assert.equal(f.calls.length,3);
});

test('requires exact consent, source and matching independent Codex draft, reuses a prior draft',async t=>{
  const f=await setup(t);
  for(const patch of [{confirm:false},{sourceHash:'stale'},{provider:'claude'},{cycle:'recursive'},{priorHash:'orphan'},{priorId:'unknown'},{maxRounds:100}])
    await assert.rejects(f.send({...f.cycle,...patch}));
  assert.equal(f.calls.length,0);
  await f.send(f.single);
  const [prior]=f.view().replies;
  const exact={...f.cycle,priorId:prior.id,priorHash:prior.hash};
  await assert.rejects(f.send({...exact,priorHash:'wrong'}));
  assert.equal(f.calls.length,1);
  const round=await f.send(exact);
  assert.equal(round.steps[0].duplicate,true);
  assert.equal(round.steps[0].hash,prior.hash);
  assert.equal(f.calls.length,3);
  for(const step of round.steps.slice(1))await assert.rejects(f.send({...exact,priorId:step.id,priorHash:step.hash}));
  assert.equal((await f.send()).duplicate,true);
  assert.equal(f.calls.length,3);
});

test('no duplicate turns on simultaneous clicks or after an uncertain critique',async t=>{
  const f=await setup(t);
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const first=f.send(f.cycle,async args=>{
    const result=await f.invoke(args);
    await gate;
    if(args.provider==='claude')throw Error('Connection dropped');
    return result;
  });
  await assert.rejects(f.send(),/unresolved/);
  release();
  await assert.rejects(first,/unconfirmed/);
  assert.equal(f.calls.length,2);
  assert.equal(f.view().replies.length,1);
  f.reopen();
  await assert.rejects(f.send(),/unresolved/);
  assert.equal(f.calls.length,2);
});

test('definitely unsent phase can be retried with fresh consent, reusing earlier answers',async t=>{
  const f=await setup(t);
  await assert.rejects(f.send(f.cycle,async args=>{
    if(args.provider==='claude')throw Error('Sign in required');
    return f.invoke(args);
  }),/Not sent/);
  f.reopen();
  assert.equal(f.calls.length,1);
  assert.equal((await f.send()).steps[0].duplicate,true);
  assert.equal(f.calls.length,3);
});

test('a changed work item before dispatch stops all remaining phases',async t=>{
  const f=await setup(t);
  await assert.rejects(f.send(f.cycle,async args=>{
    if(args.provider==='claude')await f.engine.workBoard.mutate({action:'claim',entryId:f.cycle.workId,deliveryId:'review-cycle-claim'},null);
    return f.invoke(args);
  }),/changed/);
  assert.equal(f.calls.length,1);
  assert.equal(f.view().stale,true);
  await assert.rejects(f.send());
  assert.equal(f.calls.length,1);
});

test('out-of-contract provider responses halt the cycle without replaying a possible turn',async t=>{
  const f=await setup(t);
  await assert.rejects(f.send(f.cycle,async args=>{
    const answer=await f.invoke(args);
    return {...answer,uncertainOutcome:true};
  }),/unconfirmed/);
  assert.equal(f.view().replies.length,0);
  assert.equal(f.view().attempts[0].stage,'draft');
  assert.equal(f.view().attempts[0].status,'uncertain');
  await assert.rejects(f.send(),/unresolved/);
  assert.equal(f.calls.length,1);
});

test('daily allowance stops between review stages and resumes only the outstanding step',async t=>{
  const {changeUsageControls,usageControls}=await import('../app/usage-controls.mjs');
  const f=await setup(t);
  changeUsageControls(f.engine,{dailyCalls:2,dailyPaidCalls:0,dailyOutputTokens:3000});
  await assert.rejects(f.send(),/daily.*limit/i);
  assert.deepEqual(f.calls.map(c=>c.provider),['codex','claude']);
  f.reopen();
  const spent=usageControls(f.engine);
  assert.equal(spent.calls,2);assert.equal(spent.paidCalls,0);
  assert.equal(spent.outputTokens,7);assert.equal(spent.reservedOutputTokens,1000);
  assert.equal(spent.unknownUsageCalls,1);
  await assert.rejects(f.send(),/daily.*limit/i);
  changeUsageControls(f.engine,{dailyCalls:3});
  assert.equal((await f.send()).steps.filter(s=>s.duplicate).length,2);
  assert.equal((await f.send()).duplicate,true);
  assert.equal(f.calls.length,3);assert.equal(usageControls(f.engine).calls,3);
});
