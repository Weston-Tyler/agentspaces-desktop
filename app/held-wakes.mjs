// Both manual approval and automatic cooldown expiry revalidate the original
// room target. Reading the owner list never creates or releases a timer.
import { createHash } from 'node:crypto';
import { conversationDestination, messageReference } from './agent-message.mjs';
import { quietReasons, wakeHoldReason, wakeReservation } from './delivery-policy.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');
const lifetime = 24 * 60 * 60 * 1000;
const pageSize = 10;

function candidate(engine, group, message, now, contexts = new Map()) {
  const target = message.targets?.[0];
  if (!target || message.targets.length !== 1 || target.routingAttempted !== true ||
      target.undispatched !== true || target.wakeException || target.uncertainOutcome ||
      target.queuedSubmissionId || target.acceptedAt || target.nativeTurnId ||
      target.replyMessageId || !message.source?.sessionId || message.source.sessionId === target.sessionId ||
      message.synthetic || message.nativeSideReply || message.nativeOwnerDecision || message.continuation ||
      message.businessNotice || message.routing?.status !== 'targets-allocated' ||
      !['main','side'].includes(target.destination) || target.destination !== conversationDestination(group,message)) return;
  const reasonCode = wakeHoldReason(message,target);
  const at = Date.parse(message.at);
  if (!reasonCode || !Number.isFinite(at) || at > now || now - at >= lifetime) return;
  const {requestId, sessionId, destination} = target;
  const data = engine.store.data;
  if (requestId !== digest(group.id + message.id + sessionId) || data.codexDiscussionDeliveries?.[requestId] ||
      data.codexDiscussionNativeReceipts?.[requestId] || data.channelReceipts?.[requestId] ||
      wakeReservation(message,target,data.deliveryPolicy?.reservations ?? [],now).duplicate) return;
  const member = group.members.find(m => m.sessionId === sessionId);
  if (!member || member.alias !== target.alias || member.fixture ||
      !['codex', 'claude', 'antigravity'].includes(member.provider) ||
      (member.provider === 'antigravity') !== !!target.nativeQueue ||
      (destination === 'side' && member.provider !== 'codex')) return;
  const policy = engine.discussions.policy(group);
  const {rootId,depth} = message.routing;
  if (!Number.isSafeInteger(depth) || depth < 0 || depth > policy.maxForwardHops) return;
  const readable = m => {
    if (!engine.discussions.allowed(m)) return false;
    const grant = engine.permissions(engine.session(m.sessionId));
    return grant.enrolled && grant.share && grant.content && grant.retrieve;
  };
  // Checking a context scans the whole room. Cache only within one synchronous
  // listing of this group. An approval always rechecks the current grants.
  const available = id => {
    if (!contexts.has(id)) {
      let ok = false;
      try { ok = !!engine.discussions.context(group.id,{sessionId:id})?.available; }
      catch { /* Missing or revoked scope. */ }
      contexts.set(id,ok);
    }
    return contexts.get(id);
  };
  try {
    if (!group.members.every(readable) || !available(sessionId) || !available(message.source.sessionId)) return;
    let ancestor = message;
    for (let i=0; i<=depth; i++) {
      if (!ancestor || ancestor.synthetic || (ancestor.source && !readable(ancestor.source))) return;
      if (i < depth) ancestor = group.messages.find(m => m.id === ancestor.replyTo);
    }
    if (ancestor.id !== rootId || ancestor.replyTo ||
        (ancestor.source && (!policy.agentInitiation ||
          group.messages.indexOf(message) < (group.policy?.agentInitiationFromMessage ?? 0)))) return;
  } catch { return; }
  if (group.messages.some(m => !m.synthetic && m.replyTo === message.id && m.source?.sessionId === sessionId)) return;
  const reference = messageReference(group,message);
  if (target.nativeQueue && target.nativeQueue.digest !== reference.sha256) return;
  const key = digest(JSON.stringify([reference, requestId, destination, reasonCode, message.source,
    group.title, group.members, policy, data.deliveryPolicy?.settings]));
  const label = m => ({title:m.title, alias:m.alias, provider:m.provider});
  return {room:group.title, from:label(message.source), to:label(member), text:message.text,
    destination, reasonCode, reason:quietReasons[reasonCode], at:message.at,
    approval:{id:group.id, messageId:message.id, requestId, key}};
}

// Timers contain only references. Never infer one from a historical digest
// receipt. Restrict the worker to a single main target and the same audience.
export function quietWakeKey(group,message) {
  return digest(JSON.stringify([messageReference(group,message),message.routing,
    message.source,group.members.map(m=>[m.sessionId,m.alias,m.account,m.scopeId,m.project])]));
}

export function canReleaseQuietWake(engine,group,message,entry) {
  const target=message.targets?.[0];
  if (!target || target.status!=='waiting-for-quiet-interval' || target.destination!=='main' ||
      target.nativeQueue || target.retryAt!==entry.retryAt || entry.key!==quietWakeKey(group,message) ||
      message.wire?.metadata?.agentSelection) return false;
  return !!candidate(engine,group,message,engine.clock());
}

export function heldWakes(engine, {offset=0}={}) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid wake review page');
  const now = engine.clock(), items = [];
  for (const group of engine.store.data.discussions ?? []) {
    const contexts = new Map();
    for (const message of group.messages) {
      const item = candidate(engine,group,message,now,contexts);
      if (item) items.push(item);
    }
  }
  items.sort((a,b)=>b.at.localeCompare(a.at) || a.approval.requestId.localeCompare(b.approval.requestId));
  return {total:items.length, pageSize, items:items.slice(offset,offset+pageSize)};
}

// Never accept text, a destination, or a recipient from the UI. Recompute the
// exact reviewed binding and reserve in the same synchronous call stack.
export function reviewedWake(engine, input) {
  if (!input || Object.keys(input).sort().join(',') !== 'id,key,messageId,requestId' ||
      !engine.dispatchAllowed() || engine.store.batching) throw Error('One-time wake unavailable. Refresh held messages.');
  const group = engine.discussions.group(input.id);
  const message = group.messages.find(m=>m.id===input.messageId);
  const item = message && candidate(engine,group,message,engine.clock());
  if (!item || item.approval.key !== input.key || item.approval.requestId !== input.requestId)
    throw Error('This message changed, expired or was already handled. Refresh held messages.');
  return {group, message, target:message.targets[0]};
}
