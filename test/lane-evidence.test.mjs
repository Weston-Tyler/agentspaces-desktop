import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync, randomUUID} from 'node:crypto';
import {mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Engine} from '../app/engine.mjs';
import {Store} from '../app/store.mjs';
import {messageReference} from '../app/agent-message.mjs';
import {readNativeInbox} from '../app/conversation-routing.mjs';
import {changeLaneProfile} from '../app/lane-profile.mjs';
import {SourceBindings} from '../app/source-bindings.mjs';
import {createAntigravityQueue, noteAntigravityFetch} from '../app/antigravity-queue.mjs';
import {runAntigravityHook, consumeAntigravityCall, recordAntigravityEnrollment, runAntigravityInbox} from '../app/antigravity-hook.mjs';
import {protectStateDirectory} from '../app/state-security.mjs';
import * as lanes from '../app/lane-status.mjs';

function fixture(t) {
  const root=mkdtempSync(join(realpathSync(tmpdir()),'as-lane-'));
  protectStateDirectory(root);
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  let now=Date.now();
  const engine=new Engine(new Store(root),{}, {clock:()=>now,nativeFactory(){throw Error('Native calls forbidden');}});
  engine.workspace.index={schema:1,fixture:false,profile:{id:'scope',active:true,account:'owner',hosts:['local'],
    providers:['antigravity','codex','claude','grok'],policy:'local-retrieval',roots:{},exclusions:{}},nodes:[],edges:[],sessions:[]};
  const sources=['antigravity','codex','grok','claude'].map(provider=>{
    const nativeThreadId=randomUUID();
    return {id:provider+'@local:'+nativeThreadId,nativeThreadId,provider,scopeId:'scope',account:'owner',host:'local',
      title:provider+' native title',topics:[],sourceVersion:'native-hook-v1',updatedAt:new Date(now).toISOString(),cwd:root};
  });
  engine.workspace.restore(sources);
  engine.workspace.index.sessions=sources;
  engine.workspace.save();
  const [a,b,c,d]=sources.map(s=>engine.connector(engine.issueConnector(s.id).token));
  const board={engine,receipts:{},view:()=>({items:[],coverage:{truncated:false}}),
    decisions:()=>({items:[],truncated:false}),artifacts:()=>({items:[],truncated:false})};
  const lane=(who=a,viewer=b)=>lanes.laneView(board,viewer).items.find(item=>item.sessionId===who.sessionId);
  const room=(members=[a,b])=>{
    const {id}=engine.discussions.create({title:'Shared',sessionIds:members.map(m=>m.sessionId)});
    return engine.discussions.group(id);
  };
  const tick=(ms=1)=>new Date(now+=ms).toISOString();
  const post=(room,sender,recipient,extra={})=>{
    const id=randomUUID(),requestId=createHash('sha256').update(room.id+id+recipient.sessionId).digest('hex');
    const target={sessionId:recipient.sessionId,status:'available-in-native-inbox',destination:'main',requestId};
    const m={id,at:tick(),text:'private message',source:engine.discussions.member(sender.sessionId),targets:[target],...extra};
    room.messages.push(m);
    return m;
  };
  t.after(()=>assert.equal(engine.modelCalls,0));
  return {root,engine,board,sources,a,b,c,d,lane,room,post,tick};
}

test('lane metadata is self-reported, searchable, durable, and isolated from native evidence',t=>{
  const f=fixture(t);
  assert.equal(f.lane().lastActivity,null);
  assert.equal(f.lane().catalogUpdatedAt,f.sources[0].updatedAt);
  const input={title:'Sea state',topics:['profiling','timing'],branch:'fix/wake',head:'d'.repeat(40)};
  const result=changeLaneProfile(f.engine,f.a,input);
  assert.equal(result.sessionId,f.a.sessionId);
  const row=f.lane();
  assert.equal(row.title,input.title);
  assert.deepEqual(row.topics,input.topics);
  assert.equal(row.branch,input.branch);
  assert.equal(row.head,input.head);
  assert.equal(row.revisionProvenance.kind,'source-reported-lane-profile');
  assert.equal(row.lastActivity,null);
  assert.equal(row.status,'unknown');
  assert.equal(f.sources[0].title,'antigravity native title');
  assert.equal(lanes.laneView(f.board,f.b,{query:'profiling state'}).total,1);
  const restarted = new Engine(new Store(f.root), {}, {clock:f.engine.clock});
  assert.equal(lanes.laneView({...f.board,engine:restarted},f.b,{query:'profiling'}).items[0].head,input.head);
  changeLaneProfile(f.engine,f.a,{title:null,topics:[],branch:'next'});
  assert.equal(f.lane().title,f.sources[0].title);
  assert.equal(f.lane().head,null);
  assert.equal(lanes.laneView(f.board,f.b,{query:'profiling'}).total,0);
  f.sources[0].project='another-project';
  assert.equal(f.lane().branch,null);
});

test('profile cannot change peers, attest execution, or outlive current sharing',t=>{
  const f=fixture(t);
  for(const payload of [{},{sessionId:f.b.sessionId,title:'Other'}, {status:'working'}, {title:'  '},{title:'line\nbreak'},
    {topics:['']},{topics:Array(13).fill('topic')},{head:'not-a-revision'},{branch:'branch\nname'}])
    assert.throws(()=>changeLaneProfile(f.engine,f.a,payload));
  assert.throws(()=>changeLaneProfile(f.engine,null,{title:'forged'}));
  changeLaneProfile(f.engine,f.a,{title:'Unique lane'});
  f.engine.grant(f.a.sessionId,{share:false});
  assert.throws(()=>changeLaneProfile(f.engine,f.a,{title:'revoked'}));
  assert.equal(f.lane(),undefined);
  assert.equal(lanes.laneView(f.board,f.b,{query:'Unique lane'}).total,0);
});

test('profile and work revision pairs use independent evidence times, including title-only edits',t=>{
  const f=fixture(t);
  changeLaneProfile(f.engine,f.a,{title:'My lane',branch:'early',head:'1234567'});
  const result={entryId:'rev',hash:'abc',value:{actor:f.a.sessionId,at:f.tick(),branch:'work',head:'abc1234'}};
  f.board.view=()=>({items:[{entryId:'work',results:[result]}],coverage:{truncated:false}});
  f.tick();
  changeLaneProfile(f.engine,f.a,{title:'Renamed lane'});
  assert.equal(f.lane().branch,'work');
  assert.equal(f.lane().head,'abc1234');
  assert.equal(f.lane().revisionProvenance.entryId,result.entryId);
  changeLaneProfile(f.engine,f.a,{branch:'later'});
  assert.equal(f.lane().branch,'later');
  assert.equal(f.lane().head,null);
  assert.equal(f.lane().status,'unknown');
  changeLaneProfile(f.engine,f.a,{branch:null,head:null});
  assert.equal(f.lane().branch,'work');
  assert.throws(()=>changeLaneProfile(f.engine,{...f.b,account:'other'},{title:'forged'}));
});

test('visible inbox counts exact fetches separately from native acceptance, catalog refresh and work',t=>{
  const f=fixture(t), shared=f.room(), separate=f.room([f.a,f.c]);
  const sent=f.post(shared,f.b,f.a), ref=messageReference(shared,sent);
  const q=sent.targets[0].nativeQueue={state:'accepted',at:f.engine.clock(),digest:ref.sha256};
  const other=f.post(separate,f.c,f.a);
  other.targets[0].nativeQueue={state:'uncertain',at:f.engine.clock(),digest:messageReference(separate,other).sha256};
  assert.equal(f.lane().unreadInboxCount,1);
  assert.equal(f.lane(f.a,f.a).unreadInboxCount,2);
  assert.equal(f.lane().lastWake.messageId,sent.id);
  assert.equal(f.lane().lastWake.accepted,true);
  assert.equal(f.lane().lastWake.acceptedAt,new Date(q.at).toISOString());
  assert.equal(f.lane(f.a,f.a).lastWake.accepted,null);
  assert.equal(f.lane().status,'unknown');
  assert.equal(f.lane().lastActivity,null);
  assert.equal(f.lane().lastTurnStartedAt,null);
  assert.equal(f.lane().lastTurnEndedAt,null);
  assert(!JSON.stringify(f.lane()).includes('private message'));
  q.exactFetch=true;
  assert.equal(f.lane().unreadInboxCount,0);
  assert.equal(f.lane().lastWake.accepted,true);
  const own=f.post(shared,f.a,f.b);
  const reply=f.post(shared,f.b,f.a,{targets:[],replyTo:own.id});
  const exact=messageReference(shared,reply);
  assert.equal(f.lane().unreadInboxCount,1);
  lanes.noteLaneInboxFetch(f.engine,f.b,exact);
  lanes.noteLaneInboxFetch(f.engine,f.a,{...exact,sha256:'a'.repeat(64)});
  assert.equal(f.lane().unreadInboxCount,1);
  lanes.noteLaneInboxFetch(f.engine,f.a,exact);
  assert.equal(f.lane().unreadInboxCount,0);
  assert.equal(readNativeInbox(f.engine,f.a).items.find(item=>item.messageId===reply.id).exactFetch,true);
  f.engine.grant(f.c.sessionId,{share:false});
  assert.equal(f.lane(f.a,f.a).lastWake.messageId,sent.id);
  assert.equal(f.lane(f.a,f.a).unreadInboxCount,0);
  assert.equal(f.lane(f.b).unreadInboxCount,null);
});

test('Grok fetch markers are scoped to exact recipient and current message hash, even beyond preview bounds',t=>{
  const f=fixture(t),room=f.room([f.a,f.b,f.c]);
  const messages=Array.from({length:28},()=>f.post(room,f.a,f.c));
  assert.equal(readNativeInbox(f.engine,f.c,{limit:25}).truncated,true);
  assert.equal(f.lane(f.c).unreadInboxCount,28);
  const exact=messageReference(room,messages[0]);
  lanes.noteLaneInboxFetch(f.engine,f.a,exact);
  assert.equal(f.lane(f.c).unreadInboxCount,28);
  lanes.noteLaneInboxFetch(f.engine,f.c,exact);
  assert.equal(f.lane(f.c).unreadInboxCount,27);
  messages[0].text='changed';
  assert.equal(f.lane(f.c).unreadInboxCount,28);
  assert.equal(f.lane(f.c).lastWake,null);
});

test('Codex and Claude wake evidence uses only attributable transport receipts in visible rooms',t=>{
  const f=fixture(t),room=f.room([f.a,f.b,f.d]);
  const request=f.post(room,f.a,f.b),target=request.targets[0];
  target.status='queued-awaiting-reply';
  const receipt={clientId:target.requestId,nativeThreadId:f.sources[1].nativeThreadId,host:'local',
    deliveryMode:'queue',status:'completed',nativeTurnId:randomUUID(),acceptedAt:f.tick(),
    turnStartedAt:f.tick(),turnEndedAt:f.tick()};
  f.engine.store.data.codexDiscussionNativeReceipts={[target.requestId]:receipt};
  assert.equal(f.lane(f.b).lastWake.acceptedAt,receipt.acceptedAt);
  assert.equal(f.lane(f.b).lastTurnStartedAt,receipt.turnStartedAt);
  assert.equal(f.lane(f.b).lastTurnEndedAt,receipt.turnEndedAt);
  receipt.nativeThreadId=randomUUID();
  assert.equal(f.lane(f.b).lastTurnStartedAt,null);
  assert.equal(f.lane(f.b).lastWake.accepted,null);
  const second=f.post(room,f.a,f.d),channelTarget=second.targets[0];
  channelTarget.status='delivered-to-native-transport';
  const ack={requestId:channelTarget.requestId,nativeThreadId:f.sources[3].nativeThreadId,sessionId:f.d.sessionId,
    discussionId:room.id,messageId:second.id,acceptedAt:f.tick(),status:channelTarget.status};
  f.engine.store.data.channelReceipts={[ack.requestId]:ack};
  assert.equal(f.lane(f.d).lastWake.acceptedAt,ack.acceptedAt);
  assert.equal(f.lane(f.d).lastTurnStartedAt,null);
});

test('signed Antigravity first invocation and stop evidence survive throttling, reject replays, never inject at stop', {skip:!['linux','win32'].includes(process.platform)},async t=>{
  const f=fixture(t), address='http://127.0.0.1:43127';
  const bindings=new SourceBindings(f.engine,{root:f.root,address});
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const device=bindings.issueAntigravityDevice({host:'local',hookKey:publicKey.export({format:'der',type:'spki'}).toString('base64')});
  const nativeExecutable=join(f.root,process.platform==='win32'?'language_server.exe':'language_server');
  const configPath=join(f.root,'device.json');
  writeFileSync(configPath,JSON.stringify({...device,address,authority:new URL(address).host,schemaVersion:1,nativeExecutable}),{mode:0o600});
  writeFileSync(join(f.root,'hook-key.pem'),privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600});
  const event={conversationId:f.sources[0].nativeThreadId,cwd:f.root,lastUserInput:'do not share'};
  const options={configPath,ancestors:()=>[nativeExecutable]};
  const initial=runAntigravityHook({...event,hookEventName:'PreToolUse',toolCall:{name:'mcp_agentspaces-participant_list_agent_lanes',id:randomUUID(),args:{}}},options);
  const scoped=consumeAntigravityCall(configPath,'list_agent_lanes',initial.overwrite);
  const registered=await bindings.register(device.token,{nativeThreadId:event.conversationId,workingCwd:f.root,sourceProof:scoped.sourceProof});
  assert.equal(recordAntigravityEnrollment(configPath,event.conversationId),true);
  const connector=f.engine.connector(registered.token);
  const queue=createAntigravityQueue(f.engine,{host:'local',threads:[event.conversationId],enabledAt:f.engine.clock()});
  const room=f.room();
  f.engine.discussions.setPolicy({id:room.id,agentInitiation:true});
  const message=f.post(room,f.b,f.a,{destination:'main'});
  assert.equal(queue.offer(room,message,message.targets[0]),true);
  assert.equal(f.lane().lastWake.status,'pending');
  assert.equal(f.lane().lastWake.accepted,null);
  const job=queue.claim();
  assert.equal(job.messageId,message.id);
  const accepted=f.tick();
  assert.equal(queue.ack(job.requestId,'accepted'),true);
  assert.equal(f.lane().lastWake.acceptedAt,accepted);
  assert.equal(f.lane().unreadInboxCount,1);
  assert.equal(f.lane().status,'unknown');
  assert.equal(f.lane().lastTurnStartedAt,null);
  const proofs=[];
  let tamper=false;
  let reads=0;
  const requestImpl=async (_,path,body)=>{
    if(path==='/api/native/register'){
      assert.equal(body.existingOnly,true);
      assert(!JSON.stringify(body).includes(event.lastUserInput));
      proofs.push(body);
      if(tamper){
        const forged={...body,sourceProof:{...body.sourceProof,turn:'idle'}};
        await assert.rejects(bindings.register(device.token,forged),{code:'antigravity_native_session_required'});
        await assert.rejects(bindings.register(device.token,{...body,existingOnly:false}),{code:'antigravity_native_session_required'});
      }
      return {participantConfig:(await bindings.register(device.token,body)).config};
    }
    reads++;
    return {items:[]};
  };
  const run=async (hookEventName,extra={},turnStatus=true)=>runAntigravityInbox({...event,hookEventName,...extra},
    {...options,requestImpl,turnStatus,now:f.engine.clock()});
  const start=f.tick(20);
  tamper=true;
  await run('PreInvocation',{invocationNum:0});
  tamper=false;
  assert.equal(proofs[0].sourceProof.turn,'started');
  assert.equal(f.lane().lastTurnStartedAt,start);
  assert.equal(f.lane().status,'working');
  assert.equal(f.lane().unreadInboxCount,1);
  const exact=f.engine.discussions.readPage({id:room.id,messageId:job.messageId,sha256:job.sha256},connector);
  noteAntigravityFetch(f.engine,connector,exact.reference);
  assert.equal(f.lane().unreadInboxCount,0);
  assert.equal(f.lane().lastWake.acceptedAt,accepted);
  assert.equal(f.lane().lastTurnEndedAt,null);
  f.tick();
  await run('Stop',{fullyIdle:true},false);
  await run('PreInvocation',{invocationNum:0},false);
  assert.equal(proofs.length,1);
  await run('PreInvocation',{invocationNum:1});
  assert.equal(f.lane().lastTurnStartedAt,start);
  const end=f.tick();
  assert.deepEqual(await run('Stop',{fullyIdle:true}),{});
  assert.equal(f.lane().lastTurnEndedAt,end);
  assert.equal(f.lane().status,'idle');
  assert.equal(f.lane().lastActivity.at,end);
  assert.equal(reads,1);
  await assert.rejects(bindings.register(device.token,proofs.at(-1)));
  const next=f.tick();
  await run('PreInvocation',{invocationNum:0});
  assert.equal(f.lane().lastTurnStartedAt,next);
  assert.equal(f.lane().lastTurnEndedAt,end);
  assert.equal(reads,1);
  f.tick();
  await run('Stop',{fullyIdle:false});
  assert.notEqual(f.lane().status,'idle');
  f.tick(61000);
  assert.equal(f.lane().status,'unknown');
  assert.equal(f.lane().lastTurnStartedAt,next);
  const restarted = new Engine(new Store(f.root), {}, {clock:f.engine.clock});
  const restored=lanes.laneView({...f.board,engine:restarted},f.b,{provider:'antigravity'}).items[0];
  assert.equal(restored.lastTurnStartedAt,next);
  assert.equal(restored.lastWake.acceptedAt,accepted);
  assert.equal(restored.unreadInboxCount,0);
  const [binding]=Object.values(f.engine.store.data.nativeSourceBindings);
  delete f.engine.store.data.connectors[binding.connectorKey];
  assert.equal(f.lane().lastTurnStartedAt,null);
  assert.equal(f.lane().lastTurnEndedAt,null);
});
