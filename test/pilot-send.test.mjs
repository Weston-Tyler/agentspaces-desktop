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
import {reviewAction,reviewQueue,reviewView,sendForReview} from '../app/handoff-return.mjs';
test('one native send, durable reply, exact cross-provider comparison and no replay on uncertainty',async t=>{
 const root=mkdtempSync(join(tmpdir(),'pilot-unit-'));let e;
 function open(){e=new Engine(new Store(root),new FabricAdapter({stateRoot:root}));e.workspace.index={profile:{active:true,id:'scope',account:'pilot',policy:'local-retrieval'}};return e.workBoard}
 const close=()=>{e.workBoard.close();e.fabric.close()};t.after(()=>{close();rmSync(root,{recursive:true,force:true})});
 let b=open();const {entryId:workId}=await b.mutate({action:'create',title:'Desktop onboarding',repository:'Desktop',brief:'Review the restart check.',allowedFiles:'docs',base:'rev',deliveryId:'pilot-test-create'},null);
 const scope={repositories:['Desktop']},draft={question:'Is evidence sufficient?',include:['brief']},base={workId,scope};
 await reviewAction(b,'track',{...base,draft,expected:handoff(workstreamBrief(b,null,{entryId:workId}),draft)});
 const r=()=>reviewView(b,base).requests[0],p={...base,requestId:r().id,provider:'codex',confirm:true};
 const ag=await import('../app/antigravity-reviews.mjs');const device=ag.issue(e,'Primary'),other=ag.issue(e,'Other'),deviceId=ag.device(e,device);
 const sheet={...base,requestId:r().id,deviceId,confirm:true};ag.changeShare(e,sheet);
 const list=async t=>(await ag.exchange(e,t,'list',{})).reviews;assert.equal((await list(other)).length,0);const [card]=await list(device);assert.ok(card.handoff.includes('Is evidence sufficient?'));
 await assert.rejects(ag.exchange(e,other,'reply',{id:card.id,answer:'no'}));ag.changeShare(e,{...sheet,revoke:true});assert.equal((await list(device)).length,0);
 await assert.rejects(ag.exchange(e,device,'reply',{id:card.id,answer:'no'}));
 let calls=0;const invoke=async({beforeDispatch,context})=>{await beforeDispatch();calls++;return {text:'Checked the saved record.',nativeThreadId:'fresh',nativeTurnId:'turn'}};
 await assert.rejects(sendForReview(b,{...p,confirm:false},invoke));await sendForReview(b,p,invoke);await sendForReview(b,p,invoke);assert.equal(calls,1);
 const paired=await Promise.allSettled([sendForReview(b,p,invoke),sendForReview(b,{...p,provider:'claude'},async()=>{throw Error('Native sign-in required')})]);
 assert.equal(paired[0].value.duplicate,true);assert.match(paired[1].reason.message,/Not sent/);assert.equal(calls,1);
 close();b=open();const a=r().replies[0];assert.equal(a.origin,'Native provider answer');assert.equal(reviewQueue(b,{scope}).items[0].waiting,1);
 const next={...p,provider:'claude',priorId:a.id,priorHash:a.hash};await assert.rejects(sendForReview(b,{...next,priorHash:'wrong'},invoke));
 await assert.rejects(sendForReview(b,next,async({beforeDispatch,context})=>{assert.ok(context.includes(a.answer));await beforeDispatch();calls++;throw Error('lost response')}));await assert.rejects(sendForReview(b,next,invoke));assert.equal(calls,2);
 const claude={...p,provider:'claude'};await sendForReview(b,claude,invoke);await sendForReview(b,claude,invoke);assert.equal(calls,3);
 close();b=open();assert.deepEqual(r().replies.map(x=>x.source).sort(),['claude','codex']);
 ag.changeShare(e,sheet);const [link]=await list(device);const reply={id:link.id,answer:'Test result',evidence:'Fixture',disputes:''};
 await ag.exchange(e,device,'reply',reply);await ag.exchange(e,device,'reply',reply);await assert.rejects(ag.exchange(e,device,'reply',{...reply,answer:'Different'}));
 assert.equal(r().replies.filter(a=>a.source==='Antigravity').length,1);assert.match(r().replies.find(a=>a.source==='Antigravity').origin,/unverified/);

});
test('one project can be connected without discovering or granting any native session',async t=>{
 const root=mkdtempSync(join(tmpdir(),'pilot-scope-'));const e=new Engine(new Store(root),new FabricAdapter({stateRoot:root}));
 t.after(()=>{e.workBoard.close();e.fabric.close();rmSync(root,{recursive:true,force:true})});let probes=0;
 e.probe=async()=>{probes++;throw Error('Unexpected native discovery')};
 const input={projectOnly:true,providers:['codex','claude'],hosts:['local'],policy:'local-retrieval',account:'pilot',roots:{local:[root]},indexFiles:false};
 await e.workspace.scan(input);assert.equal(probes,0);assert.equal(e.workspace.index.sessions.length,0);
 assert.equal(e.workspace.sessionAllowed({scopeId:e.workspace.index.profile.id,host:'local',provider:'codex',account:'pilot',cwd:root}),false);
 assert.throws(()=>e.workspace.validate({...input,roots:{}}));
});
