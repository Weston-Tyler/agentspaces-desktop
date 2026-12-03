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
