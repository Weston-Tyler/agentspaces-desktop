// Sender-only projections of the original room ledger. There is no second
// outbox and no retry or native cancellation call on this path.
import {createHash} from 'node:crypto';
import {conversationDestination,messageReference} from './agent-message.mjs';
import {channelReceiptMatches} from './channel-hub.mjs';
import {deliveryState,recipientReply} from './delivery-review.mjs';
import {canReleaseQuietWake} from './held-wakes.mjs';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fail=code=>Object.assign(Error(code),{code});
const unavailable=()=>fail('delivery_unavailable');
const isId=x=>typeof x==='string'&&uuid.test(x);
const cancelled='notification-cancelled; not dispatched';
const timestamp=value=>{
  const at=typeof value==='number'?value:Date.parse(value);
  return Number.isFinite(at)&&at>0&&at<=8640000000000000?new Date(at).toISOString():null;
};
function validate(input){
  if(!input || typeof input!=='object' || Array.isArray(input) ||
      Object.keys(input).some(k=>!['discussionId','messageId','offset','limit','cancel'].includes(k)))
    throw fail('delivery_lookup_invalid');
  const {discussionId,messageId,offset=0,limit=20,cancel=false}=input;
  if(discussionId!==undefined&&!isId(discussionId)||messageId!==undefined&&(!discussionId||!isId(messageId))||
     !Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>50||
     typeof cancel!=='boolean'||cancel&&(!messageId||offset!==0))throw fail('delivery_lookup_invalid');
  return {discussionId:discussionId?.toLowerCase(),messageId:messageId?.toLowerCase(),offset,limit,cancel};
}

// Validate existing membership only. Looking up a room must never join it.
function visible(engine,room,caller,binding){
  if(!room.members.some(m=>m.sessionId===caller.id))return false;
  try{
    return room.members.every(m=>{
      const p=engine.permissions(engine.session(m.sessionId));
      return m.account===caller.account && m.scopeId===(caller.scopeId??null) &&
        p.enrolled && p.content && p.share && p.retrieve;
    }) && engine.discussions.context(room.id,binding).available===true;
  }catch{return false;}
}

function baseRow(room,message,member,target){
  return {discussionId:room.id,discussionTitle:room.title,messageId:message.id,postedAt:message.at,
    senderAlias:message.source.alias?'@'+message.source.alias:null,
    recipientAlias:member?.alias?'@'+member.alias:null,provider:member?.provider??null,
    destination:target?.destination??conversationDestination(room,message),cancellable:false};
}

function project(engine,room,message,target,member,replyMessageId){
  const data=engine.store.data,id=target.requestId,queue=target.nativeQueue;
  const fetched=room.inboxFetches?.[member.sessionId]?.[message.id];
  const digest=queue||fetched ? messageReference(room,message).sha256 : null;
  const effect=data.codexDiscussionDeliveries?.[id],receipt=data.codexDiscussionNativeReceipts?.[id];
  const channel=data.channelReceipts?.[id];
  const same=r=>r.requestId===id && r.sessionId===member.sessionId &&
    r.messageId===message.id && r.discussionId===room.id;
  const mismatch=target.alias!==member.alias ||
    id!==createHash('sha256').update(room.id+message.id+member.sessionId).digest('hex') ||
    effect&&(!same(effect)||member.provider!=='codex') ||
    receipt&&(member.provider!=='codex'||receipt.clientId!==id||receipt.nativeThreadId!==member.nativeThreadId||
      receipt.host&&receipt.host!==member.host) ||
    channel&&(member.provider!=='claude'||!same(channel)||channel.nativeThreadId!==member.nativeThreadId) ||
    queue&&(member.provider!=='antigravity'||queue.digest!==digest);
  const exactFetch=!mismatch && (queue?.exactFetch===true || target.status==='message fetched; not dispatched' ||
    !!fetched && fetched===digest);
  const raw=mismatch?'unknown':deliveryState(target,effect,receipt,channel);
  const stopped=raw==='cancelled';
  const state=stopped?'cancelled':replyMessageId?'replied':exactFetch?'fetched':!mismatch&&queue?.state==='held'?'digest':raw;
  const waitingForHook=state==='pending'&&target.waitingForHook===true;
  const retryAt=state==='pending'&&!waitingForHook?timestamp(queue?.retryAt??target.retryAt):null;
  const acceptedAt=mismatch?null:timestamp(queue?.state==='accepted'?queue.at:receipt?.acceptedAt??channel?.acceptedAt);
  let nativeAccepted=null;
  if(!mismatch){
    if(acceptedAt||queue?.state==='accepted'||raw==='accepted'||raw.startsWith('turn-'))nativeAccepted=true;
    else if(raw!=='unknown' && (stopped||target.status==='message fetched; not dispatched'||
        ['not-sent','digest','waiting','side-unavailable'].includes(raw)||
        ['held','pending','fetched'].includes(queue?.state)||target.undispatched===true&&!queue))nativeAccepted=false;
  }
  const reasonCode=retryAt?'quiet_cooldown':waitingForHook||stopped||exactFetch||nativeAccepted||replyMessageId?null:
    queue?.reason??target.reasonCode??null;
  const status=waitingForHook?'waiting-for-native-transport':retryAt?'waiting-for-quiet-interval':queue?.state??target.status;
  return {...baseRow(room,message,member,target),status,state,reasonCode,retryAt,
    exactFetch,replyMessageId:replyMessageId??null,nativeAccepted,acceptedAt};
}

function unsentChannel(room,message,target,channel){
  if(channel.status!=='waiting-for-native-transport'||target.status!==channel.status||
      !channel.boundary||channel.transportKind||channel.acceptedAt||channel.replyAt||channel.replyDeliveryId||
      channel.uncertainOutcome||channel.nativeTurnId||channel.queuedSubmissionId)return false;
  const member=room.members.find(m=>m.sessionId===target.sessionId);
  return channelReceiptMatches(channel,member,message);
}

function canCancel(engine,{room,message,target,row}){
  if(!target||engine.store.batching||!engine.dispatchAllowed())return false;
  const {store}=engine,id=target.requestId,queue=target.nativeQueue;
  const channel=store.data.channelReceipts?.[id],entry=store.data.pendingQuietWakes?.[id];
  if(row.nativeAccepted!==false||!id||message.targets.length!==1||
      target.destination!=='main'||conversationDestination(room,message)!=='main'||
      message.routing?.status!=='targets-allocated'||message.nativeSideReply||message.nativeOwnerDecision||
      message.businessNotice||message.continuation||message.audienceBroadcast||message.deliveryClass==='broadcast'||
      message.wire?.metadata?.agentSelection||/(?:^|\s)@(?:all\b|topic\(|recent\()/i.test(message.text)||
      target.implicitSubscription||target.routingAttempted!==true||
      target.wakeException||target.uncertainOutcome||target.queuedSubmissionId||target.acceptedAt||
      target.nativeTurnId||target.replyMessageId||target.transportKind||
      store.data.codexDiscussionDeliveries?.[id]||store.data.codexDiscussionNativeReceipts?.[id])return false;
  // Only the still-waiting channel has already consumed a reservation.
  // Cancellation never modifies that reservation or any transport in flight.
  if(channel)return row.state==='waiting'&&!queue&&!entry&&!!unsentChannel(room,message,target,channel);
  if(row.state!=='pending'||target.undispatched!==true||
      store.data.deliveryPolicy?.reservations?.some(r=>r.requestId===id))return false;
  if(queue){
    const age=engine.clock()-Date.parse(message.at);
    return !entry&&age>=0&&age<86400000&&queue.state==='pending'&&target.status==='available-in-native-inbox';
  }
  return !!entry && entry.id===room.id && entry.messageId===message.id && canReleaseQuietWake(engine,room,message,entry);
}

function cancelWait(engine,item){
  const {store}=engine,{message,target,row}=item;
  if(row.state==='cancelled')return true;
  if(!row.cancellable||store.batching||!engine.dispatchAllowed())throw fail('delivery_not_cancellable');
  const before={...target},notice=message.notice,waiting=store.data.pendingQuietWakes,entry=waiting?.[target.requestId];
  const channel=store.data.channelReceipts?.[target.requestId],priorStatus=channel?.status;
  // Keep the target object so the helper's pending map sees the terminal
  // state on its next claim. Never remove the inbox item or the room post.
  if(target.nativeQueue){
    const {retryAt,reason,...q}=target.nativeQueue;
    target.nativeQueue={...q,state:'cancelled',at:engine.clock()};
  }else{
    if(channel)channel.status=cancelled;
    else delete waiting[target.requestId];
    target.status=cancelled;
    delete target.deliveryMode;
  }
  for(const key of ['retryAt','waitingForHook','reason','reasonCode','quietQueueOnly'])delete target[key];
  message.notice='The sender cancelled the notification. The message remains in the room.';
  try{store.save();}
  catch(error){
    Object.assign(target,before);
    if(channel)channel.status=priorStatus;
    if(entry)waiting[target.requestId]=entry;
    message.notice=notice;
    throw error;
  }
  return false;
}

export function manageMessageDelivery(engine,binding,input={}){
  const {discussionId,messageId,offset,limit,cancel}=validate(input);
  let caller;
  try{caller=engine.discussions.participant(binding);}catch{throw unavailable();}
  const list=[];
  let foundRoom=false,foundMessage=false;
  for(const room of engine.store.data.discussions??[]){
    if(discussionId && room.id!==discussionId || !visible(engine,room,caller,binding))continue;
    foundRoom=true;
    const members=new Map(room.members.map(m=>[m.sessionId,m])), replies=new Map();
    for(const answer of room.messages){
      const member=members.get(answer.source?.sessionId);
      if(recipientReply(answer,member)&&engine.discussions.allowed(answer.source))
        replies.set(answer.replyTo+':'+member.sessionId,answer.id);
    }
    for(const message of room.messages){
      if(messageId&&messageId!==message.id||message.synthetic||message.source?.sessionId!==caller.id||
          !engine.discussions.allowed(message.source))continue;
      foundMessage=true;
      if(messageId&&!message.targets?.length){
        const row={...baseRow(room,message),state:'not-sent',status:message.routing?.status??'no-addressed-targets',
          reasonCode:null,retryAt:null,exactFetch:false,replyMessageId:null,nativeAccepted:false,acceptedAt:null};
        list.push({room,message,row});
      }
      for(const target of message.targets??[]){
        const member=members.get(target.sessionId);
        if(!member||member.sessionId===caller.id)continue;
        const row=project(engine,room,message,target,member,replies.get(message.id+':'+member.sessionId));
        if(!messageId&&!['pending','waiting','digest'].includes(row.state)&&
            row.status!=='waiting-for-native-delivery-capacity')continue;
        list.push({room,message,target,row});
      }
    }
  }
  if(discussionId&&!foundRoom||messageId&&!foundMessage)throw unavailable();
  const rank=r=>r.state==='digest'?2:r.retryAt?1:0;
  list.sort(({row:a},{row:b})=>rank(a)-rank(b)||(a.retryAt??a.postedAt).localeCompare(b.retryAt??b.postedAt)||
    a.messageId.localeCompare(b.messageId)||a.recipientAlias.localeCompare(b.recipientAlias));
  const page=list.slice(offset,offset+limit);
  for(const item of page)item.row.cancellable=canCancel(engine,item);
  let duplicate;
  if(cancel){
    if(list.length!==1)throw fail('delivery_not_cancellable');
    const item=list[0];
    duplicate=cancelWait(engine,item);
    if(!duplicate)item.row=project(engine,item.room,item.message,item.target,
      item.room.members.find(m=>m.sessionId===item.target.sessionId));
  }
  const more=offset+limit<list.length;
  return {items:page.map(i=>i.row),total:list.length,offset,more,nextOffset:more?offset+limit:null,
    ...(cancel?{cancelled:true,duplicate}:{})};
}
