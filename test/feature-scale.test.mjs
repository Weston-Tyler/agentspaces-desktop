import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {selectAgents, selectAgentsForOwner} from '../app/agent-selection.mjs';
import {admitPeerWake, changeDeliveryPolicy, deliveryPolicy} from '../app/delivery-policy.mjs';
import {Store} from '../app/store.mjs';

const minute = 60_000, day = 1440 * minute;
const epoch = Date.parse('2026-09-01T00:00:00Z');
const boundary = {scopeId:'offline', account:'fixture'};
const providers = ['codex', 'claude', 'grok', 'antigravity'];
function peer(i) {
  const provider = providers[i % 4], nativeThreadId = '00000000-0000-4000-8000-' + String(i).padStart(12,'0');
  return {...boundary, id:provider+'@local:'+nativeThreadId, provider, nativeThreadId, host:'local',
    title:'Review '+i, topics:['packaging'], updatedAt:epoch - (i % 60) * day};
}

test('a 10,000-chat catalog finds a peer on the last page and counts every excluded candidate', t => {
  // One metadata snapshot, changed live permissions and no conversation reader.
  const catalog = Array.from({length:10_000},(_,i)=>peer(i));
  const tail = catalog.slice(-4);
  for (const source of tail) source.topics.push('lid clearance');
  const live = new Map(catalog.map(s=>[s.id, structuredClone(s)]));
  const denied = new Set([tail[1].id]);
  live.get(tail[2].id).topics = [];
  live.get(tail[3].id).account = 'unrelated';
  const lookups = [];
  const engine = {
    catalog, clock:()=>epoch,
    discussions:{participant:()=>catalog[0]},
    workspace:{index:{profile:{active:true,id:boundary.scopeId,account:boundary.account}, stale:true}},
    session(id){ lookups.push(id); return live.get(id); },
    permissions(s){return {enrolled:true, retrieve:true, share:!denied.has(s.id)};}
  };
  const request = {query:'"LID CLEARANCE"',activeWithinDays:60};
  for (const select of [()=>selectAgents(engine, {},request),()=>selectAgentsForOwner(engine,request,boundary)]) {
    lookups.length=0;
    const result=select();
    assert.deepEqual(result.matches,[tail[0]]);
    assert.deepEqual(lookups,tail.map(s=>s.id));
    assert.equal(result.omitted.unavailable,2);
    assert.equal(result.coverage.snapshotStale,true);
    assert.equal(result.coverage.modelCalls,0);
    assert.equal(result.coverage.lookupTruncated,false);
  }
  const timings=[];
  for(let pass=0; pass<40; pass++) {
    lookups.length=0;
    const start=performance.now();
    const page=selectAgents(engine,{}, {activeWithinDays:60,limit:30});
    timings.push(performance.now()-start);
    assert.equal(page.coverage.catalogRows,10_000);
    assert.equal(page.coverage.candidateCount,9999);
    assert.equal(page.coverage.catalogCompleteness,'not-established');
    assert.equal(lookups.length,200);
    assert.equal(page.omitted.caller,1);
    assert.equal(page.omitted.lookupLimit,9799);
    assert.equal(page.omitted.resultLimit,170);
    assert.equal(page.coverage.lookupTruncated,true);
    assert.equal(page.coverage.resultTruncated,true);
    assert.deepEqual(page.matches,catalog.slice(1,31));
  }
  timings.sort((a,b)=>a-b);
  const median=(timings[19]+timings[20])/2;
  t.diagnostic('discovery-ms '+median.toFixed(2)+' '+timings[37].toFixed(2));
});

test('recency selection distinguishes invalid, future and unknown times from the exact UTC cutoff',()=>{
  const cutoff = epoch - 30 * day;
  const values=[cutoff-1,cutoff,String(cutoff/1000),new Date(cutoff).toISOString(),
    '2026-08-02T01:00:00+01:00',undefined, 'not-a-date',epoch+1,epoch,42];
  const catalog=values.map((updatedAt,i)=>({...peer(i),updatedAt}));
  const engine={catalog,clock:()=>epoch,session:id=>catalog.find(s=>s.id===id),
    permissions:()=>({enrolled:true,retrieve:true,share:true}),discussions:{participant:()=>peer(20)}};
  const result=selectAgents(engine,{}, {activeWithinDays:30});
  assert.deepEqual(result.matches,[1,2,3,4,8].map(i=>catalog[i]));
  assert.equal(result.omitted.unknownActivity,3);
  assert.equal(result.omitted.outsideActivityWindow,1);
  assert.equal(result.omitted.futureActivity,1);
});

test('a burst of 1200 peer notifications obeys a reference budget across UTC midnight and restarts',t=>{
  const root=mkdtempSync(join(tmpdir(),'as-budget-load-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  let time=epoch-18*minute;
  const engine={store:new Store(root),clock:()=>time};
  const policy={enabled:true, dailyLimit:24, perThreadLimit:4, cooldownMinutes:10, digestBroadcasts:true};
  changeDeliveryPolicy(engine,policy);
  // Independent plaintext reference ledger. Production persists fingerprints only.
  const accepted=[];
  const held=new Set();
  let seed=1701;
  const random=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
  for(let i=0;i<1200;i++){
    time+=random(6)*minute;
    if(i%97===0)engine.store=new Store(root);
    const sessionId='private-recipient-'+random(7);
    const sender='private-sender-'+random(2);
    const text='private-question-'+random(6);
    const requestId='fixture-attempt-'+i;
    const broadcast=i%9===0;
    const target={requestId,sessionId,destination:'main'};
    const today=accepted.filter(x=>Math.floor(x.time/day)===Math.floor(time/day));
    const recent=accepted.filter(x=>x.sessionId===sessionId && time-x.time<10*minute);
    const expected=broadcast?'quiet_broadcast'
      :recent.some(x=>x.sender===sender && x.text===text)?'quiet_duplicate'
      :today.length>=24?'quiet_daily_limit'
      :today.filter(x=>x.sessionId===sessionId).length>=4?'quiet_thread_limit'
      :recent.length?'quiet_cooldown':undefined;
    const result=admitPeerWake(engine,{text,source:{sessionId:sender},targets:[target],audienceBroadcast:broadcast},target);
    assert.equal(target.reasonCode,expected,'attempt '+i);
    assert.equal(result,!expected);
    if(result) {
      accepted.push({time,sender,sessionId,text});
      assert.equal(target.quietQueueOnly,true);
    } else {
      assert.equal(target.undispatched,true);
      assert.equal(target.status,'held-for-digest');
      held.add(expected);
    }
    assert.equal(deliveryPolicy(engine).reserved,today.length+Number(result));
  }
  assert.deepEqual([...held].sort(),['quiet_broadcast','quiet_cooldown','quiet_daily_limit','quiet_duplicate','quiet_thread_limit']);
  assert.doesNotMatch(JSON.stringify(new Store(root).data.deliveryPolicy),/private-(?:recipient|question|sender)-/);
});
