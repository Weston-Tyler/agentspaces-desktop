import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewDeliveries,deliveryState} from '../app/delivery-review.mjs';
import {messageDelivery} from '../app/conversation-routing.mjs';
import {quietCatchup} from '../ui/coordinator-tools.js';
const member={sessionId:'session',alias:'codex1',provider:'codex',nativeThreadId:'thread',account:'owner',scopeId:'workspace'};
function setup(){
 const grant={enrolled:true,share:true,retrieve:true,content:true};
 const target={sessionId:'session',requestId:'id',status:'native-agent-unavailable',undispatched:true};
 const effect={sessionId:'session',discussionId:'room',messageId:'msg',requestId:'id',undispatched:true,reasonCode:'SECRET_DIAGNOSTIC'};
 const data={discussions:[{id:'room',title:'Example',members:[member],messages:[{id:'msg',at:'2026-01-01',text:'PRIVATE_BODY',targets:[target]}]}],codexDiscussionDeliveries:{id:effect}};
 const engine={store:{data},workspace:{index:{profile:{id:'workspace',account:'owner',active:true,policy:'local-retrieval'}},sessionAllowed:()=>true},session:()=>member,permissions:()=>grant,discussions:{allowed:()=>true}};
 return {grant,target,data,effect,engine,read:options=>reviewDeliveries(engine,{recoveryEligible:()=>true},options)};
}
test('receipts project original references, respect current grants and omit raw content',()=>{
 const f=setup();assert.equal(f.read().items[0].canRecover,true);
 assert.doesNotMatch(JSON.stringify(f.read()),/PRIVATE_BODY|SECRET_DIAGNOSTIC/);
 for(const key of Object.keys(f.grant)){f.grant[key]=false;assert.equal(f.read().total,0);f.grant[key]=true;}
 f.engine.workspace.sessionAllowed=()=>false;assert.equal(f.read().total,0);
});
test('accepted receipt wins over stale unsent fields only for the matching thread and request',()=>{
 const f=setup(), r={clientId:'id',nativeThreadId:'other',acceptedAt:'today'};
 f.data.codexDiscussionNativeReceipts={id:r};assert.equal(f.read().items[0].state,'unknown');
 r.nativeThreadId='thread';assert.equal(f.read().items[0].state,'accepted');assert.equal(f.read({attentionOnly:true}).total,0);
 f.target.status='native-participant-contributed';f.target.reasonCode='native_rpc_timeout';assert.equal(f.read().items[0].state,'replied');
 assert.equal(messageDelivery({targets:[f.target]}).targets[0].reasonCode,null);
 assert.equal(deliveryState({undispatched:true},{uncertainOutcome:true}),'unknown');
});
test('return checks coalesce repeated notifications, stay silent while hidden, and stop after disposal',async()=>{
 const win=new EventTarget(),doc=new EventTarget(),shown=[];let reads=0;
 const stop=quietCatchup({win,doc,connected:()=>true,read:async()=>++reads,show:r=>shown.push(r)});
 doc.hidden=true;win.dispatchEvent(new Event('online'));doc.hidden=false;
 for(let i=0;i<8;i++)win.dispatchEvent(new Event('online'));
 await new Promise(r=>setTimeout(r,200));assert.deepEqual(shown,[1]);
 stop();win.dispatchEvent(new Event('online'));await new Promise(r=>setTimeout(r,150));assert.equal(reads,1);
});

test('a late direct room answer is visible even when the provider never acknowledged the input',()=>{
 const f=setup(), messages=f.data.discussions[0].messages;
 const reply={id:'actual-reply',at:'2026-01-02',source:member,replyTo:'msg',text:'PRIVATE_ANSWER'};
 messages.push({...reply,id:'other',replyTo:'different'},{...reply,id:'sample',synthetic:true},
   {...reply,id:'different-thread',source:{...member,nativeThreadId:'different'}});
 assert.equal(f.read().items[0].state,'not-sent');
 messages.push(reply);
 const row=f.read().items[0];
 assert.equal(row.state,'replied');assert.equal(row.replyMessageId,reply.id);
 assert.equal(row.canRecover,false);assert.equal(row.workExecution,'not-attested');
 assert.doesNotMatch(JSON.stringify(row),/PRIVATE_ANSWER|SECRET_DIAGNOSTIC/);
 f.grant.share=false;assert.equal(f.read().total,0);
});

test('native queue progress is scoped to the input and distinct from a work result',()=>{
 const f=setup(), r={clientId:'id',nativeThreadId:'thread',deliveryMode:'queue',queuedSubmissionId:'private-input',nativeTurnId:'private-turn'};
 f.data.codexDiscussionNativeReceipts={id:r};
 for(const [status,expected] of [['queued','accepted'],['running','turn-running'],['completed','turn-complete'],['failed','turn-failed'],['input-withdrawn','withdrawn']]){
   r.status=status;const row=f.read().items[0];
   assert.equal(row.state,expected);assert.equal(row.workExecution,'not-attested');assert.equal(row.canRecover,false);
   assert.doesNotMatch(JSON.stringify(row),/private-input|private-turn/);
 }
 r.status='running';r.deliveryMode='steer';assert.equal(f.read().items[0].state,'accepted');
 r.deliveryMode='queue';delete r.nativeTurnId;assert.equal(f.read().items[0].state,'accepted');
 r.nativeTurnId='private-turn';r.nativeThreadId='other';assert.equal(f.read().items[0].state,'unknown');
});

test('channel and queue evidence win over stale preflight failures without exposing diagnostics',()=>{
 const f=setup(), channel={requestId:'id',sessionId:'session',nativeThreadId:'thread',discussionId:'room',messageId:'msg'};
 f.data.channelReceipts={id:channel};
 for(const [status,expected] of [['waiting-for-native-transport','waiting'],['dispatch-allocated','unknown'],['delivered-to-native-transport','accepted'],['native-participant-contributed','replied']]){
   channel.status=status;const row=f.read().items[0];
   assert.equal(row.state,expected);assert.equal(row.canRecover,false);
 }
 channel.requestId='other';assert.equal(f.read().items[0].state,'unknown');
});
