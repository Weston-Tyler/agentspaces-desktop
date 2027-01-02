// The room owns the single inbox item. Store only a wake receipt on its
// existing target. The native sidecar sees an exact reference and no peer text.
import {createHash, timingSafeEqual} from 'node:crypto';
import {createServer} from 'node:net';
import {chmodSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, closeSync, unlinkSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {messageReference,conversationDestination} from './agent-message.mjs';
import {admitPeerWake} from './delivery-policy.mjs';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const digest=/^[a-f0-9]{64}$/;
const hash=text=>createHash('sha256').update(text).digest('hex');
const ttl=24*60*60*1000;
const heartbeat=16000;
function validThreads(threads,automatic){
  return Array.isArray(threads)&&(threads.length>=1||automatic)&&threads.length<=100&&
    threads.every(t=>typeof t==='string'&&uuid.test(t))&&new Set(threads).size===threads.length;
}

// A completed, scoped exact response is evidence that Desktop served the
// message to its recipient's connector. It does not attest to a model turn.
// The regular inbox hook may prompt a read before the sidecar polls or while the
// wake is held. Never release another notice for that same fetched target.
export function noteAntigravityFetch(engine, binding, reference) {
  const {store}=engine;
  if(!binding?.sessionId?.startsWith('antigravity@') || !reference || store.batching)return;
  const group=store.data.discussions.find(g=>g.id===reference.id);
  const message=group?.messages.find(m=>m.id===reference.messageId);
  if(message?.targets?.length!==1)return;
  const [target]=message.targets, q=target.nativeQueue;
  if(!q || q.exactFetch || target.sessionId!==binding.sessionId ||
      target.status!=='available-in-native-inbox' || q.digest!==reference.sha256 ||
      target.requestId!==hash(group.id+message.id+binding.sessionId) ||
      messageReference(group,message).sha256!==reference.sha256)return;
  // Do not disturb a submission in flight, overwrite a native acknowledgement
  // or reclaim an existing reservation, including a one-time owner exception.
  q.exactFetch=true;
  if(q.state==='pending'||q.state==='held'){
    q.state='fetched';
    delete q.reason;
    delete q.retryAt;
  }
  // Keep the in-memory guard on a save failure. Never fail a completed read
  // or let a storage error in the HTTP finish handler take down the service.
  store.save();
}

export function createAntigravityQueue(engine,{threads,host,enabledAt,newChats}){
  if(newChats!==undefined&&(!newChats||Object.keys(newChats).length!==2||
      typeof newChats.deviceKey!=='string'||!digest.test(newChats.deviceKey)||
      !Number.isSafeInteger(newChats.since)||newChats.since<=0||newChats.since<enabledAt))
    throw Error('Invalid new chat policy');
  if(!validThreads(threads,!!newChats)||!host||!Number.isSafeInteger(enabledAt)||enabledAt<0)
    throw Error('Invalid native queue selection');
  const approved=new Set(threads), pending=new Map(), active=new Map();
  const {store}=engine,now=()=>engine.clock();
  let lastPoll=null;
  // Only a verified SessionStart from the expressly paired Hub can add a
  // recipient. Discovery timestamps and tool calls never opt old chats in.
  function acceptsNewChat(deviceKey,startedAt){
    if(!newChats||deviceKey!==newChats.deviceKey||!Number.isSafeInteger(startedAt)||
      startedAt<newChats.since||startedAt>now())return false;
    const device=store.data.nativeRegistrationDevices?.[deviceKey];
    return device?.role==='native-registration-only'&&device.provider==='antigravity'&&device.host===host;
  }
  function recipient(sessionId){
    try {
      const s=engine.session(sessionId);
      if(!s||s.fixture||s.provider!=='antigravity'||s.host!==host||
        s.id!=='antigravity@'+host+':'+s.nativeThreadId)return;
      const grant=engine.permissions(s);
      if(!grant?.enrolled||!grant.content||!grant.retrieve||!grant.share)return;
      const record=store.data.nativeSourceBindings?.[hash(JSON.stringify([host,s.provider,s.nativeThreadId]))];
      const identity=record?.identity,connector=store.data.connectors?.[record?.connectorKey];
      if(!identity||!connector||identity.nativeThreadId!==s.nativeThreadId||
        identity.host!==host||identity.provider!==s.provider)return;
      for(const key of ['sessionId','project','account','scopeId']){
        if(identity[key]!==connector[key]||identity[key]!== (key==='sessionId'?s.id:s[key]))return;
      }
      if(engine.workspace?.sessionAllowed&&!engine.workspace.sessionAllowed(s))return;
      if(approved.has(s.nativeThreadId))return s;
      const enrollment=record.hubEnrollment;
      if(!enrollment||!acceptsNewChat(enrollment.deviceKey,enrollment.at))return;
      const device=store.data.nativeRegistrationDevices[enrollment.deviceKey];
      if(device.scopeId!==identity.scopeId||device.account!==identity.account)return;
      return {...s,enrolledAt:enrollment.at};
    }catch{return;}
  }
  function eligible(group,message,target){
    try{
      const at=Date.parse(message.at), sid=target.sessionId;
      if(!group||!uuid.test(group.id)||!uuid.test(message.id)||!Number.isFinite(at)||
         at<enabledAt||at>now()||now()-at>=ttl||!store.data.discussions.includes(group)||
         !group.messages.includes(message)||message.targets?.length!==1||message.targets[0]!==target||
         message.synthetic||message.nativeSideReply||message.nativeOwnerDecision||message.businessNotice||
         message.continuation||message.audienceBroadcast||message.deliveryClass==='broadcast'||
         message.routing?.status==='target-budget-exhausted'||
         message.wire?.metadata?.agentSelection||target.implicitSubscription||target.destination!=='main'||
         conversationDestination(group,message)!=='main'||target.status!=='available-in-native-inbox'||
         message.source?.sessionId===sid||/(?:^|\s)@(?:all\b|topic\(|recent\()/i.test(message.text)||
         target.requestId!==hash(group.id+message.id+sid))return;
      const s=recipient(sid);
      if(!s||at<s.enrolledAt||!group.members.some(m=>m.sessionId===sid&&engine.discussions.allowed(m)))return;
      if(!engine.discussions.context(group.id,{sessionId:sid})?.available)return;
      const policy=engine.discussions.policy(group);
      let item=message,depth=0;
      for(;;){
        if(item.synthetic||depth>policy.maxForwardHops||depth>100)return;
        if(item.source){
          if(!engine.discussions.allowed(item.source))return;
          if(!engine.discussions.context(group.id,{sessionId:item.source.sessionId})?.available)return;
        }
        if(!item.replyTo)break;
        item=group.messages.find(m=>m.id===item.replyTo);
        if(!item)return;
        depth++;
      }
      if(item.source&&(!policy.agentInitiation||group.messages.indexOf(message)<(group.policy?.agentInitiationFromMessage??0)))return;
      if(group.messages.some(m=>!m.synthetic&&m.replyTo===message.id&&m.source?.sessionId===sid))return;
      return s;
    }catch{return;}
  }
  // Recover only items explicitly scheduled before a restart. A submitted
  // item with no acknowledgement may have reached Google. Never replay it.
  for(const group of store.data.discussions??[]){
    for(const message of group.messages??[]){
      const target=message.targets?.[0];
      if(target?.nativeQueue?.state==='pending'&&target.nativeQueue.enabledAt===enabledAt)
        pending.set(target.requestId,{group,message,target});
    }
  }
  function offer(group,message,target){
    if(target.nativeQueue||!eligible(group,message,target))return false;
    target.nativeQueue={state:'pending',enabledAt,at:now(),digest:messageReference(group,message).sha256};
    pending.set(target.requestId,{group,message,target});
    return true; // The router saves it in the same write as inbox delivery.
  }
  function allowHeld(group,message,target){
    const q=target.nativeQueue;
    if(!eligible(group,message,target)||q?.state!=='held'||q.enabledAt!==enabledAt||
        q.digest!==messageReference(group,message).sha256||lastPoll===null||lastPoll>now()||now()-lastPoll>heartbeat)
      throw Error('Antigravity notification route unavailable. Check the connection before approving.');
    admitPeerWake(engine,message,target,{ownerOnce:true});
    pending.set(target.requestId,{group,message,target});
  }
  function expireSubmissions(){
    for(const [id,t] of active){
      if(now()-t.nativeQueue.at>30000){
        t.nativeQueue.state='uncertain';
        active.delete(id);store.save();
      }
    }
  }
  function claim(requestedAt=Date.now()){
    // Companion writes can keep the event loop busy. Never allocate work
    // to an expired poll. Leave a margin for the durable reservation.
    const late=()=>!Number.isSafeInteger(requestedAt)||requestedAt>Date.now()||Date.now()-requestedAt>12000;
    if(late())return null;
    lastPoll=now();
    if(store.batching||engine.dispatchAllowed?.()===false)return null;
    expireSubmissions();
    for(const [requestId,entry] of pending){
      if(late())return null;
      const {group,message,target}=entry;
      const q=target.nativeQueue;
      if(q?.state!=='pending'||q.enabledAt!==enabledAt){pending.delete(requestId);continue;}
      // Keep the original inbox item and queue position across polls. A
      // cooldown never blocks another recipient or creates a reservation.
      if(q.retryAt>now() && q.retryAt<Date.parse(message.at)+ttl)continue;
      const source=eligible(group,message,target);
      if(!source||q.digest!==messageReference(group,message).sha256||requestId!==target.requestId){
        pending.delete(requestId);
        delete q.retryAt;
        q.state='held';q.reason='scope-or-message-changed';store.save();continue;
      }
      const check={...target};
      // Persist the reservation and the in-flight state in a single save.
      // No reference has left this process if that save fails.
      if(late())return null;
      const previous={...q};
      delete q.retryAt;
      q.state='submitting';q.at=now();
      let admitted;
      try{
        if(target.wakeException){
          // Owner reserved this exact notification before scheduling it. The
          // sidecar may claim it once, only during a short, live handoff.
          const at=target.wakeException.at;
          if(now()<at||now()-at>=60000||!store.data.deliveryPolicy?.reservations?.some(
            r=>r.requestId===requestId&&r.at===at)){
            q.state='held';q.reason='one-time-wake-expired';store.save();pending.delete(requestId);continue;
          }
          store.save();admitted=true;
        }else admitted=admitPeerWake(engine,message,check,{requireBudget:true,deferCooldown:!!message.source?.sessionId});
        if(!admitted && check.status==='waiting-for-quiet-interval' && check.retryAt<Date.parse(message.at)+ttl){
          q.state='pending';q.retryAt=check.retryAt;
          store.save();
          continue;
        }
      }catch(error){
        // Nothing was handed to the helper. Restore the pending receipt
        // exactly, including any earlier deadline, for the next poll.
        target.nativeQueue=previous;
        throw error;
      }
      pending.delete(requestId);
      if(!admitted){
        q.state='held';q.reason=check.reasonCode;store.save();continue;
      }
      active.set(requestId,target);
      return {requestId,nativeThreadId:source.nativeThreadId,discussionId:group.id,messageId:message.id,sha256:q.digest,
        ...(!approved.has(source.nativeThreadId)?{enrolledAt:source.enrolledAt}:{})};
    }
    return null;
  }
  function ack(requestId,status){
    expireSubmissions();
    const t=active.get(requestId);
    if(!t||t.nativeQueue.state!=='submitting'||!['accepted','uncertain'].includes(status))return false;
    t.nativeQueue.state=status;t.nativeQueue.at=now();
    active.delete(requestId);store.save();
    return true;
  }
  return {offer,claim,ack,allowHeld,acceptsNewChat,ready:id=>lastPoll!==null&&now()>=lastPoll&&now()-lastPoll<=heartbeat&&!!recipient(id),
    get busy(){return [...active.values()].some(t=>now()-t.nativeQueue.at<=30000);}};
}

// Optional local-only rendezvous. No HTTP endpoint, owner credential or
// native hook signing key is made available to the background messenger.
function privateConfig(file){
  const dir=dirname(file),s=lstatSync(dir);
  if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&0o077)||realpathSync.native(dir)!==dir)throw Error('Private directory required');
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const f=fstatSync(fd);
    if(!f.isFile()||f.uid!==process.getuid()||(f.mode&0o077)||f.nlink!==1||f.size>16384)throw Error('Private settings required');
    return JSON.parse(readFileSync(fd,'utf8'));
  }finally{closeSync(fd);}
}
export async function startAntigravityQueue(engine,{directory,host}){
  const file=join(directory,'client.json'),socket=join(directory,'notify.sock');
  if(process.platform!=='linux'||!lstatSync(file,{throwIfNoEntry:false}))return null;
  const cfg=privateConfig(file);
  if(cfg.schema!==1||cfg.socket!==socket||typeof cfg.token!=='string'||!digest.test(cfg.token)||cfg.host!==host||Buffer.byteLength(socket)>103)
    throw Error('Invalid local Antigravity queue settings');
  const queue=createAntigravityQueue(engine,cfg);
  const current=()=>JSON.stringify(privateConfig(file))===JSON.stringify(cfg);
  const prior=lstatSync(socket,{throwIfNoEntry:false});
  if(prior){
    if(!prior.isSocket()||prior.uid!==process.getuid()||(prior.mode&0o077))throw Error('Unexpected queue socket');
    // Only the primary companion starts the listener after acquiring its
    // existing sole-owner lock. A crash can leave an unbound socket behind.
    unlinkSync(socket);
  }
  const server=createServer({allowHalfOpen:true},conn=>{
    conn.on('error',()=>conn.destroy());
    conn.setTimeout(20000,()=>conn.destroy());
    let bytes='',answered=false;
    conn.on('data',part=>{
      if(answered)return;
      bytes+=part.toString('utf8');
      if(bytes.length>1024)return conn.destroy();
      if(!bytes.includes('\n'))return;
      answered=true;
      try{
        const r=JSON.parse(bytes);
        if(typeof r.token!=='string'||!digest.test(r.token)||!timingSafeEqual(Buffer.from(r.token),Buffer.from(cfg.token))||
           !current())return conn.destroy();
        const result=r.action==='claim'?{job:queue.claim(r.requestedAt)}:
          r.action==='ack'&&typeof r.requestId==='string'&&digest.test(r.requestId)?{ok:queue.ack(r.requestId,r.status)}:null;
        if(!result)return conn.destroy();
        conn.end(JSON.stringify(result)+'\n');
      }catch{conn.destroy();}
    });
  });
  server.maxConnections=8;
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(socket,()=>{server.off('error',reject);resolve();});
  });
  try{chmodSync(socket,0o600);}catch(error){server.close();throw error;}
  server.on('error',()=>server.close());
  // Owner review must use this same queue and its live sidecar heartbeat.
  // Re-check the paired client before reserving the one-time exception.
  const paired=()=>{try{return current();}catch{return false;}};
  return {offer:queue.offer,ready:id=>queue.ready(id)&&paired(),
    allowHeld(group,message,target){
      if(!paired())throw Error('Antigravity notification route unavailable. Check the pairing before approving.');
      queue.allowHeld(group,message,target);
    },
    acceptsNewChat:(...args)=>current()&&queue.acceptsNewChat(...args),
    get busy(){return queue.busy;},close:()=>server.close()};
}
