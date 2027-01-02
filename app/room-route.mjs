// A room post is shared with the entire audience. Only the selected member
// receives the native notification. A preview never joins a room or posts.
import { createHash } from 'node:crypto';
import { confirmedDeliveryExists, peerDeliveryKey } from './agent-message.mjs';
import { canonicalParticipant } from './agent-selection.mjs';
import { MAX_DISCUSSION_MESSAGES } from './discussions.mjs';

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const bounded = (value,max) => typeof value === 'string' && !!value.trim() && value.length <= max;
const session = value => bounded(value,300) && value === value.trim();
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = code => { throw Object.assign(new Error(code),{code}); };
const fields = (input,allowed) => input && typeof input === 'object' && !Array.isArray(input)
  && Object.keys(input).every(key=>allowed.includes(key));
const unavailable = () => fail('room_route_unavailable');
const memberInfo = m => ({sessionId:m.sessionId, provider:m.provider, alias:'@'+m.alias});

function participant(engine,binding) {
  try { return engine.discussions.participant(binding); }
  catch { unavailable(); }
}

// Both preview and post revalidate all members and their grants. Merely
// knowing an ID or matching a title never confers access to the discussion.
function visible(engine,binding,caller,group) {
  if (!group.members.some(m=>m.sessionId===caller.id)) return false;
  try {
    engine.discussions.sharingBoundary(caller,group.members.map(m=>m.sessionId));
    return engine.discussions.context(group.id,binding).available;
  } catch { return false; }
}

function audienceKey(group,caller,policy) {
  // Omit version, message counts and live readiness. Unrelated messages,
  // account activity and hook reconnects do not change who may read a post.
  const audience = group.members.map(m=>[m.sessionId,m.alias,m.nativeThreadId,m.provider,m.host,m.account,m.scopeId,m.project]);
  return hash(['confirmed-room-v1',caller.id,group.id,group.title,policy,group.policy?.agentInitiationFromMessage,audience]);
}

function selectRecipient(engine,group,caller,id) {
  const member = group.members.find(m=>m.sessionId===id);
  if (!member || id===caller.id || !canonicalParticipant(engine.session(id))) fail('room_route_recipient_invalid');
  return member;
}

function page(items,offset,limit) {
  return {offset,limit,total:items.length,nextOffset:offset+limit < items.length ? offset+limit : null};
}

function summary(group,caller) {
  return {id:group.id,title:group.title,audienceCount:group.members.length,
    callerAlias:'@'+group.members.find(m=>m.sessionId===caller.id).alias};
}

export function previewRoomRoute(engine,binding,input) {
  if (!fields(input,['id','title','recipientSessionId','offset','limit']) ||
      input.id===undefined && input.title===undefined ||
      input.id!==undefined && !uuid(input.id) || input.title!==undefined && !bounded(input.title,80) ||
      input.recipientSessionId!==undefined && !session(input.recipientSessionId) ||
      input.offset!==undefined && (!Number.isSafeInteger(input.offset)||input.offset<0) ||
      input.limit!==undefined && (!Number.isInteger(input.limit)||input.limit<1||input.limit>20))
    fail('room_route_invalid');
  const {offset=0,limit=20,recipientSessionId}=input;
  const id=input.id?.toLowerCase(), title=input.title?.trim(), caller=participant(engine,binding);
  const matches=engine.store.data.discussions.filter(group=>
    (!id || group.id===id) && (!title || group.title===title) && visible(engine,binding,caller,group));
  if (!matches.length) unavailable();
  // Choosing a recipient never silently disambiguates identical room titles.
  if (matches.length>1) return {status:'ambiguous',...page(matches,offset,limit),
    candidates:matches.slice(offset,offset+limit).map(g=>summary(g,caller))};
  const group=matches[0], policy=engine.discussions.policy(group);
  const result={status:'ready',...summary(group,caller),policy,
    canPost:policy.agentInitiation && group.messages.length<MAX_DISCUSSION_MESSAGES,
    audienceKey:audienceKey(group,caller,policy), ...page(group.members,offset,limit),
    members:group.members.slice(offset,offset+limit).map(memberInfo)};
  if (recipientSessionId) {
    const recipient=selectRecipient(engine,group,caller,recipientSessionId);
    const route=engine.nativeWakeReadiness?.(recipientSessionId);
    result.recipient={...memberInfo(recipient),wakeReadiness:{
      status:route?.status ?? 'unknown',transportConnected:route?.transportConnected ?? null}};
  }
  return result;
}

export function postToConfirmedRoom(engine,binding,input) {
  if (!fields(input,['id','audienceKey','recipientSessionId','text','destination','nativeTurnId','deliveryId','replyTo']) ||
      !uuid(input.id) || typeof input.audienceKey!=='string' || !/^[a-f0-9]{64}$/.test(input.audienceKey) ||
      !session(input.recipientSessionId) || !bounded(input.text,8000) || !['side','main'].includes(input.destination) ||
      !bounded(input.nativeTurnId,200) || typeof input.deliveryId!=='string' || !/^[a-zA-Z0-9-]{8,100}$/.test(input.deliveryId) ||
      input.replyTo!==undefined && !uuid(input.replyTo)) fail('room_route_invalid');
  const {recipientSessionId,text,nativeTurnId,deliveryId,destination}=input;
  if (/(^|[^\w])@[\w-]/.test(text)) fail('room_route_mentions_not_allowed');
  const caller=participant(engine,binding), id=input.id.toLowerCase(), replyTo=input.replyTo?.toLowerCase() ?? null;
  const rooms=engine.store.data.discussions, group=rooms.find(g=>g.id===id);
  if (!group || !visible(engine,binding,caller,group)) unavailable();
  const policy=engine.discussions.policy(group);
  if (audienceKey(group,caller,policy)!==input.audienceKey) fail('room_route_audience_changed');
  if (!policy.agentInitiation) fail('room_route_initiation_disabled');
  const target=selectRecipient(engine,group,caller,recipientSessionId);
  const inputHash=hash(['confirmed-post-v1',id,caller.id,input.audienceKey,recipientSessionId,text,nativeTurnId,destination,replyTo]);
  // A persisted target even without a transport receipt may already have
  // submitted a wake. Return the original record without dispatch on replay.
  const prior=group.messages.find(m=>m.deliveryId===deliveryId);
  if (prior) {
    if (!prior.confirmedRoom || prior.inputHash!==inputHash) fail('room_route_delivery_conflict');
    return {group,message:prior,duplicate:true};
  }
  if (engine.store.data.peerMessageReceipts?.[peerDeliveryKey(caller.id,deliveryId)] ||
      confirmedDeliveryExists(rooms,caller.id,deliveryId))
    fail('room_route_delivery_conflict');
  if (replyTo && !group.messages.some(m=>m.id===replyTo && !m.synthetic)) fail('room_route_reply_unavailable');
  if (group.messages.length>=MAX_DISCUSSION_MESSAGES) fail('room_route_full');
  const message=engine.discussions.append(group,{
    text,member:group.members.find(m=>m.sessionId===caller.id),turnId:nativeTurnId,deliveryId,replyTo,destination,
    deliveryClass:destination==='main'?'work-request':'addressed',confirmedInputHash:inputHash,
    targets:[{sessionId:recipientSessionId,alias:target.alias,status:'connecting-native-agent'}],
  });
  return {group,message,duplicate:false};
}
