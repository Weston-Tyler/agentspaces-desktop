import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Engine } from '../app/engine.mjs';
import { Store } from '../app/store.mjs';
import { startServer } from '../app/server.mjs';
import { createAntigravityQueue } from '../app/antigravity-queue.mjs';
import { reviewDeliveries } from '../app/delivery-review.mjs';
import { manageMessageDelivery } from '../app/sender-delivery.mjs';
import { changeDeliveryPolicy, deliveryPolicy } from '../app/delivery-policy.mjs';
import { routeConversation } from '../app/conversation-routing.mjs';
import { newReplyReferences } from '../app/grok-inbox-monitor.mjs';

const providers = ['codex', 'claude', 'grok', 'antigravity'];
const hash = text => createHash('sha256').update(text).digest('hex');
const now = Date.parse('2026-01-08T12:00:00Z');
const opening = '/api/agent/message';
const contribute = '/api/discussions/contribute';
const inbox = '/api/native/grok/inbox';
const read = '/api/discussions/context';

// Use the real HTTP participant API, permission checks, room journal, inbox,
// channel, Codex hub and Antigravity queue. Only provider boundaries are simulated.
async function fixture(t, clock=()=>now) {
  const root = mkdtempSync(join(tmpdir(), 'as-provider-matrix-'));
  const queued = [], notified = [], forbidden = [];
  const tokens = new Map();
  // Different products can give a chat the same native ID.
  const sharedId = randomUUID();
  const sessions = providers.flatMap(provider => [randomUUID(), sharedId].map(nativeThreadId => ({
    provider, nativeThreadId, host:'local', id:provider + '@local:' + nativeThreadId,
    title:'Fixture ' + provider, cwd:join(root, 'project'), fixture:false, account:'sample',
    scopeId:'provider-test', sourceVersion:'sample-1', status:'unknown', topics:[],
  })));
  const sender = name => sessions.find(s => s.provider === name && s.nativeThreadId !== sharedId);
  const target = name => sessions.find(s => s.provider === name && s.nativeThreadId === sharedId);
  let app;
  function reject(operation) {
    forbidden.push(operation);
    throw Error('Offline suite forbids ' + operation);
  }
  const open = async () => {
    const engine = new Engine(new Store(root), { close() {}, diagnostics:() => ({status:'fixture'}) }, {
      clock, nativeFactory:() => reject('native factory'), answerFactory:() => reject('model'),
    });
    if (tokens.size === 0) {
      engine.workspace.index = {schema:1,fixture:false,
        profile:{id:'provider-test',account:'sample',active:true,policy:'local-retrieval',
          hosts:['local'],providers,roots:{},exclusions:{},indexFiles:false},
        nodes:[],edges:[],sessions:[],coverage:[],errors:[]};
      engine.workspace.restore(sessions);
      engine.workspace.index.sessions = sessions;
      engine.workspace.save();
      engine.store.data.desktopPreferences = {allowNativeFullAccess:true};
      for (const s of sessions) tokens.set(s.id, engine.issueConnector(s.id).token);
      // This is a synthetic connector issued by this fixture, never a device file.
      const ag = target('antigravity'), token = tokens.get(ag.id);
      const key = hash(JSON.stringify([ag.host, ag.provider, ag.nativeThreadId]));
      engine.store.data.nativeSourceBindings = {[key]:{connectorKey:hash(token),
        identity:{...engine.connector(token),host:ag.host,nativeThreadId:ag.nativeThreadId,provider:ag.provider,cwd:ag.cwd}}};
      changeDeliveryPolicy(engine, {enabled:true,cooldownMinutes:0,dailyLimit:100,perThreadLimit:100});
      engine.store.save();
    }
    engine.antigravityQueue = createAntigravityQueue(engine, {host:'local',threads:[sharedId],enabledAt:now-100});
    engine.antigravityQueue.close = () => {}; // No native listener is started in the fixture.
    app = await startServer({root, engine, port:0, desktopDiscovery:false,
      codexAdapterFactory:callbacks => ({
        open:async()=>{}, close(){}, bindLoadedThread:async()=>{},
        bindExistingThread:()=>reject('cold resume'), answer:()=>reject('native answer'),
        steer:()=>reject('active steer'), interrupt:()=>reject('interrupt'),
        async queueMessage(input) {
          input.dispatchFence();
          queued.push({threadId:input.threadId,requestId:input.clientId,body:input.question});
          await callbacks.persistReceipt({clientId:input.clientId,nativeThreadId:input.threadId,
            deliveryMode:'queue',status:'queued',expectExplicitReply:true});
          return {supported:true};
        },
      }),
    });
    for (const who of [sender('claude'),target('claude')]) {
      if(!engine.permissions(who).share) {
        assert.throws(()=>app.channels.connect(engine.connector(tokens.get(who.id)),()=>reject('revoked channel')),/channel_participation_grant_denied/);
        continue;
      }
      app.channels.connect(engine.connector(tokens.get(who.id)), async event => {
        notified.push({sessionId:who.id,...event});
      });
    }
  };
  t.after(async () => {
    try { await app?.close(); } finally { rmSync(root,{recursive:true,force:true}); }
    assert.deepEqual(forbidden,[]);
    assert.equal(app.engine.modelCalls,0);
  });
  await open();
  async function post(who,path,body,ok=true,extra={}) {
    const response = await fetch(app.address+path,{method:'POST',headers:{
      Authorization:'Bearer '+tokens.get(who.id),'Content-Type':'application/json',...extra,
    },body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
    const result = await response.json();
    if(ok) assert.equal(response.status,200,JSON.stringify(result).slice(0,220));
    else assert.ok([400,401,403].includes(response.status),'Expected participant refusal, got '+response.status);
    return result;
  }
  return {sender,target,post,queued,notified,sharedId,
    get app(){return app;},get engine(){return app.engine;},
    binding:who=>app.engine.connector(tokens.get(who.id)),
    async restart(){await app.close(); await open();},
  };
}

const request = (to,text) => ({sessionId:to.id,text,destination:'main',nativeTurnId:'unreported',deliveryId:randomUUID()});

test('all 16 provider pairs exchange a source-bound direct question and an exact answer once',async t=>{
  const f = await fixture(t);
  for(const a of providers) for (const b of providers) {
    const from=f.sender(a), to=f.target(b), label=a+' to '+b;
    const ask=request(to,'Check the retry policy for '+label);
    const sent=await f.post(from,opening,ask);
    const room=f.engine.discussions.group(sent.discussionId);
    assert.deepEqual(room.members.map(m=>m.sessionId),[from.id,to.id],label);
    assert.equal(room.messages.length,1);
    const question=room.messages[0];
    assert.equal(question.source.sessionId,from.id);
    assert.deepEqual(question.targets.map(row=>row.sessionId),[to.id]);
    assert.equal(sent.posting.nativeAnswerConfirmed,false);
    assert.equal(sent.posting.workExecution,'not-attested');
    await verifyRecipient(f,room,question,to);
    const duplicate=await f.post(from,opening,ask);
    assert.equal(duplicate.messageId,sent.messageId);
    assert.equal(duplicate.duplicate,true);
    const reply={id:room.id,text:'I checked '+label,nativeTurnId:'unreported',deliveryId:randomUUID(),replyTo:question.id,destination:'main'};
    const saved=await f.post(to,contribute,reply);
    assert.equal(saved.receiptOnly,true);
    assert.equal(saved.messages.length,1);
    assert.equal(saved.messages[0].source.sessionId,to.id);
    assert.equal(saved.messages[0].replyTo,sent.messageId);
    assert.equal((await f.post(to,contribute,reply)).messageId,saved.messageId);
    assert.equal(room.messages.length,2);
    assert.deepEqual(room.messages[1].targets.map(row=>row.sessionId),[from.id],label);
    await verifyRecipient(f,room,room.messages[1],from);
    const {items}=reviewDeliveries(f.engine,f.app.codexAgents,{requestId:question.targets[0].requestId});
    assert.equal(items.length,1,label);
    assert.equal(items[0].state,'replied',label);
    assert.equal(items[0].replyMessageId,saved.messageId);
    assert.equal(items[0].workExecution,'not-attested');
    assert.equal(items[0].canRecover,false);
    const exact=await f.post(from,read,saved.reference);
    assert.equal(exact.messages.length,1);
    assert.equal(exact.messages[0].text,reply.text);
    assert.equal(exact.evidenceBoundary.authority,'none');
  }
  assert.equal(f.engine.store.data.discussions.length,16);
  assert.equal(f.queued.length,8);
  assert.equal(f.notified.length,8);
  // Four explicitly enrolled Antigravity recipients, eight Codex and eight Claude.
  assert.equal(deliveryPolicy(f.engine).reserved,20);
  assert.equal(f.engine.antigravityQueue.claim(),null);
});
async function verifyRecipient(f,room,message,recipient) {
  const target=message.targets[0];
  const requestId=hash(room.id+message.id+recipient.id);
  assert.equal(target.requestId,requestId);
  switch(recipient.provider) {
    case 'codex': {
      const effect=await f.app.codexAgents.wait(requestId);
      assert.equal(effect.status,'queued-awaiting-reply');
      assert.equal(effect.deliveryIntent,'queue');
      const calls=f.queued.filter(c=>c.requestId===requestId);
      assert.equal(calls.length,1);
      assert.equal(calls[0].threadId,recipient.nativeThreadId);
      assert.ok(calls[0].body.includes(message.id));
      return;
    }
    case 'claude': {
      const calls=f.notified.filter(c=>c.meta.request_id===requestId);
      assert.equal(calls.length,1);
      assert.equal(calls[0].sessionId,recipient.id);
      assert.equal(calls[0].meta.message_id,message.id);
      assert.equal(calls[0].meta.discussion_id,room.id);
      return;
    }
  }
  const result=await f.post(recipient,inbox,{discussionId:room.id});
  assert.equal(result.items.length,1);
  const {id,messageId,sha256}=result.items[0];
  assert.equal(messageId,message.id);
  assert.equal(id,room.id);
  if (recipient.provider==='grok') {
    const seen=new Set();
    assert.deepEqual(newReplyReferences(result.items,now,seen),[{id,messageId,sha256}]);
    assert.deepEqual(newReplyReferences(result.items,now,seen),[]);
    assert.equal(result.nativeWake,false);
  } else if (recipient.nativeThreadId===f.sharedId) {
    const queue=f.engine.antigravityQueue;
    assert.deepEqual(queue.claim(),{requestId,discussionId:id,messageId,sha256,nativeThreadId:recipient.nativeThreadId});
    assert.equal(queue.ack(requestId,'accepted'),true);
    assert.equal(queue.claim(),null);
  } else {
    assert.equal(result.nativeWake,false);
    assert.equal(f.engine.antigravityQueue.claim(),null);
  }
}

test('shared native UUIDs never cross providers or leak a private direct conversation',async t=>{
  const f=await fixture(t);
  const author=f.sender('claude'), recipient=f.target('grok'), other=f.target('antigravity');
  const prompt='Review only this question. '+'x'.repeat(500)+' End of private evidence.';
  const input={...request(recipient,prompt),sessionId:undefined,nativeThreadId:f.sharedId};
  await f.post(author,opening,input,false);
  assert.equal(f.engine.store.data.discussions.length,0);
  const sent=await f.post(author,opening,{...input,provider:'grok'});
  const box=await f.post(recipient,inbox,{});
  assert.equal(box.items.length,1);
  const {id,messageId,sha256,contentOmitted}=box.items[0];
  assert.equal(messageId,sent.messageId);
  assert.equal(contentOmitted,true);
  assert.doesNotMatch(JSON.stringify(box),/End of private evidence/);
  const exact={id,messageId,sha256};
  const allowed=await f.post(recipient,read,exact);
  assert.equal(allowed.messages[0].text,prompt);
  await f.post(recipient,read,{...exact,sha256:'0'.repeat(64)},false);
  assert.deepEqual((await f.post(other,inbox,{discussionId:id})).items,[]);
  await f.post(other,inbox,{sessionId:recipient.id},false);
  // A self-joinable group supports explicit admission, so close it before the read.
  f.engine.discussions.setPolicy({id,selfRegistration:false});
  const denied=await f.post(other,read,exact,false);
  assert.doesNotMatch(JSON.stringify(denied),/End of private evidence/);
  f.engine.grant(author.id,{share:false});
  assert.deepEqual((await f.post(recipient,inbox,{})).items,[]);
  await f.post(recipient,read,exact,false);
  await f.restart();
  assert.deepEqual((await f.post(recipient,inbox,{})).items,[]);
  await f.post(recipient,read,exact,false);
  assert.equal(f.engine.antigravityQueue.claim(),null);
  assert.equal(f.queued.length+f.notified.length,0);
});
test('restart midway through mixed delivery preserves a queued input and never retries an uncertain channel',async t=>{
  const f=await fixture(t);
  changeDeliveryPolicy(f.engine,{digestBroadcasts:false});
  const author=f.sender('grok'), recipients=providers.map(f.target);
  const id=f.engine.discussions.create({title:'Shared retry review',agentInitiation:true,
    sessionIds:[author.id,...recipients.map(s=>s.id)]}).id;
  const data={id,text:'@codex1 @claude1 @grok2 @antigravity1 Review the failed retry.',
    nativeTurnId:'unreported',destination:'main',deliveryId:randomUUID()};
  let claudeAttempts=0;
  f.app.channels.connect(f.binding(f.target('claude')),async ()=>{
    claudeAttempts++;
    throw Error('Transport failed after the write');
  });
  f.engine.discussions.contribute(data,f.binding(author));
  const room=f.engine.discussions.group(id),message=room.messages[0];
  await routeConversation(f.engine,f.app,room,message,{maxTargets:2});
  assert.deepEqual(message.targets.map(r=>r.sessionId),recipients.map(s=>s.id));
  const [codex,claude,grok,antigravity]=message.targets;
  await f.app.codexAgents.wait(codex.requestId);
  assert.equal(codex.status,'queued-awaiting-reply');
  assert.equal(claudeAttempts,1);
  assert.equal(f.engine.store.data.channelReceipts[claude.requestId].status,'uncertain-native-transport');
  assert.ok(!grok.routingAttempted && !antigravity.routingAttempted);
  assert.equal(deliveryPolicy(f.engine).reserved,2);
  await f.restart();
  const copies=await Promise.all([f.post(author,contribute,data),f.post(author,contribute,data)]);
  const after=f.engine.discussions.group(id);
  assert.equal(after.messages.length,1);
  for(const receipt of copies) {
    assert.equal(receipt.messageId,message.id);
    assert.equal(receipt.posting.nativeAnswerConfirmed,false);
    assert.equal(receipt.posting.notificationStatus,'delivery-uncertain');
    assert.deepEqual(receipt.messages[0].targets.map(target=>target.status),
      ['queued-awaiting-reply','uncertain-native-transport','available-in-native-inbox','available-in-native-inbox']);
  }
  const [queued,unknown]=after.messages[0].targets;
  assert.equal(queued.requestId,codex.requestId);
  assert.equal(unknown.requestId,claude.requestId);
  assert.equal(deliveryPolicy(f.engine).reserved,2);
  assert.equal(f.engine.antigravityQueue.claim(),null,'a multi-recipient notice must not wake the App');
  for(const who of [f.target('grok'),f.target('antigravity')]) {
    const current=await f.post(who,inbox,{discussionId:id});
    assert.deepEqual(current.items.map(row=>row.messageId),[message.id]);
  }
  assert.equal(f.queued.length,1);
  assert.equal(f.notified.length,0);
  assert.equal(claudeAttempts,1);
  const review=()=>reviewDeliveries(f.engine,f.app.codexAgents,{requestId:unknown.requestId}).items[0];
  assert.equal(review().state,'unknown');
  assert.equal(review().canRecover,false);
  const reply=await f.post(f.target('claude'),contribute,{id,replyTo:message.id,text:'Receipt recovered.',
    nativeTurnId:'unreported',deliveryId:randomUUID(),destination:'main'});
  assert.equal(review().state,'replied');
  assert.equal(review().replyMessageId,reply.messageId);
  assert.equal(review().workExecution,'not-attested');
  assert.equal(deliveryPolicy(f.engine).reserved,2);
  assert.equal(f.notified.length,0);
});

test('uncertain Antigravity delivery stays readable, duplicate sends are inert and the wake allowance survives restart',async t=>{
  const f=await fixture(t);
  const from=f.sender('codex'), to=f.target('antigravity');
  changeDeliveryPolicy(f.engine,{dailyLimit:1});
  const ask=request(to,'Verify the latest release candidate.');
  const [first,second]=await Promise.all([f.post(from,opening,ask),f.post(from,opening,ask)]);
  assert.equal(first.messageId,second.messageId);
  assert.equal(first.discussionId,second.discussionId);
  assert.notEqual(first.duplicate,second.duplicate);
  assert.equal(first.posting.notificationStatus,'notification-pending');
  const claimed=f.engine.antigravityQueue.claim();
  assert.equal(claimed.messageId,first.messageId);
  assert.equal(f.engine.antigravityQueue.ack(claimed.requestId,'uncertain'),true);
  await f.restart();
  const replay=await f.post(from,opening,ask);
  assert.equal(replay.duplicate,true);
  assert.equal(replay.posting.notificationStatus,'delivery-uncertain');
  assert.equal(replay.posting.nativeAnswerConfirmed,false);
  assert.equal(f.engine.antigravityQueue.claim(),null);
  const next=await f.post(from,opening,request(to,'Check a different finding.'));
  assert.equal(f.engine.antigravityQueue.claim(),null);
  const previous=f.engine.discussions.group(next.discussionId).messages;
  assert.equal(previous.length,2);
  assert.equal(previous[1].targets[0].nativeQueue.state,'held');
  assert.equal(previous[1].targets[0].nativeQueue.reason,'quiet_daily_limit');
  const stats=deliveryPolicy(f.engine);
  assert.equal(stats.reserved,1);
  assert.equal(stats.suppressed,1);
  assert.deepEqual(new Set((await f.post(to,inbox,{})).items.map(i=>i.messageId)),new Set([first.messageId,next.messageId]));
  assert.equal(f.notified.length+f.queued.length,0);
});

test('an update waits for native submission, drains safely and never replays a lost acknowledgement',async t=>{
  const f=await fixture(t);
  const author=f.sender('grok'), recipient=f.target('antigravity');
  const first=request(recipient,'Review the first batch.');
  const next=request(recipient,'Review the second batch.');
  const a=await f.post(author,opening,first);
  const b=await f.post(author,opening,next);
  const queue=f.engine.antigravityQueue, gate=f.app.updateGate;
  const active=queue.claim();
  assert.equal(active.messageId,a.messageId);
  const lease=gate.prepare({candidate:hash('candidate')});
  assert.ok(lease.blockers.includes('native-submission-unacknowledged'));
  assert.equal(lease.nativeCancellationRequested,false);
  assert.throws(()=>gate.commit(lease.token),/update_busy/);
  assert.equal(queue.claim(),null);
  assert.equal(queue.ack(active.requestId,'accepted'),true);
  assert.equal(gate.commit(lease.token).ready,true);
  assert.equal(queue.claim(),null);
  await f.restart();
  const second=f.engine.antigravityQueue.claim();
  assert.equal(second.messageId,b.messageId);
  assert.notEqual(second.requestId,active.requestId);
  assert.equal(deliveryPolicy(f.engine).reserved,2);
  // Simulate losing the second submission acknowledgement across a crash.
  await f.restart();
  assert.equal(f.engine.antigravityQueue.claim(),null);
  const replay=await f.post(author,opening,next);
  assert.equal(replay.messageId,b.messageId);
  assert.equal(replay.posting.notificationStatus,'submission-unconfirmed');
  assert.equal(f.engine.antigravityQueue.claim(),null);
  assert.equal(deliveryPolicy(f.engine).reserved,2);
  const record=reviewDeliveries(f.engine,f.app.codexAgents,{requestId:second.requestId}).items[0];
  assert.equal(record.state,'unknown');
  assert.equal(record.canRecover,false);
  assert.equal(f.engine.discussions.group(b.discussionId).messages.length,2);
});

const heldPath='/api/ecosystem/held-wakes',allowPath='/api/ecosystem/allow-wake';
async function owner(f,path,body={},ok=true,headers={Authorization:'Bearer '+f.app.admin}){
  const response=await fetch(f.app.address+path,{method:'POST',headers:{
    ...headers,'Content-Type':'application/json',
  },body:JSON.stringify(body)});
  const result=await response.json();
  if(ok)assert.equal(response.status,200,JSON.stringify(result).slice(0,160));
  else assert.ok([400,403].includes(response.status),'Expected approval refusal, got '+response.status);
  return result;
}

test('only the owner can release one held peer wake across an app restart, once, without changing grants or limits',async t=>{
  const f=await fixture(t);
  const from=f.sender('claude'),to=f.target('codex'),ask=request(to,'Check the serial number.');
  changeDeliveryPolicy(f.engine,{perThreadLimit:0});
  const sent=await f.post(from,opening,ask);
  assert.equal(sent.posting.notificationStatus,'held-for-digest');
  assert.equal(deliveryPolicy(f.engine).reserved,0);
  const grants=structuredClone(f.engine.store.data.grants);
  await f.restart();
  const page=await fetch(f.app.address);
  const browser={Cookie:page.headers.get('set-cookie').split(';')[0],'X-AgentSpaces':'local-companion'};
  const {items:[item],total}=await owner(f,heldPath,{},true,browser);
  assert.equal(total,1);
  assert.equal(item.reasonCode,'quiet_thread_limit');
  assert.ok(item.text.includes(ask.text));
  for(const path of [heldPath,allowPath]){
    await f.post(from,path,item.approval,false);
    await f.post(to,path,item.approval,false);
    await f.post(from,path,item.approval,false,browser);
    await owner(f,path,item.approval,false,{Cookie:browser.Cookie});
    await owner(f,path,item.approval,false,{...browser,'X-AgentSpaces-Link':'fixture'});
  }
  await owner(f,allowPath,{...item.approval,sessionId:from.id},false);
  await owner(f,allowPath,{...item.approval,key:'a'.repeat(64)},false);
  assert.equal(f.queued.length,0);
  const [first,duplicate]=await Promise.allSettled([owner(f,allowPath,item.approval,true,browser),owner(f,allowPath,item.approval,true,browser)]);
  assert.equal([first,duplicate].filter(r=>r.status==='fulfilled').length,1);
  const group=f.engine.discussions.group(sent.discussionId),m=group.messages[0],target=m.targets[0];
  await f.app.codexAgents.wait(target.requestId);
  assert.equal(f.queued.length,1);
  assert.equal(f.queued[0].requestId,target.requestId);
  assert.equal(target.status,'queued-awaiting-reply');
  assert.ok(target.quietQueueOnly);
  assert.equal(target.undispatched,undefined);
  assert.equal(target.reasonCode,undefined);
  assert.equal(target.wakeException.reasonCode,'quiet_thread_limit');
  assert.equal(m.source.sessionId,from.id);
  assert.equal(group.messages.length,1);
  assert.deepEqual(f.engine.store.data.grants,grants);
  assert.equal(deliveryPolicy(f.engine).reserved,1);
  assert.equal(deliveryPolicy(f.engine).perThreadLimit,0);
  await f.restart();
  assert.equal((await owner(f,heldPath)).total,0);
  await owner(f,allowPath,item.approval,false);
  assert.equal((await f.post(from,opening,ask)).duplicate,true);
  assert.equal((await f.post(from,opening,request(to,'Another request'))).posting.notificationStatus,'held-for-digest');
  assert.equal(f.queued.length,1);
});

test('one-time wake honors scope changes, answered requests, native uncertainty and stale evidence',async t=>{
  const f=await fixture(t),from=f.sender('codex'),to=f.target('claude');
  changeDeliveryPolicy(f.engine,{dailyLimit:0});
  const sent=await f.post(from,opening,request(to,'Show the evidence.'));
  const group=f.engine.discussions.group(sent.discussionId),m=group.messages[0],target=m.targets[0];
  const {items:[{approval}]}=await owner(f,heldPath);
  const check=async()=>{await owner(f,allowPath,approval,false);assert.equal(f.notified.length,0);assert.equal(deliveryPolicy(f.engine).reserved,0);};
  const saved=m.text;
  m.text+=' now';
  await check();
  m.text=saved;
  target.uncertainOutcome=true;
  await check();
  delete target.uncertainOutcome;
  f.engine.store.data.channelReceipts[target.requestId]={status:'uncertain-native-transport'};
  await check();
  delete f.engine.store.data.channelReceipts[target.requestId];
  const clock=f.engine.clock;
  f.engine.clock=()=>now+86400000;
  await check();
  f.engine.clock=clock;
  group.messages.push({replyTo:m.id,source:group.members[1]});
  await check();group.messages.pop();
  f.engine.grant(to.id,{share:false});
  await check();
  assert.equal((await owner(f,heldPath)).total,0);
});

test('a held Claude or Antigravity question can use the same native route just once',async t=>{
  const f=await fixture(t);
  changeDeliveryPolicy(f.engine,{dailyLimit:0});
  for(const provider of ['claude','antigravity']){
    const sent=await f.post(f.sender('codex'),opening,request(f.target(provider),'Check release '+provider));
    const group=f.engine.discussions.group(sent.discussionId),m=group.messages[0],target=m.targets[0];
    assert.equal(f.engine.antigravityQueue.claim(),null);
    const {items:[{approval}]}=await owner(f,heldPath);
    await owner(f,allowPath,approval);
    await owner(f,allowPath,approval,false);
    if(provider==='antigravity'){
      assert.equal(f.engine.antigravityQueue.claim().requestId,target.requestId);
      assert.equal(f.engine.antigravityQueue.claim(),null);
      assert.ok(f.engine.antigravityQueue.ack(target.requestId,'uncertain'));
    } else assert.equal(f.notified.length,1);
    assert.equal(target.wakeException.reasonCode,'quiet_daily_limit');
    assert.equal(group.messages.length,1);
  }
  assert.equal(deliveryPolicy(f.engine).reserved,2);
  assert.equal((await owner(f,heldPath)).total,0);
});

test('a cooldown exception preserves duplicate checks and rejects digest-only audiences',async t=>{
  const f=await fixture(t),sender=f.sender('codex'),to=f.target('claude');
  changeDeliveryPolicy(f.engine,{cooldownMinutes:10,dailyLimit:100,perThreadLimit:10});
  const send=text=>f.post(sender,opening,request(to,text));
  await send('First');
  const second=await send('Check the build');
  assert.equal(second.posting.targets[0].reasonCode,'quiet_cooldown');
  const duplicate=await send('Check the build');
  const {items}=await owner(f,heldPath);
  const row=id=>items.find(i=>i.approval.messageId===id).approval;
  const approve=row(second.messageId);
  const m=f.engine.discussions.group(second.discussionId).messages.find(m=>m.id===second.messageId);
  for (const key of ['audienceBroadcast','synthetic','nativeSideReply','businessNotice']) {
    m[key]=true;await owner(f,allowPath,approve,false);delete m[key];
  }
  const target=m.targets[0];
  target.implicitSubscription=true;
  await owner(f,allowPath,approve,false);
  delete target.implicitSubscription;
  const save=f.engine.store.save.bind(f.engine.store);
  f.engine.store.save=()=>{throw Error('No durable receipt')};
  try{await owner(f,allowPath,approve,false);}finally{f.engine.store.save=save;}
  assert.equal(target.status,'waiting-for-quiet-interval');
  assert.equal(target.wakeException,undefined);
  assert.equal(deliveryPolicy(f.engine).reserved,1);
  await owner(f,allowPath,approve);
  assert.equal(target.wakeException.reasonCode,'quiet_cooldown');
  await owner(f,allowPath,row(duplicate.messageId),false);
  assert.equal((await owner(f,heldPath)).total,0,'do not offer a duplicate notification');
  assert.equal(f.notified.length,2);
  assert.equal((await send('Check the build')).posting.targets[0].reasonCode,'quiet_duplicate');
  assert.equal((await send('A new question')).posting.targets[0].reasonCode,'quiet_cooldown');
});

test('an Antigravity one-time wake expires if its sidecar fails to collect and is never reissued',async t=>{
  const f=await fixture(t);
  changeDeliveryPolicy(f.engine,{dailyLimit:0});
  const sent=await f.post(f.sender('codex'),opening,request(f.target('antigravity'),'Check the hot path.'));
  const queue=f.engine.antigravityQueue;
  assert.equal(queue.claim(),null);
  const {items:[{approval}]}=await owner(f,heldPath);
  await owner(f,allowPath,approval);
  f.engine.clock=()=>now+60000;
  assert.equal(queue.claim(),null);
  const target=f.engine.discussions.group(sent.discussionId).messages[0].targets[0];
  assert.equal(target.nativeQueue.reason,'one-time-wake-expired');
  await owner(f,allowPath,approval,false);
  assert.equal(deliveryPolicy(f.engine).reserved,1);
});

test('a recipient can fetch a held Antigravity request before approval, without a redundant wake',async t=>{
  const f=await fixture(t);
  const from=f.sender('claude'), to=f.target('antigravity');
  changeDeliveryPolicy(f.engine,{perThreadLimit:0});
  const ask=request(to,'Review the first case when ready.');
  const sent=await f.post(from,opening,ask);
  assert.equal(f.engine.antigravityQueue.claim(),null);
  const {items:[{approval}]}=await owner(f,heldPath);
  const {items:[{id,messageId,sha256}]}=await f.post(to,inbox,{});
  const ref={id,messageId,sha256};
  const review=()=>reviewDeliveries(f.engine,f.app.codexAgents,{requestId:approval.requestId}).items[0];
  await f.post(from,read,ref);
  await f.post(to,read,{id,limit:1});
  await f.post(to,read,{...ref,sha256:'0'.repeat(64)},false);
  assert.equal((await owner(f,heldPath)).total,1,'sender reads, inbox previews, room pages and bad hashes are not recipient fetches');
  assert.equal((await f.post(to,read,ref)).messages[0].text,ask.text);
  assert.equal((await owner(f,heldPath)).total,0);
  await owner(f,allowPath,approval,false);
  await f.restart();
  assert.equal((await owner(f,heldPath)).total,0);
  await owner(f,allowPath,approval,false);
  assert.equal(f.engine.antigravityQueue.claim(),null);
  assert.equal(deliveryPolicy(f.engine).reserved,0);
  assert.equal((await f.post(to,inbox,{})).items[0].exactFetch,true);
  const replay=await f.post(from,opening,ask);
  assert.equal(replay.messageId,sent.messageId);
  assert.equal(replay.posting.nativeAnswerConfirmed,false);
  assert.equal(replay.posting.notificationStatus,'native-message-fetched');
  assert.equal(review().state,'fetched');
  assert.equal(review().workExecution,'not-attested');
  const other=await f.post(from,opening,request(to,'Separate follow-up.'));
  const reply=async replyTo=>f.post(to,contribute,{id,replyTo,text:'Result available.',
    nativeTurnId:'unreported',deliveryId:randomUUID(),destination:'main'});
  await reply(other.messageId);
  assert.equal(review().state,'fetched','a reply to another question is not a confirmed answer');
  const actual=await reply(messageId);
  assert.equal(review().state,'replied');
  assert.equal(review().replyMessageId,actual.messageId);
});

test('an exact fetch races safely with Antigravity polling and one-time approval',async t=>{
  const f=await fixture(t);
  const from=f.sender('codex'), to=f.target('antigravity');
  const queue=f.engine.antigravityQueue;
  for(const phase of ['pending','approved','submitting']){
    changeDeliveryPolicy(f.engine,{perThreadLimit:phase==='approved'?0:10});
    const sent=await f.post(from,opening,request(to,'Review '+phase));
    const {items}=await f.post(to,inbox,{});
    const {id,messageId,sha256}=items.find(v=>v.messageId===sent.messageId);
    if(phase==='approved'){
      assert.equal(queue.claim(),null);
      const {items:[{approval}]}=await owner(f,heldPath);
      await owner(f,allowPath,approval);
    }
    const job=phase==='submitting'?queue.claim():null;
    const before=deliveryPolicy(f.engine).reserved;
    await f.post(to,read,{id,messageId,sha256});
    assert.equal(queue.claim(),null);
    if(phase==='submitting'){
      const review=()=>reviewDeliveries(f.engine,f.app.codexAgents,{requestId:job.requestId}).items[0];
      assert.equal(review().state,'unknown','the submission is still in flight');
      assert.equal(queue.ack(job.requestId,'accepted'),true);
      assert.equal(review().state,'fetched');
      const receipt=f.engine.discussions.group(id).messages.find(v=>v.id===messageId).targets[0];
      assert.equal(receipt.nativeQueue.state,'accepted');
      assert.equal(receipt.nativeQueue.exactFetch,true);
    }
    assert.equal(deliveryPolicy(f.engine).reserved,before);
  }
  await f.restart();
  assert.equal(f.engine.antigravityQueue.claim(),null);
  assert.equal(deliveryPolicy(f.engine).reserved,2);
});

test('a side assignment makes no wake unmistakable and shows the aliases in this room',async t=>{
  const f=await fixture(t);
  const from=f.sender('claude'), to=f.target('antigravity');
  const sent=await f.post(from,opening,{...request(to,'Please run the checks now.'),destination:'side'});
  assert.equal(sent.willStartTurn,false);
  assert.equal(sent.posting.willStartTurn,false);
  assert.equal(sent.posting.senderAlias,'@claude1');
  assert.equal(sent.posting.targets[0].alias,'@antigravity1');
  assert.equal(sent.posting.targets[0].destination,'side');
  assert.equal(sent.posting.targets[0].wakeRequested,false);
  assert.match(sent.attention,/NO WAKE.*main/i);
  assert.equal(f.engine.antigravityQueue.claim(),null);
  const before=await f.post(from,'/api/agent/wake-budget',{sessionId:to.id});
  const main=await f.post(from,opening,request(to,'Check a separate issue.'));
  assert.equal(main.willStartTurn,null);
  assert.equal(main.posting.targets[0].wakeRequested,true);
  assert.equal(main.posting.wakeBudget.perThreadRemaining,before.perThreadRemaining);
  const job=f.engine.antigravityQueue.claim();
  assert.equal(f.engine.antigravityQueue.ack(job.requestId,'accepted'),true);
  const budget=await f.post(from,'/api/agent/wake-budget',{sessionId:to.id});
  assert.equal(budget.perThreadRemaining,before.perThreadRemaining-1);
  const response=await f.post(to,contribute,{id:sent.discussionId,replyTo:main.messageId,
    text:'Checked.',nativeTurnId:'unreported',deliveryId:randomUUID(),destination:'main'});
  assert.equal(response.posting.senderAlias,'@antigravity1');
  assert.equal(response.posting.targets[0].alias,'@claude1');
  assert.equal(response.posting.wakeBudget.dailyRemaining,budget.dailyRemaining-1);
});

test('one linked answer returns to the requesting Antigravity main chat without creating an acknowledgement loop',async t=>{
  const f=await fixture(t);
  const from=f.target('antigravity'), reviewer=f.sender('claude');
  const question=await f.post(from,opening,request(reviewer,'Which case failed?'));
  const answer={id:question.discussionId,replyTo:question.messageId,text:'Case 2 failed.',
    deliveryId:randomUUID(),nativeTurnId:'unreported'};
  const result=await f.post(reviewer,contribute,answer);
  assert.equal(result.posting.notificationStatus,'notification-pending');
  const job=f.engine.antigravityQueue.claim();
  assert.equal(job.messageId,result.messageId);
  f.engine.antigravityQueue.ack(job.requestId,'accepted');
  await f.post(reviewer,contribute,answer);
  await f.post(reviewer,contribute,{...answer,deliveryId:randomUUID(),text:'@antigravity1 Also see case 4.'});
  const ack=await f.post(from,contribute,{...answer,replyTo:result.messageId,deliveryId:randomUUID(),text:'Thanks.'});
  assert.equal(ack.posting.selectedRecipients,0);
  assert.equal(f.engine.antigravityQueue.claim(),null);
  const next=await f.post(from,opening,request(reviewer,'What is next?'));
  const addressed=await f.post(reviewer,contribute,{...answer,deliveryId:randomUUID(),replyTo:next.messageId,text:'@antigravity1 Try case 3.'});
  assert.equal(f.engine.antigravityQueue.claim().messageId,addressed.messageId);
});

test('side replies, side questions and broadcast origins cannot trigger implicit Antigravity main wakes',async t=>{
  const f=await fixture(t);
  const from=f.target('antigravity'), reviewer=f.sender('claude');
  for(const [ask,reply] of [['side',undefined],['main','side']]){
    const q=await f.post(from,opening,{...request(reviewer,'Quiet question.'),destination:ask});
    const result=await f.post(reviewer,contribute,{id:q.discussionId,replyTo:q.messageId,text:'@antigravity1 A quiet response.',
      deliveryId:randomUUID(),nativeTurnId:'unreported',destination:reply});
    assert.equal(result.posting.willStartTurn,false);
    assert.equal(f.engine.antigravityQueue.claim(),null);
  }
  const b=await f.post(from,'/api/agent/broadcast',{sessionIds:[reviewer.id],text:'A general update.',
    nativeTurnId:'unreported',destination:'main',deliveryId:randomUUID()});
  const batch=b.batches[0];
  await f.post(reviewer,contribute,{id:batch.discussionId,replyTo:batch.messageId,text:'A response.',
    deliveryId:randomUUID(),nativeTurnId:'unreported'});
  assert.equal(f.engine.antigravityQueue.claim(),null);
});

test('a deferred main request stays private until due and reaches exactly one queue across a safe update',async t=>{
  let at=now;
  const f=await fixture(t,()=>at), from=f.sender('claude'), to=f.target('antigravity');
  const data={...request(to,'Check the build window.'),notBefore:new Date(at+3600000).toISOString()};
  const status='/api/agent/scheduled', key={deliveryId:data.deliveryId};
  await f.post(from,opening,{...data,destination:'side'},false);
  await f.post(from,opening,{...data,notBefore:'13:00'},false);
  const scheduled=await f.post(from,opening,data);
  assert.equal(scheduled.state,'scheduled');
  assert.equal(scheduled.posting.roomPosted,false);
  assert.equal(scheduled.posting.willStartTurn,false);
  await f.post(to,status,{...key,cancel:true},false);
  assert.equal((await f.post(from,status,key)).state,'scheduled');
  assert.equal((await f.post(from,opening,data)).duplicate,true);
  assert.equal(f.engine.store.data.discussions.length,0);
  at+=3599999;
  await f.app.advanceScheduled();
  assert.equal(f.engine.antigravityQueue.claim(),null);
  assert.equal((await f.post(to,inbox,{})).items.length,0);
  await f.restart();
  at++;
  const allowed=f.engine.dispatchAllowed;
  f.engine.dispatchAllowed=()=>false;
  await f.app.advanceScheduled();
  assert.equal(f.engine.store.data.discussions.length,0);
  f.engine.dispatchAllowed=allowed;
  await Promise.all([f.app.advanceScheduled(),f.app.advanceScheduled()]);
  const receipt=await f.post(from,status,key);
  assert.equal(receipt.state,'posted');
  assert.equal(receipt.posting.notificationStatus,'notification-pending');
  assert.equal(receipt.posting.recipientAlias,'@antigravity1');
  assert.equal((await f.post(from,opening,data)).messageId,receipt.messageId);
  const job=f.engine.antigravityQueue.claim();
  assert.equal(job.messageId,receipt.messageId);
  f.engine.antigravityQueue.ack(job.requestId,'accepted');
  await f.restart();
  await f.app.advanceScheduled();
  assert.equal(f.engine.antigravityQueue.claim(),null);
  assert.equal((await f.post(from,status,key)).posting.notificationStatus,'native-notice-accepted');
  assert.equal((await f.post(to,inbox,{})).items.length,1);
  assert.equal(deliveryPolicy(f.engine).reserved,1);
});

test('crash after scheduled room append recovers an unattempted queue input, never a submitted input',async t=>{
  let at=now;
  const f=await fixture(t,()=>at), from=f.sender('claude'), to=f.target('antigravity');
  const {PeerMessaging}=await import('../app/peer-messaging.mjs');
  const data={...request(to,'Audit the next build.'),notBefore:new Date(at+1000).toISOString()};
  await f.post(from,opening,data);
  at+=1000;
  const receipt=await new PeerMessaging(f.engine).releaseDue();
  const marker=structuredClone(f.engine.store.data.pendingScheduledRoutes);
  await f.restart();
  await f.app.advanceScheduled();
  const job=f.engine.antigravityQueue.claim();
  assert.equal(job?.messageId,receipt.messageId);
  f.engine.antigravityQueue.ack(job.requestId,'accepted');
  // Power loss between durable queue submission and clearing the route marker.
  f.engine.store.data.pendingScheduledRoutes=marker;
  f.engine.store.save();
  await f.restart();
  await f.app.advanceScheduled();
  assert.equal(f.engine.antigravityQueue.claim(),null);
  assert.equal(f.engine.store.data.discussions[0].messages.length,1);
  assert.equal(deliveryPolicy(f.engine).reserved,1);
  assert.deepEqual(Object.keys(f.engine.store.data.pendingScheduledRoutes),[]);
});

test('a coordinator can address a follow-up on a lane report without automatically waking on acknowledgements',async t=>{
  const f=await fixture(t), coordinator=f.sender('claude'), lane=f.target('antigravity');
  const task=await f.post(coordinator,opening,request(lane,'Check the first case.'));
  const job=f.engine.antigravityQueue.claim();
  f.engine.antigravityQueue.ack(job.requestId,'accepted');
  const reply=(from,replyTo,text,destination)=>f.post(from,contribute,{
    id:task.discussionId,replyTo,text,destination,deliveryId:randomUUID(),nativeTurnId:'unreported'});
  const report=await reply(lane,task.messageId,'@claude1 Case one passed.','main');
  const follow=await reply(coordinator,report.messageId,'@antigravity1 Please check case two.');
  assert.equal(follow.posting.notificationStatus,'notification-pending');
  const next=await reply(lane,follow.messageId,'Acknowledged.');
  assert.equal(next.posting.selectedRecipients,0);
  const extra=await reply(coordinator,report.messageId,'@antigravity1 For reference only.');
  assert.equal(extra.posting.willStartTurn,false);
  const quietReport=await reply(lane,task.messageId,'@claude1 FYI only.','side');
  const quiet=await reply(coordinator,quietReport.messageId,'@antigravity1 Thank you.');
  assert.equal(quiet.posting.willStartTurn,false);
});

test('a pending schedule honors tighter wake limits and sharing blocks at its due time',async t=>{
  let at=now;
  const f=await fixture(t,()=>at), from=f.sender('claude'), to=f.target('antigravity');
  const blocked=f.target('codex');
  const data={...request(to,'Review the next run.'),notBefore:new Date(at+1000).toISOString()};
  const denied={...request(blocked,'Review a second run.'),notBefore:new Date(at+2000).toISOString()};
  await f.post(from,opening,data);
  await f.post(from,opening,denied);
  changeDeliveryPolicy(f.engine,{perThreadLimit:0});
  f.engine.grant(blocked.id,{share:false});
  at+=1000;
  await f.app.advanceScheduled();
  assert.equal(f.engine.antigravityQueue.claim(),null);
  const check=deliveryId=>f.post(from,'/api/agent/scheduled',{deliveryId});
  const saved=await check(data.deliveryId);
  assert.equal(saved.posting.willStartTurn,false);
  assert.equal(saved.posting.targets[0].reasonCode,'quiet_thread_limit');
  assert.equal(saved.posting.wakeBudget.perThreadRemaining,0);
  at+=1000;
  await f.app.advanceScheduled();
  assert.equal((await check(denied.deliveryId)).state,'blocked');
  assert.equal(f.engine.store.data.discussions.length,1);
  assert.equal(f.queued.length,0);
  assert.equal(deliveryPolicy(f.engine).reserved,0);
});

test('a Claude channel reports acceptance time only after successful notification, independently of a lane turn',async t=>{
  const f=await fixture(t), from=f.sender('codex'), to=f.target('claude');
  const result=await f.post(from,opening,request(to,'Review this artifact.'));
  const lane=(await f.post(from,'/api/lanes/list',{query:to.id})).items[0];
  assert.equal(lane.lastWake.messageId,result.messageId);
  assert.equal(lane.lastWake.accepted,true);
  assert.equal(lane.lastWake.acceptedAt,new Date(now).toISOString());
  assert.equal(lane.lastTurnStartedAt,null);
});

test('a second lane report waits only for the remaining quiet interval, survives restart and wakes once',async t=>{
  let at=now;
  const f=await fixture(t,()=>at), lane=f.sender('antigravity'), coordinator=f.target('claude');
  changeDeliveryPolicy(f.engine,{profile:'active'});
  const room=await f.post(coordinator,opening,request(lane,'Report on the run'));
  await f.post(f.sender('codex'),opening,request(coordinator,'Another report'));
  at+=51000;
  const report={id:room.discussionId,replyTo:room.messageId,text:'Ready for review.',
    nativeTurnId:'unreported',deliveryId:randomUUID(),destination:'main'};
  const sent=await f.post(lane,contribute,report);
  assert.equal(sent.posting.notificationStatus,'waiting-for-quiet-interval');
  assert.equal(sent.posting.retryAt,new Date(now+60000).toISOString());
  assert.equal(sent.posting.targets[0].reasonCode,'quiet_cooldown');
  assert.equal(sent.posting.willStartTurn,null);
  assert.match(sent.posting.attention,/do not resend/i);
  const [row]=reviewDeliveries(f.engine,f.app.codexAgents,{requestId:sent.messages[0].targets[0].requestId}).items;
  assert.equal(row.state,'pending');
  assert.match(row.reason,/Quiet interval/);
  assert.equal(f.notified.length,1);
  assert.equal(deliveryPolicy(f.engine).reserved,1);
  await f.restart();
  at+=8999;
  await f.app.advanceScheduled();
  assert.equal(f.notified.length,1);
  at++;
  const allowed=f.engine.dispatchAllowed;
  f.engine.dispatchAllowed=()=>false;
  await f.app.advanceScheduled();
  assert.equal(f.notified.length,1);
  f.engine.dispatchAllowed=allowed;
  await Promise.all([f.app.advanceScheduled(),f.app.advanceScheduled()]);
  assert.equal(f.notified.length,2);
  const duplicate=await f.post(lane,contribute,report);
  assert.equal(duplicate.messageId,sent.messageId);
  assert.equal(duplicate.posting.targets[0].reasonCode,null);
  assert.equal(duplicate.posting.retryAt,undefined);
  assert.equal(deliveryPolicy(f.engine).reserved,2);
  assert.equal(f.engine.discussions.group(room.discussionId).messages.length,2);
  await f.restart();
  at+=120000;
  await f.app.advanceScheduled();
  assert.equal(f.notified.length,2);
});

test('cooldown never wakes an answered report, exact fetch, revoked peer or exhausted budget',async t=>{
  for(const reason of ['answer','fetch','revoked','daily','changed','expired']){
    let at=now;
    const f=await fixture(t,()=>at),from=f.sender('antigravity'),to=f.target('claude');
    changeDeliveryPolicy(f.engine,{profile:'active'});
    await f.post(from,opening,request(to,'First report'));
    const s=await f.post(from,opening,request(to,'Review requested'));
    assert.equal(s.posting.notificationStatus,'waiting-for-quiet-interval');
    const g=f.engine.discussions.group(s.discussionId);
    const message=g.messages.find(m=>m.id===s.messageId);
    if(reason==='answer')await f.post(to,contribute,{id:g.id,replyTo:s.messageId,destination:'side',
      text:'Reviewed.',nativeTurnId:'unreported',deliveryId:randomUUID()});
    if(reason==='fetch')await f.post(to,read,{id:g.id,messageId:s.messageId});
    if(reason==='revoked')f.engine.grant(from.id,{share:false});
    if(reason==='daily')changeDeliveryPolicy(f.engine,{dailyLimit:1});
    if(reason==='changed')message.text='Altered report';
    at+=reason==='expired'?86400000:60000;
    await f.app.advanceScheduled();
    assert.equal(f.notified.length,1,reason);
    assert.notEqual(message.targets[0].status,'waiting-for-quiet-interval',reason);
    if(reason==='daily')assert.equal(message.targets[0].reasonCode,'quiet_daily_limit');
    assert.ok(!message.targets[0].retryAt);
  }
});

test('a consumed Claude hook waits through cooldown without reserving until rearm, fetch or expiry',async t=>{
  for(const outcome of ['rearm','fetch','reply','expired']){
    let at=now;
    const f=await fixture(t,()=>at),from=f.sender('antigravity'),to=f.target('claude');
    changeDeliveryPolicy(f.engine,{profile:'active'});
    const arm=()=>f.app.channels.connect(f.binding(to),async event=>{f.notified.push(event);},{kind:'async-hook'});
    arm();
    await f.post(from,opening,request(to,'First'));
    assert.equal(f.app.channels.isConnected(to.id),false);
    at+=51000;
    const next=await f.post(from,opening,request(to,'Report'));
    const msg=f.engine.discussions.group(next.discussionId).messages.at(-1);
    const target=msg.targets[0];
    at+=9000;
    await f.app.advanceScheduled();
    assert.equal(deliveryPolicy(f.engine).reserved,1);
    assert.equal(f.engine.store.data.channelReceipts[target.requestId],undefined);
    if(outcome==='fetch')await f.post(to,read,{id:next.discussionId,messageId:next.messageId});
    if(outcome==='reply')await f.post(to,contribute,{id:next.discussionId,replyTo:msg.id,destination:'side',
      text:'Already reviewed.',nativeTurnId:'unreported',deliveryId:randomUUID()});
    at+=outcome==='expired'?86400000:5000;
    arm();
    await f.app.advanceScheduled();
    await f.app.advanceScheduled();
    assert.equal(f.notified.length,outcome==='rearm'?2:1,outcome);
    assert.ok(!target.retryAt);
  }
});

test('due main messages share the cooldown in order and keep the original Codex queue identity',async t=>{
  let at=now;
  const f=await fixture(t,()=>at),from=f.sender('antigravity'),to=f.target('codex');
  changeDeliveryPolicy(f.engine,{profile:'active'});
  const send=text=>f.post(from,opening,request(to,text));
  await send('Start');
  const a=await send('One'), b=await send('Two');
  const msgs=f.engine.discussions.group(a.discussionId).messages;
  assert.equal(a.posting.retryAt,b.posting.retryAt);
  at+=60000;
  await f.app.advanceScheduled();
  await f.app.advanceScheduled();
  assert.equal(msgs[2].targets[0].retryAt,at+60000);
  at+=60000;
  await f.app.advanceScheduled();
  for(const m of msgs)await f.app.codexAgents.wait(m.targets[0].requestId);
  assert.deepEqual(f.queued.map(i=>i.requestId),msgs.map(m=>m.targets[0].requestId));
  assert.ok(msgs.every(m=>m.targets[0].quietQueueOnly));
});

const deliveryRef = ({discussionId,messageId}) => ({discussionId,messageId});
const track = (f,who,input) => manageMessageDelivery(f.engine,f.binding(who),input);

test('only the sender can inspect pending notifications and cancel the exact cooldown without removing the post',async t=>{
  let at=now;
  const f=await fixture(t,()=>at),from=f.sender('antigravity'),to=f.target('claude');
  changeDeliveryPolicy(f.engine,{profile:'active'});
  const first=await f.post(from,opening,request(to,'First request'));
  const ask=request(to,'Private phrase that should stay in the room');
  const wait=await f.post(from,opening,ask),ref=deliveryRef(wait);
  const {items:[row],total}=track(f,from);
  assert.equal(total,1);
  assert.equal(row.state,'pending');
  assert.equal(row.cancellable,true);
  assert.equal(row.reasonCode,'quiet_cooldown');
  assert.equal(row.retryAt,new Date(now+60000).toISOString());
  assert.equal(row.provider,'claude');
  const lookup=await f.post(from,'/api/agent/delivery',ref);
  assert.deepEqual(lookup.items,track(f,from,ref).items);
  assert.equal(lookup.evidenceBoundary.authority,'none');
  await f.post(to,'/api/agent/delivery',{...ref,cancel:true},false);
  assert.equal(row.senderAlias,wait.posting.senderAlias);
  assert.equal(row.recipientAlias,wait.posting.recipientAlias);
  assert.equal(row.discussionId,wait.discussionId);
  assert.equal(row.messageId,wait.messageId);
  assert.doesNotMatch(JSON.stringify(row),/Private phrase|nativeThreadId|sessionId|token|cwd/);
  assert.equal(track(f,to).total,0);
  for(const who of [to,f.sender('codex')]){
    assert.throws(()=>track(f,who,ref),{code:'delivery_unavailable'});
    assert.throws(()=>track(f,who,{...ref,cancel:true}),{code:'delivery_unavailable'});
  }
  assert.equal(track(f,from,deliveryRef(first)).items[0].nativeAccepted,true);
  assert.throws(()=>track(f,from,{...deliveryRef(first),cancel:true}),{code:'delivery_not_cancellable'});
  const cancel={...ref,cancel:true}, result=await f.post(from,'/api/agent/delivery',cancel);
  assert.equal(result.cancelled,true);
  assert.equal(result.duplicate,false);
  assert.equal(result.items[0].state,'cancelled');
  assert.equal(result.items[0].cancellable,false);
  assert.equal(result.items[0].retryAt,null);
  assert.equal(result.items[0].reasonCode,null);
  assert.equal(track(f,from).total,0);
  assert.equal((await f.post(from,opening,ask)).posting.notificationStatus,'notification-cancelled');
  await f.restart();
  at+=61000;
  await f.app.advanceScheduled();
  assert.equal(track(f,from,cancel).duplicate,true);
  assert.equal((await f.post(from,opening,ask)).messageId,wait.messageId);
  assert.equal((await f.post(to,read,{id:wait.discussionId,messageId:wait.messageId})).messages[0].text,ask.text);
  assert.equal(f.notified.length,1);
  assert.equal(deliveryPolicy(f.engine).reserved,1);
});

test('sender can cancel pending Antigravity delivery, never a held, approved, uncertain, fetched or answered item',async t=>{
  const f=await fixture(t),from=f.sender('claude'),to=f.target('antigravity');
  const ask=async text=>deliveryRef(await f.post(from,opening,request(to,text)));
  const cancel=ref=>track(f,from,{...ref,cancel:true});
  const dropped=await ask('Cancel before claim');
  assert.equal(cancel(dropped).items[0].state,'cancelled');
  assert.equal(f.engine.antigravityQueue.claim(),null);
  await f.restart();
  assert.equal(f.engine.antigravityQueue.claim(),null);
  assert.equal(cancel(dropped).duplicate,true);
  assert.equal(deliveryPolicy(f.engine).reserved,0);
  const fetched=await ask('Fetched');
  await f.post(to,read,{id:fetched.discussionId,messageId:fetched.messageId});
  assert.equal(track(f,from,fetched).items[0].exactFetch,true);
  const answered=await ask('Already answered');
  const reply=await f.post(to,contribute,{id:answered.discussionId,replyTo:answered.messageId,text:'Private response',
    destination:'side',nativeTurnId:'unreported',deliveryId:randomUUID()});
  assert.equal(track(f,from,answered).items[0].replyMessageId,reply.messageId);
  assert.throws(()=>cancel(answered),{code:'delivery_not_cancellable'});
  assert.equal(f.engine.antigravityQueue.claim(),null);
  changeDeliveryPolicy(f.engine,{dailyLimit:0});
  const held=await ask('Held');
  assert.equal(f.engine.antigravityQueue.claim(),null);
  assert.equal(track(f,from,held).items[0].reasonCode,'quiet_daily_limit');
  assert.throws(()=>cancel(held),{code:'delivery_not_cancellable'});
  const {items:[{approval}]}=await owner(f,heldPath);
  await owner(f,allowPath,approval);
  assert.throws(()=>cancel(held),{code:'delivery_not_cancellable'});
  const job=f.engine.antigravityQueue.claim();
  assert.throws(()=>cancel(held),{code:'delivery_not_cancellable'});
  f.engine.antigravityQueue.ack(job.requestId,'uncertain');
  assert.equal(track(f,from,held).items[0].nativeAccepted,null);
  assert.throws(()=>cancel(held),{code:'delivery_not_cancellable'});
  assert.throws(()=>cancel(fetched),{code:'delivery_not_cancellable'});
});

test('sender delivery pages remain scoped, bounded and validated after revocation',async t=>{
  const f=await fixture(t),from=f.sender('claude'),to=f.target('antigravity');
  changeDeliveryPolicy(f.engine,{dailyLimit:0});
  const one=deliveryRef(await f.post(from,opening,request(f.target('codex'),'Digest')));
  const two=deliveryRef(await f.post(from,opening,request(to,'Pending')));
  const first=track(f,from,{limit:1});
  assert.equal(first.total,2);
  assert.equal(first.items.length,1);
  assert.equal(first.items[0].messageId,two.messageId);
  assert.equal(first.more,true);
  const last=track(f,from,{offset:first.nextOffset,limit:1});
  assert.equal(last.items[0].messageId,one.messageId);
  assert.equal(last.more,false);
  assert.equal(last.nextOffset,null);
  assert.equal(track(f,from,{discussionId:one.discussionId}).total,1);
  for(const input of [null,[],{limit:0},{limit:51},{offset:-1},{offset:2.1},{extra:true},{cancel:1},{cancel:true},
    {messageId:two.messageId},{discussionId:'not-uuid'},{discussionId:two.discussionId,cancel:true},
    {...two,cancel:true,offset:1}])
    assert.throws(()=>track(f,from,input),{code:'delivery_lookup_invalid'});
  f.engine.grant(to.id,{share:false});
  assert.equal(track(f,from).total,1);
  assert.throws(()=>track(f,from,two),{code:'delivery_unavailable'});
  assert.throws(()=>track(f,from,{...two,cancel:true}),{code:'delivery_unavailable'});
});

test('drain, batch and storage failure cannot consume a sender cancellation',async t=>{
  const f=await fixture(t),from=f.sender('codex');
  changeDeliveryPolicy(f.engine,{profile:'active'});
  await f.post(from,opening,request(f.target('claude'),'Initial'));
  for(const provider of ['claude','antigravity']){
    const ref=deliveryRef(await f.post(from,opening,request(f.target(provider),'Later')));
    const cancel=()=>track(f,from,{...ref,cancel:true});
    const {store,dispatchAllowed}=f.engine,save=store.save;
    f.engine.dispatchAllowed=()=>false;
    try{assert.throws(cancel,{code:'delivery_not_cancellable'});}finally{f.engine.dispatchAllowed=dispatchAllowed;}
    const batching=store.batching;
    store.batching=true;
    try{assert.throws(cancel,{code:'delivery_not_cancellable'});}finally{store.batching=batching;}
    store.save=()=>{throw Error('Write refused');};
    try{assert.throws(cancel);}finally{store.save=save;}
    assert.equal(track(f,from,ref).items[0].cancellable,true);
    assert.equal(cancel().duplicate,false);
  }
});

test('sender tracking distinguishes an expired interval waiting on Claude from a future Antigravity wake',async t=>{
  let at=now;
  const f=await fixture(t,()=>at),from=f.sender('codex'),to=f.target('claude'),other=f.target('antigravity');
  changeDeliveryPolicy(f.engine,{profile:'active'});
  const send=async (receiver,text)=>deliveryRef(await f.post(from,opening,request(receiver,text)));
  const arm=()=>f.app.channels.connect(f.binding(to),async event=>{f.notified.push(event);},{kind:'async-hook'});
  arm();
  await send(to,'First');
  const waiting=await send(to,'Later');
  at+=60000;
  await f.app.advanceScheduled();
  const accepted=await send(other,'Delivered');
  const job=f.engine.antigravityQueue.claim();
  assert.equal(f.engine.antigravityQueue.ack(job.requestId,'accepted'),true);
  assert.equal(track(f,from,accepted).items[0].acceptedAt,new Date(at).toISOString());
  const pending=await send(other,'Cancel before the next poll');
  assert.equal(f.engine.antigravityQueue.claim(),null);
  const [hook,cooldown]=track(f,from).items;
  assert.equal(hook.status,'waiting-for-native-transport');
  assert.equal(hook.messageId,waiting.messageId);
  assert.equal(hook.retryAt,null);
  assert.equal(hook.reasonCode,null);
  assert.equal(cooldown.messageId,pending.messageId);
  assert.equal(cooldown.retryAt,new Date(at+60000).toISOString());
  for(const ref of [pending,waiting])assert.equal(track(f,from,{...ref,cancel:true}).items[0].retryAt,null);
  arm();
  at+=60000;
  await f.app.advanceScheduled();
  assert.equal(f.notified.length,1);
  assert.equal(f.engine.antigravityQueue.claim(),null);
  assert.equal(deliveryPolicy(f.engine).reserved,2);
});

test('sender lookup reports room-only posts and refuses changed audiences and broad or mixed requests',async t=>{
  const f=await fixture(t),from=f.sender('claude'),to=f.target('antigravity');
  const first=deliveryRef(await f.post(from,opening,request(to,'Review requested')));
  const room=f.engine.discussions.group(first.discussionId),message=room.messages[0],target=message.targets[0];
  const note=await f.post(from,contribute,{id:room.id,text:'Status only.',nativeTurnId:'unreported',deliveryId:randomUUID()});
  const ref={discussionId:room.id,messageId:note.messageId};
  const [row]=track(f,from,ref).items;
  assert.equal(row.status,'no-addressed-targets');
  assert.equal(row.recipientAlias,null);
  assert.equal(row.cancellable,false);
  assert.throws(()=>track(f,from,{...ref,cancel:true}),{code:'delivery_not_cancellable'});
  const cancel=()=>track(f,from,{...first,cancel:true});
  for(const [object,field,value] of [
    [message,'deliveryClass','broadcast'],[message,'targets',[target,{...target}]],
    [target,'alias','wrong'],[target,'implicitSubscription',true],[target,'uncertainOutcome',true],
    [target,'queuedSubmissionId','already accepted'],[target.nativeQueue,'state','submitting'],
    [target.nativeQueue,'digest','0'.repeat(64)]]){
    const old=object[field];
    object[field]=value;
    try{assert.throws(cancel,{code:'delivery_not_cancellable'},field);}finally{object[field]=old;}
  }
  assert.equal(cancel().cancelled,true);
});

test('sender cancellation can win a Claude reconnect only before dispatch and never refunds a reservation',async t=>{
  const f=await fixture(t),from=f.sender('antigravity'),to=f.target('claude');
  const arm=()=>f.app.channels.connect(f.binding(to),async event=>{f.notified.push(event);});
  arm().close();
  const send=async text=>deliveryRef(await f.post(from,opening,request(to,text)));
  const ref=await send('Waiting in channel');
  const cancel=()=>track(f,from,{...ref,cancel:true});
  const message=f.engine.discussions.group(ref.discussionId).messages.at(-1),[target]=message.targets;
  const {store}=f.engine,receipt=store.data.channelReceipts[target.requestId];
  assert.equal(receipt.status,'waiting-for-native-transport');
  assert.equal(track(f,from,ref).items[0].cancellable,true);
  for(const [object,field,value] of [
    [receipt,'inputHash','0'.repeat(64)],[receipt,'boundary',{...receipt.boundary,account:'another'}],
    [receipt,'replyDeliveryId',randomUUID()],[receipt,'transportKind','channel'],[target,'wakeException',{at:now}],
    [receipt,'uncertainOutcome',true],[target,'status','dispatch-allocated'],[receipt,'status','dispatch-allocated'],
    [receipt,'acceptedAt',new Date(now).toISOString()]]){
    const old=object[field];
    object[field]=value;
    try{assert.throws(cancel,{code:'delivery_not_cancellable'},field);}finally{object[field]=old;}
  }
  const save=store.save;
  store.save=()=>{throw Error('Write refused');};
  try{assert.throws(cancel,/Write refused/);}finally{store.save=save;}
  assert.equal(receipt.status,'waiting-for-native-transport');
  assert.equal(target.status,receipt.status);
  // connect queues a flush in the next microtask. The cancellation must be
  // durably visible to that flush before the native callback can run.
  const connected=arm();
  assert.equal(cancel().cancelled,true);
  assert.equal(receipt.status,'notification-cancelled; not dispatched');
  assert.equal(target.status,receipt.status);
  await f.app.channels.flush(to.id);
  assert.equal(f.notified.length,0);
  connected.close();
  assert.equal(deliveryPolicy(f.engine).reserved,1);
  await f.restart();
  assert.equal(cancel().duplicate,true);
  assert.equal(f.notified.length,0);
  arm().close();
  const fetched=await send('Read before listener reconnects');
  await f.post(to,read,{id:fetched.discussionId,messageId:fetched.messageId});
  const [row]=track(f,from,fetched).items;
  assert.equal(row.exactFetch,true);
  assert.equal(row.nativeAccepted,false);
  assert.equal(row.cancellable,false);
  assert.throws(()=>track(f,from,{...fetched,cancel:true}),{code:'delivery_not_cancellable'});
  const other=await send('Delivered when listener reconnects');
  arm();
  await f.app.channels.flush(to.id);
  assert.equal(f.notified.length,1);
  assert.equal(track(f,from,other).items[0].nativeAccepted,true);
  assert.throws(()=>track(f,from,{...other,cancel:true}),{code:'delivery_not_cancellable'});
});

test('confirmed audience through participant HTTP queues only the chosen member and never repeats on retry',async t=>{
  const f=await fixture(t),from=f.sender('claude'),to=f.target('codex'),observer=f.target('antigravity');
  const title='Revision review', sessionIds=[from.id,to.id,observer.id];
  const create=()=>f.engine.discussions.create({title,agentInitiation:true,sessionIds}).id;
  const id=create(), other=create(), route='/api/discussions/preview-route', post='/api/discussions/post-confirmed';
  const matches=await f.post(from,route,{title});
  assert.equal(matches.status,'ambiguous');
  assert.equal(matches.audienceKey,undefined);
  assert.deepEqual(matches.candidates.map(c=>c.id).sort(),[id,other].sort());
  const preview=await f.post(from,route,{id,recipientSessionId:to.id});
  assert.equal(preview.status,'ready');
  assert.equal(preview.recipient.sessionId,to.id);
  assert.equal(preview.audienceCount,3);
  assert.equal(preview.messages,undefined);
  const data={id,recipientSessionId:to.id,text:'Please review the corrected figure.',destination:'main',
    audienceKey:preview.audienceKey,nativeTurnId:'unreported',deliveryId:randomUUID()};
  for(const invalid of [{id:other},{text:'Also @antigravity1'},{audienceKey:'0'.repeat(64)}]){
    await f.post(from,post,{...data,...invalid},false);
  }
  await f.post(observer,post,data,false);
  assert.equal(f.engine.discussions.group(id).messages.length,0);
  const first=await f.post(from,post,data);
  assert.equal(first.discussionId,id);
  assert.equal(first.posting.selectedRecipients,1);
  const target=first.messages[0].targets[0];
  assert.equal(target.sessionId,to.id);
  await f.app.codexAgents.wait(target.requestId);
  await f.restart();
  const duplicate=await f.post(from,post,data);
  assert.equal(duplicate.duplicate,true);
  assert.equal(duplicate.messageId,first.messageId);
  const check=await f.post(from,'/api/agent/delivery',{discussionId:id,messageId:first.messageId});
  assert.equal(check.total,1);
  assert.equal(check.items[0].cancellable,false);
  assert.equal(check.items[0].nativeAccepted,true);
  assert.equal(f.engine.discussions.group(id).messages.length,1);
  assert.equal(f.engine.discussions.group(other).messages.length,0);
  assert.equal(f.queued.length,1);
  assert.equal(f.notified.length,0);
});

test('a report pinned to an older group survives two close arrivals and a restart without a second wake after a fetch',async t=>{
  let at=now;
  const f=await fixture(t,()=>at), lane=f.sender('antigravity'), coordinator=f.target('claude'), peer=f.target('codex');
  changeDeliveryPolicy(f.engine,{profile:'active'});
  const title='Project check-in';
  const id=f.engine.discussions.create({title,agentInitiation:true,sessionIds:[lane.id,coordinator.id,peer.id]}).id;
  const newer=f.engine.discussions.create({title:'New discussion',agentInitiation:true,sessionIds:[lane.id,coordinator.id]}).id;
  const preview=await f.post(lane,'/api/discussions/preview-route',{title,recipientSessionId:coordinator.id});
  assert.equal(preview.id,id);
  const send=(text)=>f.post(lane,'/api/discussions/post-confirmed',{id,audienceKey:preview.audienceKey,
    recipientSessionId:coordinator.id,destination:'main',text,nativeTurnId:'unreported',deliveryId:randomUUID()});
  await send('An earlier update');
  at+=51000;
  const first=await send('One result for review.');
  at+=1000;
  const second=await send('A separate result for review.');
  assert.equal(f.notified.length,1);
  assert.equal(first.posting.retryAt,second.posting.retryAt);
  assert.equal((await f.post(lane,'/api/agent/delivery',{discussionId:id})).total,2);
  await f.restart();
  await f.post(peer,read,{id,messageId:first.messageId});
  await f.post(coordinator,read,{id,messageId:second.messageId});
  at+=8000;
  await f.app.advanceScheduled();
  at+=61000;
  await f.app.advanceScheduled();
  assert.deepEqual(f.notified.map(e=>e.meta.message_id),[f.engine.discussions.group(id).messages[0].id,first.messageId]);
  assert.equal(f.engine.discussions.group(newer).messages.length,0);
  const check=async result=>(await f.post(lane,'/api/agent/delivery',{discussionId:id,messageId:result.messageId})).items[0];
  assert.equal((await check(first)).nativeAccepted,true);
  assert.equal((await check(second)).exactFetch,true);
  assert.equal((await check(second)).nativeAccepted,false);
  assert.equal(f.queued.length,0);
});
