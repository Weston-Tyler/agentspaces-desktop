import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Engine} from '../app/engine.mjs';
import {FabricAdapter} from '../app/fabric.mjs';
import {Store} from '../app/store.mjs';
import {CodexDiscussionHub} from '../app/codex-discussions.mjs';
import {messageDelivery, routeConversation} from '../app/conversation-routing.mjs';
import {deliveryState} from '../app/delivery-review.mjs';
import {deliveryIntent} from '../app/agent-message.mjs';
import {admitPeerWake, changeDeliveryPolicy, deliveryPolicy} from '../app/delivery-policy.mjs';

function setup(t,{native=false}={}) {
  const root = mkdtempSync(join(tmpdir(),'as-quiet-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  let now = Date.parse('2026-01-01T23:55:00Z'), serial = 0;
  const engine = new Engine(new Store(root), new FabricAdapter({stateRoot:root}), {clock:()=>now});
  engine.loadSample();
  const sender = engine.session('sample-claude-new'), receiver = engine.session('sample-codex-old');
  if (native) {
    engine.mode='workspace-connected';
    Object.assign(receiver,{fixture:false,nativeThreadId:'11111111-2222-4333-8444-555555555555',host:'remote',cwd:'/tmp/quiet-fixture'});
    engine.store.data.projects[receiver.project].fixture=false;
    engine.store.data.projects[receiver.project].targets={'remote:codex':{path:receiver.cwd,host:'remote',provider:'codex'}};
    engine.store.data.desktopPreferences={allowNativeFullAccess:true};
  }
  for (const s of [sender,receiver]) engine.grant(s.id,{enrolled:true,content:true,retrieve:true,share:true});
  const id = engine.discussions.create({title:'Synthetic quiet room',sessionIds:[sender.id,receiver.id],agentInitiation:true}).id;
  engine.discussions.setPolicy({id,destination:'main'});
  const group = engine.discussions.group(id);
  const sent = [];
  const transport = {codexAgents:{},channels:{isConnected:()=>true,async deliver(args){
    sent.push(args);
    return {status:'delivered-to-native-transport'};
  }}};
  const post = (text,from=sender) => {
    const deliveryId = 'test-quiet-delivery-'+(++serial);
    if (from) engine.discussions.contribute({id,text,nativeTurnId:'synthetic',deliveryId},{sessionId:from.id});
    else engine.discussions.post({id,text,targets:[receiver.id],deliveryId});
    return group.messages.find(m=>m.deliveryId===deliveryId);
  };
  const send = async m => {await routeConversation(engine,transport,group,m);return m.targets[0];};
  return {engine,root,sender,receiver,post,send,transport,sent,advance:minutes=>{now+=minutes*60000;}};
}

const active={enabled:true,dailyLimit:150,perThreadLimit:30,cooldownMinutes:1,digestBroadcasts:true};
const highVolume={...active,dailyLimit:500,perThreadLimit:100,cooldownMinutes:0};
const legacy={enabled:false,dailyLimit:24,perThreadLimit:4,cooldownMinutes:10,digestBroadcasts:true};

function checkProfile(policy,name,expected){
  assert.equal(policy.profile,name);
  for(const [key,value] of Object.entries(expected))assert.equal(policy[key],value,key);
}

test('Active defaults apply to the first peer notification and never steer or wake broadcasts',async t=>{
  const f=setup(t);
  const policy=deliveryPolicy(f.engine);
  checkProfile(policy,'active',active);
  assert.deepEqual(policy.profiles,{active,'high-volume':highVolume});
  assert.equal(f.engine.store.data.deliveryPolicy,undefined,'reading the default must not write preferences');
  const msg=f.post('@codex1 First question');
  assert.equal(deliveryIntent(msg,await f.send(msg)),'queue');
  assert.equal((await f.send(f.post('@codex1 Too soon'))).reasonCode,'quiet_cooldown');
  assert.equal((await f.send(f.post('@all Report'))).reasonCode,'quiet_broadcast');
  f.advance(1);
  await f.send(f.post('@codex1 Next question'));
  assert.equal(f.sent.length,2);
  assert.equal(deliveryPolicy(f.engine).remaining,148);
  assert.deepEqual(f.engine.store.data.deliveryPolicy.settings,active);
  assert.equal(f.engine.modelCalls,0);
});

test('prior explicit choices, including disabled and partial settings, survive reload',async t=>{
  const f=setup(t);
  for(const settings of [{enabled:false},{enabled:true},{...legacy,enabled:true},{...legacy,dailyLimit:0,digestBroadcasts:false}]){
    f.engine.store.data.deliveryPolicy={settings};
    f.engine.store.save();
    const old={store:new Store(f.root),clock:f.engine.clock};
    checkProfile(deliveryPolicy(old),'custom',{...legacy,...settings});
    assert.deepEqual(old.store.data.deliveryPolicy,{settings});
  }
  const msg=f.post('@codex1 Hello');
  assert.equal(deliveryIntent(msg,await f.send(msg)),'steer');
  assert.equal(deliveryPolicy(f.engine).reserved,0);
  changeDeliveryPolicy(f.engine,{enabled:true,dailyLimit:2});
  assert.equal(changeDeliveryPolicy(f.engine,{cooldownMinutes:0}).dailyLimit,2);
  assert.equal(deliveryPolicy(f.engine).enabled,true);
});

test('profile selection rejects unknown names, mixed requests and malformed limits atomically',t=>{
  const f=setup(t);
  const before=deliveryPolicy(f.engine);
  for(const input of [null,{},[],{enabled:1},{reserved:0},{perThreadLimit:-1},{perThreadLimit:101},
    {dailyLimit:501},{dailyLimit:0.5},{cooldownMinutes:1441},{digestBroadcasts:'false'},
    {profile:null},{profile:'custom'},{profile:'unknown'},{profile:'constructor'},{profile:'__proto__'},
    {profile:['active']},{profile:'active',enabled:true},{dailyLimit:500,profile:'high-volume'}])
    assert.throws(()=>changeDeliveryPolicy(f.engine,input));
  assert.deepEqual(deliveryPolicy(f.engine),before);
  assert.equal(f.engine.store.data.deliveryPolicy,undefined);
});

test('switching profiles retains holds, grants and reservations, with no automatic replay',async t=>{
  const f=setup(t),grants=structuredClone(f.engine.store.data.grants);
  await f.send(f.post('@codex1 First'));
  const pending=f.post('@codex1 Held');
  assert.equal((await f.send(pending)).reasonCode,'quiet_cooldown');
  const high=changeDeliveryPolicy(f.engine,{profile:'high-volume'});
  checkProfile(high,'high-volume',highVolume);
  assert.equal(high.reserved,1);
  assert.equal(high.remaining,499);
  assert.equal(high.suppressed,1);
  assert.deepEqual(deliveryPolicy({store:new Store(f.root),clock:f.engine.clock}),high);
  await f.send(pending);
  assert.equal(f.sent.length,1);
  assert.equal((await f.send(f.post('@codex1 First'))).reasonCode,'quiet_duplicate');
  assert.equal((await f.send(f.post('@all News'))).reasonCode,'quiet_broadcast');
  const immediate=f.post('@codex1 Different');
  assert.equal(deliveryIntent(immediate,await f.send(immediate)),'queue');
  assert.equal(f.sent.length,2);
  checkProfile(changeDeliveryPolicy(f.engine,{enabled:false}),'custom',{...highVolume,enabled:false});
  checkProfile(changeDeliveryPolicy(f.engine,{enabled:true}),'high-volume',highVolume);
  checkProfile(changeDeliveryPolicy(f.engine,{dailyLimit:0}),'custom',{...highVolume,dailyLimit:0});
  assert.equal(deliveryPolicy(f.engine).remaining,0);
  const normal=changeDeliveryPolicy(f.engine,{profile:'active'});
  checkProfile(normal,'active',active);
  assert.equal(normal.remaining,148);
  assert.equal((await f.send(f.post('@codex1 Wait'))).reasonCode,'quiet_cooldown');
  assert.equal(f.sent.length,2);
  assert.deepEqual(f.engine.store.data.grants,grants);
});

for(const [profile,settings] of [['active',active],['high-volume',highVolume]]){
  test(profile+' enforces exact recipient and shared daily ceilings',()=>{
    let minute=0,sequence=0;
    const engine={clock:()=>Date.UTC(2026,0,1,0,minute),store:{data:{},save(){}}};
    changeDeliveryPolicy(engine,{profile});
    const send=sessionId=>{
      const requestId=String(++sequence);
      const target={destination:'main',requestId,sessionId};
      const msg={source:{sessionId:'sender'},text:requestId,targets:[target]};
      return admitPeerWake(engine,msg,target)?target.quietQueueOnly:target.reasonCode;
    };
    for(let i=0;i<settings.dailyLimit;i++){
      assert.equal(send('receiver-'+Math.floor(i/settings.perThreadLimit)),true);
      minute++;
      if(i===settings.perThreadLimit-1)assert.equal(send('receiver-0'),'quiet_thread_limit');
    }
    assert.equal(send('another'),'quiet_daily_limit');
    assert.equal(deliveryPolicy(engine).reserved,settings.dailyLimit);
    assert.equal(deliveryPolicy(engine).remaining,0);
  });
}

test('durable reservations and holds survive repeated requests, restarts, toggles and midnight',async t=>{
  const f=setup(t);
  changeDeliveryPolicy(f.engine,{enabled:true,dailyLimit:6,perThreadLimit:2,cooldownMinutes:10});
  const msg=f.post('@codex1 Private message');
  const first=await f.send(msg);
  assert.equal(deliveryIntent(msg,first),'queue');
  await f.send(msg);
  assert.equal(f.sent.length,1);
  const duplicate=f.post('@codex1 Private message');
  const held=await f.send(duplicate);
  assert.equal(held.reasonCode,'quiet_duplicate');
  assert.equal(deliveryState(held),'digest');
  assert.equal(messageDelivery(duplicate).notificationStatus,'held-for-digest');
  assert.match(messageDelivery(duplicate).warning,/no native wake/i);
  const stats=deliveryPolicy(f.engine);
  assert.equal(stats.reserved,1);
  assert.equal(stats.remaining,5);
  assert.deepEqual(stats.reasons,{quiet_duplicate:1});
  const fresh={store:new Store(f.root),clock:f.engine.clock};
  assert.deepEqual(deliveryPolicy(fresh),stats);
  assert.doesNotMatch(JSON.stringify(fresh.store.data.deliveryPolicy),/Private message|sample-codex|sample-claude/);
  changeDeliveryPolicy(f.engine,{enabled:false});
  await f.send(duplicate);
  changeDeliveryPolicy(f.engine,{enabled:true});
  assert.deepEqual(deliveryPolicy(f.engine),stats);
  f.advance(6);
  assert.equal(deliveryPolicy(f.engine).reserved,0);
  assert.equal(deliveryPolicy(f.engine).suppressed,0);
  assert.equal((await f.send(f.post('@codex1 Another message'))).reasonCode,'quiet_cooldown');
  f.advance(4);
  await f.send(f.post('@codex1 Another message'));
  assert.equal(f.sent.length,2);
  assert.equal(deliveryPolicy(f.engine).reserved,1);
  assert.equal(f.engine.modelCalls,0);
});

test('one cap follows a recipient across senders, another limits the whole companion',async t=>{
  const f=setup(t);
  changeDeliveryPolicy(f.engine,{enabled:true,dailyLimit:2,perThreadLimit:1,cooldownMinutes:0});
  await Promise.all([f.send(f.post('@codex1 A')),f.send(f.post('@codex1 B'))]);
  assert.equal(f.sent.length,1);
  await f.send(f.post('@claude1 Next',f.receiver));
  assert.equal(f.sent.length,2);
  assert.equal((await f.send(f.post('@codex1 Last'))).reasonCode,'quiet_daily_limit');
  const stats=deliveryPolicy(f.engine);
  assert.deepEqual(stats.reasons,{quiet_thread_limit:1,quiet_daily_limit:1});
  assert.equal(stats.remaining,0);
  assert.equal(stats.suppressed,2);
});

test('quiet broadcasts include a one-recipient batch and human instructions bypass a zero allowance',async t=>{
  const f=setup(t);
  changeDeliveryPolicy(f.engine,{enabled:true,dailyLimit:0});
  assert.equal((await f.send(f.post('@all Update'))).reasonCode,'quiet_broadcast');
  const batch=f.post('@codex1 Last batch');
  batch.deliveryClass='work-request';
  batch.audienceBroadcast=true;
  assert.equal((await f.send(batch)).reasonCode,'quiet_broadcast');
  assert.equal((await f.send(f.post('@codex1 Hello'))).reasonCode,'quiet_daily_limit');
  await f.send(f.post('Owner post',null));
  for (const kind of ['continuation','nativeOwnerDecision']) {
    const msg=f.post('@codex1 Owner '+kind);msg[kind]={};
    await f.send(msg);
  }
  assert.equal(f.sent.length,3);
  assert.equal(deliveryPolicy(f.engine).reserved,0);
  changeDeliveryPolicy(f.engine,{enabled:true,dailyLimit:1,digestBroadcasts:false});
  await f.send(f.post('@all Ask'));
  assert.equal(f.sent.length,4);
  assert.equal(deliveryPolicy(f.engine).reserved,1);
});

test('no wake reserved for missing transports, unavailable side routes or revoked grants',async t=>{
  const f=setup(t);
  changeDeliveryPolicy(f.engine,{enabled:true});
  f.transport.channels.isConnected=()=>false;
  assert.match((await f.send(f.post('@codex1 No transport'))).status,/transport unavailable/);
  f.sender.fixture=false;
  const side=f.post('@claude1 Read this',f.receiver);
  side.destination='side';
  assert.equal((await f.send(side)).status,'side-chat-unavailable');
  const revoked=f.post('@codex1 Lost access');
  f.engine.grant(f.receiver.id,{enrolled:true,content:true,retrieve:true,share:false});
  await f.send(revoked);
  assert.equal(deliveryPolicy(f.engine).reserved,0);
  assert.equal(f.sent.length,0);
});

for (const mode of ['queue','no-queue','not-loaded']) test('quiet main Codex delivery uses an already loaded queue only / '+mode,async t=>{
  const f=setup(t,{native:true});
  const calls=[];
  const hub=new CodexDiscussionHub(f.engine,{adapterFactory:()=>({
    open:async()=>{},close(){},
    bindLoadedThread:async()=>{calls.push('loaded');if(mode==='not-loaded')throw Object.assign(Error('absent'),{code:'native_loaded_target_not_available'});},
    bindExistingThread:async()=>{calls.push('resume');},
    steer:async()=>{calls.push('steer');return {supported:true};},
    answer:async()=>{calls.push('answer');},
    ...(mode!=='no-queue'?{async queueMessage(args){
      assert.equal(new Store(f.root).data.deliveryPolicy.reservations.length,1);
      await args.dispatchFence();
      calls.push('queue');
    }}:{})
  })});
  f.transport.codexAgents=hub;
  changeDeliveryPolicy(f.engine,{enabled:true});
  const target=await f.send(f.post('@codex1 A short question'));
  const effect=await hub.wait(target.requestId);
  assert.deepEqual(calls,mode==='queue'?['loaded','queue']:['loaded']);
  assert.equal(effect.status,mode==='queue'?'queued-awaiting-reply':'native-agent-unavailable');
  if(mode==='no-queue')assert.equal(effect.reasonCode,'native_queue_required');
  if(mode==='not-loaded')assert.equal(effect.undispatched,true);
});

test('a failed preference save cannot lift a daily block in memory',async t=>{
  const f=setup(t);
  changeDeliveryPolicy(f.engine,{enabled:true,dailyLimit:0});
  const save=f.engine.store.save;
  f.engine.store.save=()=>{throw Error('Not saved')};
  assert.throws(()=>changeDeliveryPolicy(f.engine,{enabled:false}));
  assert.throws(()=>changeDeliveryPolicy(f.engine,{profile:'high-volume'}));
  f.engine.store.save=save;
  assert.equal(deliveryPolicy(f.engine).enabled,true);
  assert.equal((await f.send(f.post('@codex1 This stays in the room'))).reasonCode,'quiet_daily_limit');
  assert.equal(f.sent.length,0);
});
