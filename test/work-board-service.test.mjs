import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../app/store.mjs';
import { Engine } from '../app/engine.mjs';
import { WorkBoard } from '../app/work-board-service.mjs';
import { cbor } from '@agentspaces/client';
function fixture(t) {
 const root=mkdtempSync(join(tmpdir(),'as-board-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 let now=Date.now();const engine=new Engine(new Store(root),{diagnostics:()=>({}),close(){}},{clock:()=>now,nativeFactory:()=>{throw Error('No native calls');}});
 engine.workspace.index={profile:{id:'scope',account:'synthetic-account',active:true,policy:'local-retrieval'}};
 // Permission checks are exercised over HTTP separately; here isolate lifecycle behavior.
 engine.discussions.participant=b=>{if(b.revoked)throw Error('revoked');return {id:b.sessionId,scopeId:'scope',account:'synthetic-account'};};
 return {root,engine,board:engine.workBoard,advance:ms=>now+=ms};
}
const create={action:'create',deliveryId:'create-fixture-0001',title:'Work item',brief:'Goal and tests',repository:'https://example.invalid/repo',base:'a'.repeat(40),allowedFiles:'src/one.js'};
const progress=id=>({action:'update',entryId:id,deliveryId:'update-fixture-0001',status:'blocked',summary:'Needs input',branch:'test/work',head:'b'.repeat(40),evidence:'Synthetic evidence'});
test('create, exact claim, progress, completion and receipts survive restart',async t=>{
 const f=fixture(t),a={sessionId:'a'},b={sessionId:'b'};
 const item=await f.board.mutate(create,a);const duplicate=await f.board.mutate(create,a);assert.equal(duplicate.entryId,item.entryId);assert.equal(duplicate.duplicate,true);
 await assert.rejects(f.board.mutate({...create,title:'different'},a),/reused/);
 await f.board.mutate({action:'claim',entryId:item.entryId,deliveryId:'claim-fixture-0001'},b);
 await assert.rejects(f.board.mutate(progress(item.entryId),a),/live claim/);
 await f.board.mutate(progress(item.entryId),b);
 const complete={...progress(item.entryId),action:'complete',deliveryId:'complete-fixture-0001'};
 await assert.rejects(f.board.mutate({...complete,evidence:''},b),/evidence/);
 await f.board.mutate(complete,b);
 const restored=new WorkBoard(f.engine);const view=restored.view(b);
 assert.equal(view.items.length,1);assert.equal(view.items[0].status,'completed');assert.equal(view.items[0].results.length,2);
 assert.equal((await restored.mutate(complete,b)).duplicate,true);assert.equal(f.engine.modelCalls,0);
});
test('simultaneous claims have one winner; expiry enables a new holder',async t=>{
 const f=fixture(t),item=await f.board.mutate(create,null);
 const outcomes=await Promise.allSettled(['a','b'].map(sessionId=>f.board.mutate({action:'claim',entryId:item.entryId,leaseMinutes:1,deliveryId:'race-claim-'+sessionId},{sessionId})));
 assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
 f.advance(61000);
 await assert.rejects(f.board.mutate(progress(item.entryId),{sessionId:'a'}),/live claim/);
 await f.board.mutate({action:'claim',entryId:item.entryId,deliveryId:'new-claim-0001'},{sessionId:'b'});
 assert.equal(f.board.view(null).items[0].status,'claimed');
});
test('revocation and workspace replacement deny reads and duplicate writes',async t=>{
 const f=fixture(t),a={sessionId:'a'};await f.board.mutate(create,a);
 a.revoked=true;assert.throws(()=>f.board.view(a),/revoked/);await assert.rejects(f.board.mutate(create,a),/revoked/);
 f.engine.workspace.index.profile.active=false;assert.throws(()=>f.board.view(null),/active/);
 f.engine.workspace.index.profile.active=true;f.engine.workspace.index.profile.id='other';assert.throws(()=>f.board.view(null),/another workspace/);
});
test('tampering fails closed on every reopen',async t=>{
 const f=fixture(t);await f.board.mutate(create,null);
 const path=join(f.root,'work-board','replica.cbor'),saved=cbor.loads(readFileSync(path));
 saved.replica.states[0].record.payload=cbor.dumps({title:'forged'});writeFileSync(path,cbor.dumps(saved));
 const restored=new WorkBoard(f.engine);
 assert.throws(()=>restored.view(null),/verification failed/);assert.throws(()=>restored.view(null),/verification failed/);
});

test('overlapping live repository paths block another lane while disjoint paths remain claimable',async t=>{
 const f=fixture(t),a={sessionId:'a'},b={sessionId:'b'};
 const first=await f.board.mutate(create,a);
 const overlap=await f.board.mutate({...create,deliveryId:'create-overlap-0001',allowedFiles:'src/'},b);
 const disjoint=await f.board.mutate({...create,deliveryId:'create-disjoint-0001',allowedFiles:'docs/readme.md'},b);
 await f.board.mutate({action:'claim',entryId:first.entryId,deliveryId:'claim-first-0001'},a);
 await assert.rejects(f.board.mutate({action:'claim',entryId:overlap.entryId,deliveryId:'claim-overlap-0001'},b),/overlaps/);
 await f.board.mutate({action:'claim',entryId:disjoint.entryId,deliveryId:'claim-disjoint-0001'},b);
 await assert.rejects(f.board.mutate({action:'renew',entryId:first.entryId,deliveryId:'renew-wrong-0001'},b),/live claim/);
 f.advance(5000);
 await f.board.mutate({action:'renew',entryId:first.entryId,deliveryId:'renew-right-0001'},a);
});

test('a fresh process can restore the board and a concurrent writer cannot overwrite it',async t=>{
 const f=fixture(t);await f.board.mutate(create,null);
 const {execFileSync}=await import('node:child_process');
 const script=`import {WorkBoard} from ${JSON.stringify(new URL('../app/work-board-service.mjs',import.meta.url).href)};
 const engine={store:{root:process.argv[1]},clock:Date.now,catalog:[],workspace:{index:{profile:{id:'scope',account:'synthetic-account',active:true,policy:'local-retrieval'}}}};
 console.log(new WorkBoard(engine).view(null).items.length);`;
 assert.equal(execFileSync(process.execPath,['--input-type=module','-e',script,f.root],{encoding:'utf8'}).trim(),'1');
 const lock=join(f.root,'work-board','writer.lock');writeFileSync(lock,'synthetic interrupted writer');
 await assert.rejects(f.board.mutate({...create,deliveryId:'locked-create-0001'},null),/writer busy or interrupted/);
 assert.equal(f.board.view(null).items.length,1);
});

test('expired renewal and conservative path conflicts expose work errors without changing ownership',async t=>{
 const f=fixture(t),a={sessionId:'a'},b={sessionId:'b'},first=await f.board.mutate({...create,allowedFiles:'src/{alpha,beta}.js'},a);
 await assert.rejects(f.board.mutate({action:'renew',entryId:first.entryId,deliveryId:'renew-unheld-0001'},a),error=>error.code==='work_claim_expired');
 const other=await f.board.mutate({...create,deliveryId:'other-live-create-0001',allowedFiles:'docs/readme.md'},b);await f.board.mutate({action:'claim',entryId:other.entryId,deliveryId:'other-live-claim-0001'},b);
 await assert.rejects(f.board.mutate({action:'claim',entryId:first.entryId,deliveryId:'claim-conservative-0001'},a),error=>error.code==='work_paths_conflict');
 assert.equal(f.board.view(a).items.find(x=>x.entryId===first.entryId).status,'available');
 assert.equal(f.board.view(a).items.find(x=>x.entryId===other.entryId).status,'claimed');
});
test('research, build and review handoffs use signed completion evidence and preserve scope across restart', async t => {
  const f = fixture(t), first = {sessionId:'researcher'}, second = {sessionId:'builder'};
  const research = await f.board.mutate({...create, workflow:'research-build-review'}, first);
  const handoff = id => ({action:'handoff', entryId:id, deliveryId:'handoff-'+id});
  await assert.rejects(f.board.mutate(handoff(research.entryId), second), /completed/);
  const finish = async (id, source, head) => {
    await f.board.mutate({action:'claim', entryId:id, deliveryId:'claim-'+id}, source);
    return f.board.mutate({...progress(id), action:'complete', deliveryId:'complete-'+id, head}, source);
  };
  const signedResearch = await finish(research.entryId, first, 'b'.repeat(40));
  const [build, sameBuild] = await Promise.all([
    f.board.mutate(handoff(research.entryId), first),
    f.board.mutate({...handoff(research.entryId), deliveryId:'concurrent-second'}, second),
  ]);
  assert.equal(build.entryId, sameBuild.entryId);
  assert.equal(f.board.view(second, {entryId:research.entryId}).items[0].nextStageEntryId, build.entryId);
  const item = f.board.view(second, {entryId:build.entryId}).items[0];
  assert.equal(item.status, 'available');
  assert.equal(item.value.workflow.stage, 'build');
  assert.equal(item.value.workflow.previousResultEntryId, signedResearch.resultEntryId);
  assert.equal(item.value.base, 'b'.repeat(40));
  assert.equal(item.value.allowedFiles, create.allowedFiles);
  assert.equal(item.value.brief, create.brief);
  await finish(build.entryId, second, 'c'.repeat(40));
  const restored = new WorkBoard(f.engine);
  const review = await restored.mutate(handoff(build.entryId), second);
  assert.equal(restored.view(first, {entryId:review.entryId}).items[0].value.workflow.rootEntryId, research.entryId);
  await finish(review.entryId, first, 'c'.repeat(40));
  await assert.rejects(f.board.mutate(handoff(review.entryId), first), /final/);
  assert.equal(restored.view(first).items.length, 3);
  assert.equal(f.engine.modelCalls, 0);
  await assert.rejects(restored.mutate(handoff(research.entryId), {...first, revoked:true}), /revoked/);
});

test('handoff rejects standalone work, expired evidence and foreign workflow fields', async t => {
  const f = fixture(t);
  const single = await f.board.mutate(create, null);
  await assert.rejects(f.board.mutate({action:'handoff', entryId:single.entryId, deliveryId:'plain-handoff'}, null), /workflow/);
  await assert.rejects(f.board.mutate({...create, deliveryId:'bogus-recipe', workflow:'unknown'}, null), /workflow/);
  const work = await f.board.mutate({...create, deliveryId:'expiry-recipe',workflow:'research-build-review'}, null);
  await f.board.mutate({action:'claim', entryId:work.entryId, deliveryId:'expiry-claim'}, null);
  await f.board.mutate({...progress(work.entryId), action:'complete', deliveryId:'expiry-result'}, null);
  f.advance(31 * 86400000);
  await assert.rejects(f.board.mutate({action:'handoff', entryId:work.entryId, deliveryId:'expiry-follow'}, null), /evidence/);
});

test('commitment checkpoint carries ten promises through restart, reassignment and concurrent edits', async t => {
  const f=fixture(t), a={sessionId:'lead'}, b={sessionId:'successor'};
  const {entryId}=await f.board.mutate(create,a);
  const claim=(board,actor,deliveryId)=>board.mutate({action:'claim',entryId,deliveryId,leaseMinutes:1},actor);
  const edit=(revision,change,deliveryId)=>({action:'checkpoint',entryId,revision,deliveryId,...change});
  const capture=edit(0,{source:'Discussion 12, message 7',approach:'Keep the existing storage adapter.',nextStep:'Verify the retry path.',add:Array.from({length:10},(_,i)=>'Promised follow-up '+(i+1))},'checkpoint-add-ten');
  await assert.rejects(f.board.mutate(capture,b),/claim/);
  await claim(f.board,a,'checkpoint-claim-first');
  await f.board.mutate(capture,a);
  assert.equal((await f.board.mutate(capture,a)).duplicate,true);
  assert.equal(f.board.view(a).items[0].checkpoint.open,10);
  assert.equal(f.board.view(a).items[0].checkpoint.rows,undefined);
  await assert.rejects(f.board.mutate(edit(0,{source:'note',add:['Another']},'checkpoint-stale-edit'),a),/changed/);
  const end={...progress(entryId),action:'complete',deliveryId:'checkpoint-close-parent'};
  await assert.rejects(f.board.mutate(end,a),/unresolved/);
  assert.equal(f.board.view(a).items[0].resultCount,0);
  const restore=new WorkBoard(f.engine); f.advance(61000); await claim(restore,b,'checkpoint-claim-next');
  const view=()=>restore.view(b,{entryId}).items[0].checkpoint;
  assert.equal(view().approach,capture.approach);assert.equal(view().nextStep,capture.nextStep);assert.equal(view().rows.length,10);
  const resolve=(revision,rowId,why)=>edit(revision,{source:'review note',rowId,state:'done',reason:why},'checkpoint-resolve-'+rowId);
  await assert.rejects(restore.mutate(resolve(1,1,''),b),/reason/i);
  const concurrent=await Promise.allSettled([restore.mutate(resolve(1,1,'Test proof R1'),b),restore.mutate(resolve(1,2,'Proof R2'),b)]);
  assert.equal(concurrent.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(view().open,9);assert.equal(view().rows[0].source,capture.source);assert.equal(view().rows[0].reason,'Test proof R1');
  await restore.mutate(edit(2,{source:'revision note',rowId:1,state:'open',reason:'Candidate changed'},'checkpoint-reopen-row'),b);
  for(let i=1;i<=10;i++)await restore.mutate(edit(i+2,{source:'review note',rowId:i,state:i===10?'dropped':'done',reason:i===10?'Owner removed duplicate':'Receipt '+i},'checkpoint-final-'+i),b);
  assert.equal(view().open,0);assert.equal(view().rows.length,10);
  await restore.mutate(end,b);assert.equal(restore.view(b,{entryId}).items[0].status,'completed');
  assert.throws(()=>restore.view({...b,revoked:true},{entryId}),/revoked/);
  assert.equal(f.engine.modelCalls,0);
});

test('quiet follow-ups preserve decision provenance past the 20-change feed and never imply an expired list is clear',async t=>{
 const f=fixture(t),{entryId}=await f.board.mutate(create,null);
 await f.board.mutate({action:'claim',deliveryId:'quiet-claim-owner',entryId},null);
 const put=(revision,patch)=>f.board.mutate({action:'checkpoint',entryId,deliveryId:'quiet-checkpoint-'+revision,revision,source:'message-'+revision,...patch},null);
 await put(0,{approach:'Use native permissions.',nextStep:'Inspect the existing receipt.',add:['Check the receipt']});
 for(let i=1;i<=21;i++)await put(i,{rowId:1,state:i%2?'deferred':'blocked',reason:'Waiting on review '+i});
 const c=f.board.view(null,{entryId}).items[0].checkpoint;
 assert.equal(c.open,1);assert.equal(c.changes.length,20);assert.equal(c.historyTruncated,true);
 assert.equal(c.approachAt.source,'message-0');assert.equal(c.rows[0].source,'message-0');
 assert.equal(c.rows[0].state,'deferred');
 await assert.rejects(put(22,{add:['Check the receipt','Another item']}),/already has/);
 assert.equal(f.board.view(null,{entryId}).items[0].checkpoint.total,1);
 f.advance(31*86400000);const expired=f.board.view(null,{entryId}).items[0].checkpoint;
 assert.equal(expired.expired,true);assert.equal(expired.open,undefined);assert.equal(expired.rows,undefined);
});
