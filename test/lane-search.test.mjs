import test from 'node:test';
import assert from 'node:assert/strict';
import {laneView} from '../app/lane-status.mjs';
const now=Date.parse('2026-11-07T18:00:00Z');
function fixture(){
 const sources=Array.from({length:65},(_,n)=>({id:'codex@remote:'+String(n).padStart(3,'0'),nativeThreadId:String(n),title:n===64?'New sensor trust lane':'Prior lane '+n,provider:'codex',host:'remote',scopeId:'scope',account:'owner',cwd:'/work',sourceVersion:String(now/1000-(64-n)*100),status:'unknown'}));
 const grants=new Map();const b={receipts:{},view:()=>({items:[],coverage:{truncated:false}}),decisions:()=>({items:[],truncated:false}),artifacts:()=>({items:[],truncated:false}),engine:{catalog:sources,clock:()=>now,workspace:{index:{profile:{id:'scope',account:'owner'}},sessionAllowed:()=>true},permissions:s=>grants.get(s.id)??{enrolled:true,retrieve:true,share:true},nativeWakeReadiness:id=>({sourceId:id,status:'waiting-for-native-hook',transportConnected:false})}};
 return{b,sources,grants};
}
test('recent lanes appear before an internal-ID cutoff and all permitted rows are pageable',()=>{
 const f=fixture();f.grants.set(f.sources[63].id,{share:false});let page=laneView(f.b,{sessionId:'caller'},{limit:30});
 assert.equal(page.items[0].title,'New sensor trust lane');assert.equal(page.items[0].lastActivity.at,new Date(now).toISOString());assert.equal(page.items[0].wakeReadiness.status,'waiting-for-native-hook');
 const seen=[];while(true){seen.push(...page.items.map(x=>x.sessionId));if(!page.page.nextCursor)break;page=laneView(f.b,{sessionId:'caller'},{limit:30,cursor:page.page.nextCursor});}
 assert.equal(seen.length,64);assert.equal(new Set(seen).size,64);assert.ok(!seen.includes(f.sources[63].id));
});
test('lane search precedes paging and cursors cannot broaden filters or revive revoked sharing',()=>{
 const f=fixture();const query=laneView(f.b,{sessionId:'caller'},{query:'sensor trust',provider:'codex',host:'remote',limit:1});assert.equal(query.total,1);assert.equal(query.items[0].title,'New sensor trust lane');
 const first=laneView(f.b,{sessionId:'caller'},{limit:1});f.grants.set(f.sources[63].id,{share:false});const second=laneView(f.b,{sessionId:'caller'},{limit:1,cursor:first.page.nextCursor});assert.equal(second.items[0].sessionId,f.sources[62].id);
 assert.throws(()=>laneView(f.b,{sessionId:'caller'},{query:'another',cursor:first.page.nextCursor}),/cursor/);
 assert.throws(()=>laneView(f.b,{sessionId:'other'},{cursor:first.page.nextCursor}),/cursor/);
});

test('retained metadata cannot assert current native activity',()=>{
 const f=fixture();f.sources[64].metadataStale=true;f.sources[64].executionObservation={source:'native-thread-list',state:'active',observedAt:new Date(now).toISOString()};
 assert.equal(laneView(f.b,{sessionId:'caller'},{query:'sensor trust'}).items[0].status,'unknown');
});

test('an explicit Antigravity lane filter honors current sharing',()=>{
 const f=fixture();
 const participant=f.sources[0];participant.provider='antigravity';
 const query=()=>laneView(f.b,{sessionId:'caller'},{provider:'antigravity'});
 assert.deepEqual(query().items.map(s=>s.sessionId),[participant.id]);
 f.grants.set(participant.id,{share:false});assert.equal(query().total,0);
});
