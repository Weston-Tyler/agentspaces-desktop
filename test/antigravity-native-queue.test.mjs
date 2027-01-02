import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {chmodSync,lstatSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {queueClient} from '../scripts/antigravity-queue.mjs';
import {createAntigravityQueue,startAntigravityQueue,noteAntigravityFetch} from '../app/antigravity-queue.mjs';
import {contributionReceipt,messageReference} from '../app/agent-message.mjs';
import {changeDeliveryPolicy,deliveryPolicy} from '../app/delivery-policy.mjs';
import {Discussions} from '../app/discussions.mjs';
import {heldWakes} from '../app/held-wakes.mjs';
import {allowHeldWake,readNativeInbox,routeConversation,messageDelivery} from '../app/conversation-routing.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const privateText='@antigravity1 Private request body that must stay in the discussion';
function fixture(){
  let now=Date.parse('2026-01-04T12:00:00Z'),draining=false;
  const source=provider=>{
    const nativeThreadId=randomUUID();
    return {id:provider+'@local:'+nativeThreadId,nativeThreadId,host:'local',provider,
      cwd:'/fixture',project:'example',account:'owner',scopeId:'scope',fixture:false};
  };
  const recipient=source('antigravity'),sender=source('codex');
  const grant={enrolled:true,share:true,retrieve:true,content:true};
  const {id:sessionId,project,account,scopeId,nativeThreadId,host,provider,cwd}=recipient;
  const connector={sessionId,project,account,scopeId},connectorKey=hash(randomUUID());
  const binding={identity:{...connector,nativeThreadId,host,provider,cwd},connectorKey};
  const data={discussions:[],connectors:{[connectorKey]:connector},
    nativeSourceBindings:{[hash(JSON.stringify([host,provider,nativeThreadId]))]:binding}};
  const engine={store:{data,save(){},audit(){}},clock:()=>now,dispatchAllowed:()=>!draining,
    catalog:[recipient,sender],workspace:{sessionAllowed:()=>true},
    session(id){const s=this.catalog.find(s=>s.id===id);if(!s)throw Error('Unknown session');return s;},
    permissions:s=>s.id===sessionId?grant:{enrolled:true,share:true,retrieve:true,content:true}};
  engine.discussions=new Discussions(engine);
  const id=engine.discussions.create({title:'Private project title',sessionIds:[sender.id,sessionId],agentInitiation:true}).id;
  const group=engine.discussions.group(id);
  group.policy.destination='main';
  const config={threads:[nativeThreadId],host,enabledAt:now-1000};
  const queue=createAntigravityQueue(engine,config);
  const post=(text=privateText)=>{
    const target={sessionId,destination:'main',routingAttempted:true,status:'available-in-native-inbox',
      deliveryMode:'pull',undispatched:true,alias:group.members[1].alias};
    const message=engine.discussions.append(group,{text,member:group.members[0],deliveryId:randomUUID(),
      targets:[target],destination:'main',deliveryClass:'addressed'});
    target.requestId=hash(group.id+message.id+sessionId);
    return {message,target,offer:()=>queue.offer(group,message,target)};
  };
  const restart=()=>{
    engine.store.data=structuredClone(engine.store.data);
    return createAntigravityQueue(engine,config);
  };
  return {engine,recipient,sender,grant,connector,binding,data,sessionId,config,group,queue,post,restart,
    advance:ms=>{now+=ms;},drain:()=>{draining=true;}};
}

test('an opted-in Antigravity thread is ready only while its local queue is polling and the binding is live',()=>{
  const f=fixture();
  assert.equal(f.queue.ready(f.sessionId),false);
  assert.equal(f.queue.claim(),null);
  assert.equal(f.queue.ready(f.sessionId),true);
  assert.equal(f.queue.ready(f.sender.id),false);
  f.advance(16001);
  assert.equal(f.queue.ready(f.sessionId),false);
  assert.equal(f.queue.claim(),null);
  assert.equal(f.queue.ready(f.sessionId),true);
  delete f.data.connectors[f.binding.connectorKey];
  assert.equal(f.queue.ready(f.sessionId),false);
});

test('a claimed notification carries only a stable message reference and preserves inbox access',()=>{
  const f=fixture();
  f.queue.claim();
  const {message,target,offer}=f.post();
  offer();
  assert.equal(target.nativeQueue.state,'pending');
  offer();
  const job=f.queue.claim();
  assert.deepEqual(job,{requestId:target.requestId,discussionId:f.group.id,messageId:message.id,
    nativeThreadId:f.recipient.nativeThreadId,sha256:messageReference(f.group,message).sha256});
  assert.equal(target.nativeQueue.state,'submitting');
  assert.equal(f.queue.claim(),null);
  f.queue.ack(job.requestId,'accepted');
  assert.equal(target.nativeQueue.state,'accepted');
  assert.equal(target.status,'available-in-native-inbox');
  assert.doesNotMatch(JSON.stringify(target.nativeQueue),/Private request body|Private project title/);
  assert.equal(readNativeInbox(f.engine,f.connector,{}).items[0].preview,privateText);
  offer();
  assert.equal(f.queue.claim(),null);
  assert.equal(f.restart().claim(),null);
});

test('a lost or uncertain submission receipt is never replayed after restart',()=>{
  for(const status of ['uncertain','lost']){
    const f=fixture();
    f.queue.claim();
    const {offer,target}=f.post();
    offer();
    const job=f.queue.claim();
    if(status==='uncertain'){
      f.queue.ack(job.requestId,status);
      assert.equal(target.nativeQueue.state,status);
    }
    offer();
    assert.equal(f.queue.claim(),null);
    const restarted=f.restart();
    assert.equal(restarted.claim(),null);
    const group=f.engine.store.data.discussions[0],message=group.messages[0];
    restarted.offer(group,message,message.targets[0]);
    assert.equal(restarted.claim(),null);
    assert.equal(message.targets[0].status,'available-in-native-inbox');
  }
});

test('opt-in excludes historical inputs, broadcasts, subscriptions, side chats and other recipients',()=>{
  for(const kind of ['disabled','other','history','broadcast','audience','multi','implicit','side','all','synthetic']){
    const f=fixture();
    const {message,target}=f.post();
    const config={...f.config};
    if(kind==='disabled')config.threads=[];
    if(kind==='other')config.threads=[randomUUID()];
    if(kind==='history')message.at=new Date(config.enabledAt-1000).toISOString();
    if(kind==='broadcast')message.deliveryClass='broadcast';
    if(kind==='audience')message.audienceBroadcast=true;
    if(kind==='multi')message.targets.push({...target,sessionId:f.sender.id});
    if(kind==='implicit')target.implicitSubscription=true;
    if(kind==='side')message.destination=target.destination='side';
    if(kind==='all')message.text='@all status';
    if(kind==='synthetic')message.synthetic=true;
    if(kind==='disabled'){
      assert.throws(()=>createAntigravityQueue(f.engine,config),/selection/);
      continue;
    }
    const queue=createAntigravityQueue(f.engine,config);
    queue.claim();
    queue.offer(f.group,message,target);
    assert.equal(queue.claim(),null,kind);
    assert.equal(target.status,'available-in-native-inbox',kind);
    assert.equal(deliveryPolicy(f.engine).reserved,0,kind);
  }
});

test('claim rechecks the exact registration, current access, membership and update drain',()=>{
  for(const reason of ['connector','binding','scope','share','retrieve','enrolled','member','drain']){
    const f=fixture();
    f.queue.claim();
    const {target,offer}=f.post();offer();
    assert.equal(target.nativeQueue.state,'pending');
    if(reason==='connector')delete f.data.connectors[f.binding.connectorKey];
    if(reason==='binding')f.binding.identity.nativeThreadId=randomUUID();
    if(reason==='scope')f.connector.scopeId='different';
    if(['share','retrieve','enrolled'].includes(reason))f.grant[reason]=false;
    if(reason==='member')f.group.members.pop();
    if(reason==='drain')f.drain();
    assert.equal(f.queue.claim(),null,reason);
    assert.equal(target.status,'available-in-native-inbox',reason);
  }
});

test('quiet limits and duplicate suppression leave the original messages in the pull inbox',()=>{
  for(const reason of ['quiet_duplicate','quiet_thread_limit','quiet_daily_limit']){
    const f=fixture();
    changeDeliveryPolicy(f.engine,{enabled:true,dailyLimit:reason==='quiet_daily_limit'?1:8,
      perThreadLimit:reason==='quiet_thread_limit'?1:4,cooldownMinutes:10});
    f.queue.claim();
    const first=f.post();first.offer();first.offer();
    assert.equal(deliveryPolicy(f.engine).reserved,0);
    const job=f.queue.claim();
    assert.equal(deliveryPolicy(f.engine).reserved,1);
    f.queue.ack(job.requestId,'accepted');
    const second=f.post(reason==='quiet_duplicate'?privateText:privateText+' again');
    second.offer();
    assert.equal(f.queue.claim(),null,reason);
    assert.equal(deliveryPolicy(f.engine).reserved,1,reason);
    assert.equal(deliveryPolicy(f.engine).reasons[reason],1,reason);
    assert.equal(second.target.nativeQueue.state,'held',reason);
    assert.equal(second.target.status,'available-in-native-inbox',reason);
    assert.equal(readNativeInbox(f.engine,f.connector,{}).items.length,2,reason);
  }
});
function duringCooldown(){
  const f=fixture(),first=f.post();
  first.offer();
  const initial=f.queue.claim();
  f.queue.ack(initial.requestId,'accepted');
  f.advance(51000);
  const second=f.post('A distinct report');
  second.offer();
  return {...f,...second,deadline:f.engine.clock()+9000};
}

test('a direct Antigravity report waits out the remaining interval, survives restart and is claimed once',()=>{
  const f=duringCooldown(), saves=[];
  const {engine,target,deadline}=f;
  engine.store.save=()=>{
    const q=engine.store.data.discussions[0].messages[1].targets[0].nativeQueue;
    saves.push([q.state,q.retryAt,deliveryPolicy(engine).reserved]);
  };
  assert.equal(f.queue.claim(),null);
  assert.equal(target.status,'available-in-native-inbox');
  assert.deepEqual(saves,[['pending',deadline,1]]);
  assert.equal(deliveryPolicy(engine).suppressed,0);
  assert.equal(f.offer(),false);
  const q=f.restart();
  f.advance(8999);
  assert.equal(q.claim(),null);
  assert.equal(saves.length,1,'waiting polls do not write or reserve a wake');
  f.advance(1);
  assert.equal(q.claim().requestId,target.requestId);
  assert.deepEqual(saves.at(-1),['submitting',undefined,2]);
  assert.equal(q.claim(),null);
  assert.equal(f.restart().claim(),null,'unconfirmed submission must never replay');
});

test('pending cooldowns honor exact fetches, changed access, replies, revised limits and expiry',()=>{
  for(const reason of ['read','share','reply','limit','expired','policy','tamper','side','binding','implicit']){
    const f=duringCooldown(), q=f.target.nativeQueue;
    assert.equal(f.queue.claim(),null);
    assert.equal(q.retryAt,f.deadline);
    if(reason==='read')noteAntigravityFetch(f.engine,f.connector,messageReference(f.group,f.message));
    if(reason==='share')f.grant.share=false;
    if(reason==='reply')f.engine.discussions.append(f.group,{text:'Handled',replyTo:f.message.id,
      deliveryId:randomUUID(),member:f.group.members[1]});
    if(reason==='limit')changeDeliveryPolicy(f.engine,{perThreadLimit:1});
    if(reason==='policy')f.group.policy.agentInitiation=false;
    if(reason==='tamper')f.message.text+=' changed';
    if(reason==='side')f.message.destination='side';
    if(reason==='binding')delete f.data.connectors[f.binding.connectorKey];
    if(reason==='implicit')f.target.implicitSubscription=true;
    f.advance(reason==='expired'?86400000:9000);
    assert.equal(f.queue.claim(),null,reason);
    assert.equal(q.state,reason==='read'?'fetched':'held',reason);
    assert.equal(q.retryAt,undefined,reason);
    if(reason==='limit')assert.equal(q.reason,'quiet_thread_limit');
    assert.equal(f.restart().claim(),null,reason);
  }
});

test('a cooldown ending at the message expiry never schedules a later Antigravity wake',()=>{
  const f=fixture();
  changeDeliveryPolicy(f.engine,{cooldownMinutes:1440});
  const first=f.post();first.offer();
  f.queue.ack(f.queue.claim().requestId,'accepted');
  const second=f.post('Too late');second.offer();
  assert.equal(f.queue.claim(),null);
  assert.equal(second.target.nativeQueue.state,'held');
  assert.equal(second.target.nativeQueue.reason,'quiet_cooldown');
  assert.equal(second.target.nativeQueue.retryAt,undefined);
  f.advance(86400000);
  assert.equal(f.restart().claim(),null);
});

test('deferral rechecks longer quiet intervals and duplicate reservations without consuming attempts',()=>{
  const f=duringCooldown();
  const duplicate=f.post(f.message.text);
  duplicate.offer();
  assert.equal(f.queue.claim(),null);
  changeDeliveryPolicy(f.engine,{cooldownMinutes:2,enabled:false});
  f.advance(9000);
  assert.equal(f.queue.claim(),null);
  assert.equal(f.target.nativeQueue.retryAt,f.deadline+60000);
  assert.equal(deliveryPolicy(f.engine).reserved,1);
  f.advance(60000);
  assert.equal(f.queue.claim().requestId,f.target.requestId);
  assert.equal(f.queue.claim(),null);
  assert.equal(duplicate.target.nativeQueue.reason,'quiet_duplicate');
  assert.equal(duplicate.target.nativeQueue.retryAt,undefined);
  assert.equal(deliveryPolicy(f.engine).reserved,2);
});

test('failed saves before a delayed claim retain the original pending item and never submit early',()=>{
  const f=duringCooldown();
  const fail=()=>{throw Error('save failed');};
  for(const stage of ['deferral','reservation']){
    f.engine.store.save=fail;
    assert.throws(()=>f.queue.claim(),/save failed/);
    assert.equal(f.target.nativeQueue.state,'pending');
    assert.equal(f.target.nativeQueue.retryAt,stage==='deferral'?undefined:f.deadline);
    assert.equal(deliveryPolicy(f.engine).reserved,1);
    f.engine.store.save=()=>{};
    if(stage==='deferral'){
      assert.equal(f.queue.claim(),null);
      f.advance(9000);
    }
  }
  assert.equal(f.queue.claim().requestId,f.target.requestId);
  assert.equal(f.queue.claim(),null);
});

test('existing digest holds stay quiet across restart even after their cooldown has elapsed',()=>{
  const f=duringCooldown();
  Object.assign(f.target.nativeQueue,{state:'held',reason:'quiet_cooldown'});
  f.advance(9000);
  assert.equal(f.restart().claim(),null);
  assert.equal(deliveryPolicy(f.engine).reserved,1);
});

test('only an explicitly pending item resumes under the same opt-in after a restart',()=>{
  for(const mode of ['pending','stale','opt-in-changed','tampered','answered']){
    const f=fixture();
    const {message,target,offer}=f.post();
    offer();
    if(mode==='stale')f.advance(86400000);
    if(mode==='opt-in-changed')f.config.enabledAt++;
    if(mode==='tampered')message.text+=' changed';
    if(mode==='answered')f.engine.discussions.append(f.group,{text:'Answer already sent',replyTo:message.id,
      deliveryId:randomUUID(),member:f.group.members[1]});
    const q=f.restart();
    if(mode==='pending')assert.equal(q.claim().requestId,target.requestId);
    else assert.equal(q.claim(),null,mode);
    assert.equal(q.claim(),null);
  }
});

test('an acknowledgement must match an active request and its bounded receipt state',()=>{
  const f=fixture();
  const {offer,target}=f.post();
  offer();
  assert.equal(f.queue.ack(target.requestId,'accepted'),false);
  const job=f.queue.claim();
  assert.equal(f.queue.busy,true);
  assert.equal(f.queue.ack(hash('unrelated'),'accepted'),false);
  assert.equal(f.queue.ack(job.requestId,'unknown'),false);
  assert.equal(target.nativeQueue.state,'submitting');
  f.advance(30001);
  assert.equal(f.queue.busy,false);
  assert.equal(f.queue.ack(job.requestId,'accepted'),false);
  assert.equal(f.queue.claim(),null);
  assert.equal(target.nativeQueue.state,'uncertain');
  assert.equal(f.queue.ack(job.requestId,'accepted'),false);
  assert.equal(f.restart().claim(),null);
});
test('only explicit main delivery or a main room default can produce a native notification',()=>{
  for(const [destination,policy,allowed] of [['main','side',true],[undefined,'main',true],[undefined,'side',false],['side','main',false]]){
    const f=fixture();
    const {message,offer}=f.post();
    f.group.policy.destination=policy;
    message.destination=destination;
    offer();
    assert.equal(!!f.queue.claim(),allowed,[destination,policy].join('/'));
  }
});

test('a reviewed Antigravity hold goes through the installed queue exactly once with the same pairing',
  {skip:process.platform!=='linux'},async t=>{
    const f=fixture(),directory=mkdtempSync(join(realpathSync(tmpdir()),'as-h-'));
    const file=join(directory,'client.json'),socket=join(directory,'notify.sock');
    const config={schema:1,token:hash(randomUUID()),socket,...f.config};
    const write=()=>writeFileSync(file,JSON.stringify(config),{mode:0o600});
    write();
    const server=await startAntigravityQueue(f.engine,{directory,host:'local'});
    t.after(()=>{server.close();rmSync(directory,{recursive:true,force:true});});
    f.engine.antigravityQueue=server;
    const calls=[];
    const poll=queueClient(file,{execute:async(name,args)=>{
      calls.push(args);
      const [,recipientId,content]=args;
      return {stdout:JSON.stringify({response:{sendMessage:{recipientId,content}}})};
    }});
    changeDeliveryPolicy(f.engine,{enabled:true,perThreadLimit:0});
    const message=f.engine.discussions.append(f.group,{text:privateText,member:f.group.members[0],
      deliveryId:randomUUID(),destination:'main'});
    await routeConversation(f.engine,{codexAgents:{},channels:{}},f.group,message);
    await poll();
    const [target]=message.targets;
    assert.equal(target.nativeQueue.reason,'quiet_thread_limit');
    const {approval}=heldWakes(f.engine).items[0];
    const approve=()=>allowHeldWake(f.engine,{},approval);
    const original=config.token;
    config.token=hash(randomUUID());write();
    await assert.rejects(approve,/unavailable/);
    assert.equal(target.nativeQueue.state,'held');
    assert.equal(deliveryPolicy(f.engine).reserved,0);
    config.token=original;write();
    await poll();
    assert.equal((await approve()).status,'pending');
    await assert.rejects(approve);
    await poll();await poll();
    assert.equal(calls.length,1);
    assert.ok(calls[0][2].includes(message.id));
    assert.ok(!calls[0][2].includes(privateText));
    assert.equal(target.nativeQueue.state,'accepted');
    assert.equal(deliveryPolicy(f.engine).reserved,1);
    assert.equal(heldWakes(f.engine).total,0);
    assert.equal(f.group.messages.length,1);
  });

test('a private socket sends one inert reference through the actual sidecar and refuses a changed pairing',
  {skip:process.platform!=='linux'},async t=>{
    const f=fixture(),directory=mkdtempSync(join(realpathSync(tmpdir()),'as-s-'));
    let server;
    t.after(()=>{server?.close();rmSync(directory,{recursive:true,force:true});});
    const options={directory,host:'local'};
    assert.equal(await startAntigravityQueue(f.engine,options),null);
    const file=join(directory,'client.json'),socket=join(directory,'notify.sock');
    const config={schema:1,token:hash(randomUUID()),socket,...f.config};
    const write=()=>writeFileSync(file,JSON.stringify(config),{mode:0o600});
    write();
    chmodSync(file,0o644);
    await assert.rejects(startAntigravityQueue(f.engine,options));
    chmodSync(file,0o600);
    server=await startAntigravityQueue(f.engine,options);
    assert.equal(lstatSync(socket).mode&0o777,0o600);
    const calls=[];
    const poll=queueClient(file,{execute:async(name,args)=>{
      calls.push({name,args});
      const [,recipientId,content]=args;
      return {stdout:JSON.stringify({response:{sendMessage:{recipientId,content}}})};
    }});
    await poll();
    assert.equal(server.ready(f.sessionId),true);
    assert.equal(calls.length,0);
    f.engine.antigravityQueue=server;
    const message=f.engine.discussions.append(f.group,{text:privateText,member:f.group.members[0],
      deliveryId:randomUUID(),destination:'main'});
    const route=()=>routeConversation(f.engine,{codexAgents:{},channels:{}},f.group,message);
    await route();
    const [target]=message.targets;
    assert.equal(messageDelivery(message).notificationStatus,'notification-pending');
    assert.equal(readNativeInbox(f.engine,f.connector,{}).nativeWake,true);
    await poll();
    const [projected]=f.engine.discussions.list()[0].messages;
    assert.match(projected.notice,/accepted the reference/);
    const compact=contributionReceipt(f.group,message).messages[0].targets[0];
    assert.equal(compact.nativeNotification,'accepted');
    assert.equal(compact.undispatched,undefined);
    assert.equal(projected.targets[0].undispatched,undefined);
    await route();
    await poll();
    const receipt=messageDelivery(message);
    assert.equal(receipt.notificationStatus,'native-notice-accepted');
    assert.equal(receipt.nativeAnswerConfirmed,false);
    assert.equal(calls.length,1);
    assert.equal(calls[0].name,'agentapi');
    assert.deepEqual(calls[0].args.slice(0,2),['send-message',f.recipient.nativeThreadId]);
    const text=calls[0].args[2];
    for(const s of [f.group.id,message.id,messageReference(f.group,message).sha256])assert.ok(text.includes(s));
    for(const s of [message.text,config.token,f.group.title,target.requestId])assert.ok(!text.includes(s));
    assert.equal(target.nativeQueue.state,'accepted');
    assert.equal(target.status,'available-in-native-inbox');
    const next=f.post('Another request');
    server.offer(f.group,next.message,next.target);
    config.token=hash(randomUUID());
    write();
    await assert.rejects(poll());
    assert.equal(calls.length,1);
    assert.equal(next.target.nativeQueue.state,'pending');
  });
test('one recipient left by an exhausted room budget cannot convert a group message into a direct notification',()=>{
  const f=fixture();
  const {message,offer}=f.post();
  message.routing={status:'target-budget-exhausted'};
  assert.equal(offer(),false);
  assert.equal(f.queue.claim(),null);
});

for (const enabled of [true,false]) test('the native messenger budgets owner messages with peer limits '+(enabled?'on':'off'),()=>{
  const f=fixture();
  if (!enabled) changeDeliveryPolicy(f.engine,{enabled:false});
  assert.equal(deliveryPolicy(f.engine).enabled,enabled);
  const first=f.post();
  first.message.source=null;
  first.offer();
  const job=f.queue.claim();
  assert.equal(deliveryPolicy(f.engine).reserved,1);
  f.queue.ack(job.requestId,'accepted');
  const second=f.post('A second owner question');
  second.message.source=null;
  second.offer();
  assert.equal(f.queue.claim(),null);
  assert.equal(second.target.nativeQueue.reason,'quiet_cooldown');
  assert.equal(second.target.status,'available-in-native-inbox');
});

test('automatic delivery requires a current App enrollment, excludes old items and rechecks revocation on claim',()=>{
  const f=fixture(), now=f.engine.clock(),deviceKey=hash(randomUUID());
  const config={...f.config,threads:[],newChats:{deviceKey,since:now-500}};
  const q=createAntigravityQueue(f.engine,config);
  q.claim();
  assert.equal(q.ready(f.sessionId),false);
  f.data.nativeRegistrationDevices={[deviceKey]:{host:f.recipient.host,provider:'antigravity',
    role:'native-registration-only',account:f.recipient.account,scopeId:f.recipient.scopeId}};
  f.binding.hubEnrollment={deviceKey,at:now-100};
  assert.equal(q.ready(f.sessionId),true);
  const old=f.post();old.message.at=new Date(now-101).toISOString();assert.equal(q.offer(f.group,old.message,old.target),false);
  const allowed=f.post();
  assert.equal(q.offer(f.group,allowed.message,allowed.target),true);
  const job=q.claim();
  assert.equal(job.enrolledAt,now-100);
  assert.equal(job.nativeThreadId,f.recipient.nativeThreadId);
  const next=f.post('second request');assert.equal(q.offer(f.group,next.message,next.target),true);
  f.grant.share=false;
  assert.equal(q.claim(),null);assert.equal(next.target.nativeQueue.state,'held');
  f.grant.share=true;
  f.data.nativeRegistrationDevices[deviceKey].account='different';
  assert.equal(q.ready(f.sessionId),false);
});

test('a stale sidecar poll leaves requests pending and consumes no budget, fresh admission saves only once',()=>{
  const f=fixture();
  const {target,offer}=f.post();offer();
  assert.equal(f.queue.claim(Date.now()-13000),null);
  assert.equal(target.nativeQueue.state,'pending');
  assert.equal(deliveryPolicy(f.engine).reserved,0);
  const records=[];
  f.engine.store.save=()=>records.push([deliveryPolicy(f.engine).reserved,target.nativeQueue.state]);
  const job=f.queue.claim(Date.now());
  assert.ok(job);
  assert.deepEqual(records,[[1,'submitting']]);
  assert.equal(f.queue.claim(Date.now()),null);
});

test('when the reservation cannot be persisted, retry only before handing any reference to the helper',()=>{
  const f=fixture();
  const {target,offer}=f.post();offer();
  f.engine.store.save=()=>{throw Error('save failed');};
  assert.throws(()=>f.queue.claim(),/save failed/);
  assert.equal(deliveryPolicy(f.engine).reserved,0);
  assert.equal(target.nativeQueue.state,'pending');
  f.engine.store.save=()=>{};
  assert.equal(f.queue.claim().requestId,target.requestId);
  assert.equal(f.queue.claim(),null);
});
