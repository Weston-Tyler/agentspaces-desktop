import {quietReasons} from './delivery-policy.mjs';
// Pure projection of original room targets. No copy of the message or provider diagnostics.
const replied = new Set(['native-agent-replied','native-participant-contributed','recipient replied; not dispatched']);
const accepted = new Set(['queued-awaiting-reply','steered-awaiting-reply','delivered-to-native-transport','queued','steered']);
const uncertain = new Set(['uncertain-native-transport','native-reply-uncertain','side-chat-reply-unconfirmed','side-chat-submitting','dispatch-allocated','dispatching','uncertain','prepared']);
const pending = new Set(['waiting-for-quiet-interval','connecting-native-agent','awaiting-native-reply','native-reply-pending']);
const preflight = new Set(['native-agent-unavailable','waiting-for-native-delivery-capacity','native agent unavailable or access changed','not-dispatched']);
const turnStates=new Map([['running','turn-running'],['completed','turn-complete'],['failed','turn-failed']]);

// A reply can be committed before the provider acknowledgement reaches the hub.
// Its source and parent are evidence of a room answer, never proof of work.
export function recipientReply(message,member) {
  return !!(member?.sessionId&&member.nativeThreadId&&message.id&&message.replyTo&&!message.synthetic&&message.source?.sessionId===member.sessionId&&
    message.source.nativeThreadId===member.nativeThreadId);
}
export function deliveryState(target,effect={},receipt={},channel={}) {
  const records=[target,effect,receipt,channel];
  const states=records.map(row=>row.status).filter(s=>s!=null);
  if(states.some(s=>replied.has(s))||effect.replyMessageId)return 'replied';
  if(states.includes('input-withdrawn'))return 'withdrawn';
  if(states.includes('needs-native-attention'))return 'attention';
  // Steering may record an unrelated, already running turn even before dispatch.
  if(receipt.deliveryMode==='queue'&&receipt.nativeTurnId&&turnStates.has(receipt.status))return turnStates.get(receipt.status);
  if(states.some(s=>accepted.has(s))||records.some(row=>row.queuedSubmissionId||row.acceptedAt))return 'accepted';
  if(states.includes('notification-cancelled; not dispatched')||target.nativeQueue?.state==='cancelled')return 'cancelled';
  if(states.includes('available-in-native-inbox')){
    if(['uncertain','submitting'].includes(target.nativeQueue?.state))return 'unknown';
    if(target.nativeQueue?.exactFetch)return 'fetched';
    if(target.nativeQueue?.state==='accepted')return 'accepted';
    if(target.nativeQueue?.state==='pending')return 'pending';
    if(target.nativeQueue?.state==='held'&&Object.hasOwn(quietReasons,target.nativeQueue.reason))return 'digest';
    return 'inbox';
  }
  if(records.some(row=>row.uncertainOutcome||row.nativeTurnId)||states.some(s=>uncertain.has(s)))return 'unknown';
  if(states.includes('held-for-digest'))return 'digest';
  if(states.includes('message fetched; not dispatched'))return 'fetched';
  if(states.includes('side-chat-unavailable'))return 'side-unavailable';
  if(states.includes('waiting-for-native-transport'))return 'waiting';
  if(states.some(s=>pending.has(s)))return 'pending';
  // A stale preflight flag must not turn a new, unrecognized provider state into a retry.
  const unsent=s=>typeof s==='string'&&s.endsWith('; not dispatched');
  if(states.some(unsent)||effect.undispatched===true||target.undispatched===true||receipt.status==='not-dispatched'){
    return states.every(s=>preflight.has(s)||unsent(s))?'not-sent':'unknown';
  }
  return 'unconfirmed';
}
const reasons={
 native_protocol_unavailable:'Native protocol unavailable',local_native_loaded_target_required:'Native chat is not connected',
 native_queue_required:'Quiet delivery requires the native queue',native_proxy_disconnected:'Native proxy disconnected',native_rpc_timeout:'Native request timed out',
 native_websocket_handshake_failed:'Native connection handshake failed',companion_update_deferred:'Companion update in progress'
};
export function reviewDeliveries(engine,hub,{requestId,limit=30,offset=0,attentionOnly=false,queue}={}) {
  const profile=engine.workspace.index?.profile;
  if(!profile?.active||profile.policy!=='local-retrieval')throw Error('Active retrieval workspace required');
  if(queue!==undefined&&(attentionOnly||!['waiting','digest'].includes(queue)))throw Error('Invalid delivery window');
  if(typeof attentionOnly!=='boolean'||!Number.isInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0)throw Error('Invalid delivery window');
  const readable=m=>{
    if(!engine.discussions.allowed(m))return false;
    try{
      const source=engine.session(m.sessionId), grant=engine.permissions(source);
      return engine.workspace.sessionAllowed(source)&&grant.enrolled&&grant.share&&grant.retrieve&&grant.content&&m.account===profile.account&&m.scopeId===profile.id;
    }catch{return false;}
  };
  const list=[];
  for(const room of engine.store.data.discussions??[]){
    if(!room.members.length||!room.members.every(readable))continue;
    if(!room.messages.every(m=>!m.source||readable(m.source)))continue;
    const members=new Map(room.members.map(member=>[member.sessionId,member]));
    const answers=new Map();
    for(const answer of room.messages){
      const member=members.get(answer.source?.sessionId);
      if(!recipientReply(answer,member))continue;
      if(!answers.has(answer.replyTo))answers.set(answer.replyTo,new Map());
      answers.get(answer.replyTo).set(member.sessionId,answer.id);
    }
    for(const m of room.messages)for(const target of m.targets??[]){
      if(!target.requestId||(requestId&&target.requestId!==requestId))continue;
      const member=members.get(target.sessionId);if(!member)continue;
      const e=engine.store.data.codexDiscussionDeliveries?.[target.requestId];
      if(e&&(e.messageId!==m.id||e.sessionId!==member.sessionId||e.discussionId!==room.id))continue;
      const receipt=engine.store.data.codexDiscussionNativeReceipts?.[target.requestId];
      const r=receipt?.clientId===target.requestId&&receipt.nativeThreadId===member.nativeThreadId&&
        (!receipt.host||receipt.host===member.host)?receipt:undefined;
      const channel=engine.store.data.channelReceipts?.[target.requestId];
      const matchingChannel=channel?.requestId===target.requestId&&channel.discussionId===room.id&&channel.messageId===m.id&&channel.nativeThreadId===member.nativeThreadId&&channel.sessionId===member.sessionId;
      const replyMessageId=answers.get(m.id)?.get(member.sessionId);
      const state=replyMessageId?'replied':(receipt&&!r)||(channel&&!matchingChannel)?'unknown':deliveryState(target,e,r,channel);
      if(attentionOnly&&['replied','accepted','fetched','inbox','digest','turn-running','cancelled'].includes(state))continue;
      if(queue==='digest'&&state!=='digest')continue;
      if(queue==='waiting'&&state!=='waiting'&&!(state==='pending'&&
        (target.status==='waiting-for-quiet-interval'||target.nativeQueue?.state==='pending')))continue;
      const retryAt=target.nativeQueue?.retryAt??target.retryAt;
      const waiting=state!=='pending'?null:target.waitingForHook?'Waiting for the native listener to reconnect':
        Number.isSafeInteger(retryAt)?'Quiet interval. Next check at or after '+new Date(retryAt).toISOString():null;
      const entry={roomId:room.id,room:room.title,messageId:m.id,requestId:target.requestId,
        recipient:member.alias??member.provider,provider:member.provider,at:m.at,state,workExecution:'not-attested',
        ...(replyMessageId?{replyMessageId}:{}),
        reason:waiting??(state==='digest'?(quietReasons[target.nativeQueue?.reason??target.reasonCode]??'Held for the room digest'):state==='not-sent'?(reasons[e?.reasonCode??target.reasonCode]??'Not submitted to the native client'):null),
        destination:target.destination??e?.destination??m.destination??room.policy?.destination??'side'};
      list.push(entry);
    }
  }
  list.sort((a,b)=>b.at.localeCompare(a.at)||a.requestId.localeCompare(b.requestId));
  const items=list.slice(offset,offset+limit).map(row=>{
    const effect=engine.store.data.codexDiscussionDeliveries?.[row.requestId];
    return {...row,canRecover:!!(row.state==='not-sent'&&effect&&hub.recoveryEligible(effect))};
  });
  return {items,total:list.length,more:list.length>offset+limit};
}
