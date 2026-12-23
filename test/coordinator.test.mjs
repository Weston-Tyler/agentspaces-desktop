import test from 'node:test';
import assert from 'node:assert/strict';
import {coordinator} from '../app/coordinator.mjs';

function fixture(){
 let now=1700000000000;
 const row=(id,repository)=>({entryId:id,status:'available',hash:id,results:[],value:{title:id+' project',repository,brief:'A scoped outcome'},checkpoint:{revision:1,open:1,blocked:0}});
 const a=row('a','alpha'),b=row('b','beta');
 const decision=(id,links,title='Release window')=>({entryId:id,status:'open',hash:id,value:{title,question:'When?',blockedWork:links,options:[]}});
 const ds=[decision('d1',['a']),decision('d2',['b']),decision('both',['a','b'],'private cross-scope decision')];
 const source=(id)=>({id,title:id+' compiler',scopeId:'scope',account:'acct',topics:['parser'],provider:'claude'});
 const store={data:{},save(){}}, e={store,clock:()=>now,workspace:{index:{profile:{active:true,id:'scope',account:'acct'}},sessionAllowed:()=>true},catalog:[source('historic'),source('secret')],permissions:s=>({enrolled:s.id!=='secret',share:true,content:true,retrieve:true})};
 const rows=[a,b];e.workBoard={view:(_,q)=>{if(!e.workspace.index.profile.active)throw Error('scope denied');return {groupId:'group',items:rows.filter(r=>!q.entryId||r.entryId===q.entryId),coverage:{}};},decisions:()=>({items:ds}),artifacts:()=>({items:[]})};
 return {a,b,e,rows,ds,advance:()=>now+=31*864e5};
}
test('scope excludes mixed-project decisions, separates grouped actions and cannot mark stale snapshot',()=>{
 const {a,e}=fixture(),read=(method,input={})=>coordinator(e,method,input),scope={repositories:['alpha']};
 const project=read('brief',{scope});assert.equal(project.work.length,1);assert.ok(!JSON.stringify(project).includes('private cross-scope'));
 const portfolio=read('brief');assert.equal(portfolio.decisions.find(g=>g.title==='Release window').requests.length,2);
 read('review',{scope,snapshot:project.snapshot});assert.equal(read('brief',{scope}).changes.length,0);
 a.checkpoint.revision++;assert.throws(()=>read('review',{scope,snapshot:project.snapshot}),/changed/);assert.equal(read('brief',{scope}).changes[0].id,'a');
 assert.equal(read('brief').reviewedAt,null);e.workspace.index.profile.active=false;assert.throws(()=>read('brief'),/scope denied/);
});
test('dormant expertise is evidence ranked, distinct from availability and filtered before counting',()=>{
 const {a,e}=fixture();a.results.push({entryId:'r1',hash:'abc',value:{actor:'historic',summary:'parser compiler coverage',at:'2023-01-01'}});
 const r=coordinator(e,'expertise',{scope:{repositories:['alpha']},query:'compiler'});
 assert.deepEqual(r.items.map(s=>s.id),['historic']);assert.ok(r.items[0].references.some(ref=>ref.id==='r1'));assert.equal(r.items[0].availability,'unverified');
 assert.deepEqual(coordinator(e,'expertise',{scope:{repositories:['beta']},query:'compiler'}).items,[]);
});
test('objectives have revision checks, expiry and no authority',()=>{
 const {e,advance}=fixture(),scope={repositories:['alpha']};
 coordinator(e,'objective',{scope,revision:0,objective:'Deliver the pilot'});
 assert.throws(()=>coordinator(e,'objective',{scope,revision:0,objective:'overwrite'}),/changed/);
 assert.equal(coordinator(e,'brief',{scope}).objective,'Deliver the pilot');
 advance();assert.equal(coordinator(e,'brief',{scope}).objective,'');
});
test('revoked source grants remove a once-ranked expert and never expose the old name or counts',()=>{
 const {e,a}=fixture();a.results=[{entryId:'rx',value:{actor:'historic',summary:'compiler result'}}];
 assert.equal(coordinator(e,'expertise',{query:'compiler'}).items.length,1);
 e.permissions=()=>({enrolled:true,share:false,retrieve:true});
 assert.deepEqual(coordinator(e,'expertise',{query:'compiler'}).items,[]);
});
test('approval requests stay separate, stale project keys refuse and partial views disclose coverage',()=>{
 const {e,ds,rows}=fixture();ds[0].value.approval={targetSessionId:'t'};ds[0].value.question='Different limit';
 const brief=coordinator(e,'brief');
 const g=brief.decisions.find(d=>d.title==='Release window');assert.deepEqual(g.requests.map(r=>r.approval),[true,false]);
 assert.equal(brief.moves[0].page,'decisions');rows.splice(0,1);
 assert.throws(()=>coordinator(e,'brief',{scope:{repositories:['alpha']}}),/unavailable/);
});
test('bookmark uses exact account and objective cannot be replaced by a peer field',()=>{
 const {e}=fixture();const b=coordinator(e,'brief');
 coordinator(e,'review',{snapshot:b.snapshot});e.workspace.index.profile.account='different';
 assert.equal(coordinator(e,'brief').reviewedAt,null);
 assert.throws(()=>coordinator(e,'objective',{objective:'spoof',revision:0,authority:'owner'}),/Unknown/);
});
test('last explicit project survives reopening and a missing project cannot silently expand',()=>{
 const {e,rows}=fixture();coordinator(e,'select',{scope:{repositories:['alpha']}});
 assert.deepEqual(coordinator(e,'scopes').lastScope,{repositories:['alpha']});rows.shift();
 const unavailable=coordinator(e,'scopes');assert.equal(unavailable.lastUnavailable,true);assert.equal(unavailable.lastScope,null);
 coordinator(e,'select',{scope:{}});assert.equal(coordinator(e,'scopes').lastUnavailable,false);
});
test('analyst compares an explicit threshold with real board counts and cannot certify an outcome',()=>{
 const {e,a}=fixture(),scope={repositories:['alpha']};
 coordinator(e,'objective',{scope,revision:0,objective:'Clear open commitments',role:'analyst',target:{metric:'unresolved',maximum:0}});
 const current=coordinator(e,'brief',{scope});assert.equal(current.measure.value,1);assert.equal(current.measure.state,'above-target');
 a.checkpoint.open=0;assert.equal(coordinator(e,'brief',{scope}).measure.state,'within-target');
 a.checkpoint={expired:true};assert.equal(coordinator(e,'brief',{scope}).measure.state,'incomplete');
 assert.throws(()=>coordinator(e,'objective',{scope,revision:1,objective:'Bad metric',target:{metric:'score',maximum:-1}}),/metric/);
});
test('portable handoffs include citations without another scope or raw report body',async()=>{
 const {portableBrief}=await import('../ui/coordinator.js');const {e}=fixture();
 e.workBoard.artifacts=()=>({items:[{entryId:'report-1',value:{workEntryId:'a',name:'install-proof',artifact:{digest:'abcd',text:'RAW PRIVATE CONTENT'}}}]});
 const doc=portableBrief(coordinator(e,'brief',{scope:{repositories:['alpha']}}));
 assert.match(doc,/install-proof \[report-1\] SHA-256 abcd/);assert.doesNotMatch(doc,/RAW PRIVATE CONTENT|beta|private cross-scope/);
});
test('templates move settings across projects without source IDs, goals, dispatch grants or other extra fields',async()=>{
 const {readPreset,writePreset}=await import('../ui/coordinator-preset.js');
 const text=writePreset({objective:'private goal',id:'private-thread',role:'analyst',measure:{metric:'blocked',maximum:1,value:23}});
 assert.doesNotMatch(text,/private|23/);assert.deepEqual(readPreset(text),{role:'analyst',target:{metric:'blocked',maximum:1}});
 assert.throws(()=>readPreset(JSON.stringify({...JSON.parse(text),grant:'push'})),/fields/);
});
test('only completed workflow stages with completion evidence offer a handoff and an existing successor invalidates the preview',()=>{
 const {a,e}=fixture();a.value.workflow={template:'research-build-review',stage:'research'};
 assert.equal(coordinator(e,'brief').work[0].handoff,null);
 a.status='completed';a.results=[{entryId:'receipt',hash:'receipt-hash',value:{status:'completed',head:'sha'}}];
 const brief=coordinator(e,'brief');assert.deepEqual(brief.work[0].handoff,{stage:'build',head:'sha',resultId:'receipt'});
 a.nextStageEntryId='successor';assert.equal(coordinator(e,'brief').work[0].handoff,null);assert.throws(()=>coordinator(e,'review',{snapshot:brief.snapshot}),/changed/);
});
test('forget deletes only the selected settings and cannot discard a changed briefing',()=>{
 const {e,a}=fixture(),scope={repositories:['alpha']};coordinator(e,'objective',{scope,revision:0,objective:'Private objective'});coordinator(e,'objective',{revision:0,objective:'Portfolio goal'});
 const b=coordinator(e,'brief',{scope});a.checkpoint.revision++;
 assert.throws(()=>coordinator(e,'forget',{scope,snapshot:b.snapshot}),/changed/);
 coordinator(e,'forget',{scope,snapshot:coordinator(e,'brief',{scope}).snapshot});assert.equal(e.store.data.coordinatorPreferences.length,1);assert.equal(coordinator(e,'brief').objective,'Portfolio goal');assert.equal(coordinator(e,'brief',{scope}).work.length,1);
});
test('unavailable supplemental evidence keeps work readable and cannot overwrite a review position or prove a zero target',()=>{
 const {e,a}=fixture(),scope={repositories:['alpha']};coordinator(e,'objective',{scope,revision:0,objective:'Review',target:{metric:'decisions',maximum:0}});
 e.workBoard.decisions=()=>{throw Error('fixture off')};const brief=coordinator(e,'brief',{scope});
 assert.equal(brief.work.length,1);assert.deepEqual(brief.unavailable,['decisions']);assert.equal(brief.measure.state,'incomplete');
 assert.throws(()=>coordinator(e,'review',{scope,snapshot:brief.snapshot}),/unavailable/);
 delete a.checkpoint;coordinator(e,'objective',{scope,revision:1,objective:'Review',target:{metric:'blocked',maximum:0}});assert.equal(coordinator(e,'brief',{scope}).measure.state,'incomplete');
});

const commitmentInput={id:'a',action:'save',revision:0,lead:'Project lead',next:'Confirm all receipts',dueAt:1700000100000};
function report(a){
  a.status='completed';a.checkpoint.open=0;
  a.results.push({entryId:'proof',hash:'a'.repeat(64),value:{status:'completed',head:'1'.repeat(40),summary:'Reviewed',branch:'feature',evidence:'E'.repeat(11000)}});
}
test('owner follow-ups persist across scopes and reopening, while the work claim stays untouched',()=>{
  const {e,a,advance}=fixture();
  const before=coordinator(e,'brief');
  coordinator(e,'commitment',commitmentInput);
  assert.equal(a.status,'available');
  assert.throws(()=>coordinator(e,'review',{snapshot:before.snapshot}),/changed/);
  assert.throws(()=>coordinator(e,'commitment',commitmentInput),/changed/);
  e.store.data=JSON.parse(JSON.stringify(e.store.data));
  const get=()=>coordinator(e,'brief',{scope:{repositories:['alpha'],item:'a'}}).work[0];
  assert.equal(get().commitment.lead,'Project lead');
  assert.equal(get().commitment.state,'upcoming');
  a.checkpoint.blocked=1;
  assert.equal(get().commitment.state,'waiting');
  advance();assert.equal(get().commitment.state,'overdue');
  assert.ok(coordinator(e,'brief').moves.some(m=>m.reason.includes('overdue')));
  assert.equal(coordinator(e,'brief',{scope:{repositories:['beta']}}).work[0].commitment,null);
  assert.throws(()=>coordinator(e,'commitment',{...commitmentInput,scope:{repositories:['beta']}}),/unavailable/);
  e.workspace.index.profile.account='another';assert.equal(get().commitment,null);
});
test('owner accepts exact current evidence, with no native work or authority implied',()=>{
  const {e,a}=fixture();coordinator(e,'commitment',commitmentInput);report(a);
  const get=()=>coordinator(e,'brief').work[0];
  assert.equal(get().commitment.state,'reported');assert.equal(get().acceptable,true);
  assert.equal(get().latest.evidencePreview.length,240);
  const ref={id:a.entryId,resultId:'proof',hash:a.results[0].hash};
  assert.equal(coordinator(e,'evidence',ref).evidence.length,11000);
  const accept={...ref,revision:1,action:'accept',head:'1'.repeat(40)};
  for(const bad of [{head:'bad'},{resultId:'stale'},{hash:'stale'}])
    assert.throws(()=>coordinator(e,'commitment',{...accept,...bad}),/changed/);
  a.resultsTruncated=true;assert.equal(get().acceptable,false);a.resultsTruncated=false;
  assert.throws(()=>coordinator(e,'commitment',{...accept,approval:true}),/Unknown/);
  coordinator(e,'commitment',accept);
  assert.equal(get().commitment.state,'accepted');
  a.results[0].hash='b'.repeat(64);
  assert.throws(()=>coordinator(e,'evidence',ref),/changed/);
  assert.equal(get().commitment.state,'superseded');
  assert.equal(get().commitment.acceptanceCurrent,false);
  coordinator(e,'commitment',{id:'a',action:'clear',revision:2});
  assert.equal(get().commitment,null);assert.equal(get().commitmentRevision,3);
  assert.throws(()=>coordinator(e,'commitment',commitmentInput),/changed/);
});
test('commitment validation and failed writes preserve the original owner record',()=>{
  const {e}=fixture();
  for(const bad of [{next:' '},{lead:'x'.repeat(121)},{dueAt:0},{dueAt:1.5},{action:'accept'},{id:'missing'},{action:'approve'}])
    assert.throws(()=>coordinator(e,'commitment',{...commitmentInput,...bad}));
  coordinator(e,'commitment',commitmentInput);
  e.store.save=()=>{throw Error('full');};
  assert.throws(()=>coordinator(e,'commitment',{id:'a',action:'clear',revision:1}),/full/);
  assert.equal(coordinator(e,'brief').work[0].commitment.next,commitmentInput.next);
});
