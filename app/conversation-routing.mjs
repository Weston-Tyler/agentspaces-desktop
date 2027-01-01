import { reviewedWake, canReleaseQuietWake, quietWakeKey } from './held-wakes.mjs';
import {admitPeerWake,wakeBudget} from './delivery-policy.mjs';
import {INBOX_PROVIDERS} from './agent-selection.mjs';
import {deliveryState} from './delivery-review.mjs';
import { conversationDestination, currentDeliveryTarget, messageReference } from './agent-message.mjs';
import { implicitRoomWake } from "./room-subscriptions.mjs";
import { createHash } from "node:crypto";
export function messageDelivery(message,engine,group,caller) {
  const targets = message?.targets ?? [];
  const blockedReason=message?.routing?.status==='forward-hop-limit-reached'?'Forward-hop limit reached. Start a new opening post without replyTo; earlier messages will not be replayed.':message?.routing?.status==='target-budget-exhausted'?'Exchange recipient budget exhausted. Start a new opening post for another exchange.':null;
  const held = targets.filter(target=>target.status==='held-for-digest').length;
  const uncertain=targets.some(target=>target.status==='uncertain-native-transport');
  const deliveryPending=targets.some(target=>['dispatch-allocated','waiting-for-native-transport','waiting-for-native-delivery-capacity','pending native eligibility check; no wake dispatched'].includes(target.status));
  const sidePending = targets.length > 0 && targets.every(target=>target.status==='side-chat-unavailable');
  const inbox=targets.filter(t=>t.status==='available-in-native-inbox');
  const signal=inbox.length===1?inbox[0].nativeQueue?.state:null;
  const inboxOnly=inbox.length>0&&inbox.length===targets.length;
  const queued={fetched:'native-message-fetched',pending:'notification-pending',submitting:'submission-unconfirmed',accepted:'native-notice-accepted',
    uncertain:'delivery-uncertain',held:'inbox-only'}[signal];
  const cancelled=targets.length===1 && deliveryState(targets[0])==='cancelled';
  const waitingForHook=!cancelled && targets.length===1 && targets[0].waitingForHook===true;
  const retry = !cancelled && !waitingForHook && targets.length===1 && (targets[0].nativeQueue?.state==='pending'
    ? targets[0].nativeQueue.retryAt : targets[0].status==='waiting-for-quiet-interval' && targets[0].retryAt);
  const retryAt = Number.isSafeInteger(retry) ? new Date(retry).toISOString() : null;
  const warnings=[];
  if(sidePending)warnings.push('Saved to room; recipient not notified because automatic side chat is unavailable. Explicit destination main requests queued delivery to the work thread under its native permissions. Use a new delivery ID; existing side-only messages are not replayed.');
  else if(blockedReason)warnings.push('Posted to room. '+blockedReason);
  else if(uncertain)warnings.push('Posted to room; native acknowledgement is uncertain. Keep the same delivery ID and reconcile the saved receipt before retrying.');
  else if(held)warnings.push('Saved in the room. Quiet delivery held '+held+' of '+targets.length+' notifications for the digest. No native wake was requested for those recipients.');
  else if(!targets.length)warnings.push('Posted to room; no agent notified. Mention a recipient to request another turn.');
  if(cancelled){
    warnings.push('Notification cancelled. The original message is still in the room. No wake will be sent.');
  }else if(waitingForHook){
    warnings.push('The quiet interval ended. Waiting for the native listener to reconnect. Do not resend.');
  }else if(retryAt){
    warnings.push('Saved in the room. The quiet interval ends at '+retryAt+
      '. AgentSpaces will recheck access and wake limits then. Do not resend.');
  }else if(queued){
    warnings.push({
      fetched:'AgentSpaces served the exact message to the recipient connector. No additional wake is needed. A reply is unconfirmed.',
      pending:'In the inbox. An Antigravity notification is pending. Do not resend.',
      submitting:'In the inbox. Native submission is unconfirmed. Do not resend.',
      accepted:inbox[0].nativeQueue.exactFetch
        ? 'Antigravity accepted the notification and its connector fetched the exact message. A reply is unconfirmed.'
        : 'Antigravity accepted the reference. Reading and work are unconfirmed.',
      uncertain:'In the inbox. Native acceptance is uncertain. No automatic replay.',
      held:'In the inbox. Access or quiet limits prevented a native notification.',
    }[signal]);
  }else if(inbox.length){
    warnings.push(inbox.length===1?'One message is in the recipient’s AgentSpaces inbox.':inbox.length+' recipients received an inbox item.');
    if(inbox.some(t=>t.sessionId?.startsWith('antigravity@')))warnings.push('Antigravity can read it during its next turn. An idle chat stays asleep.');
    if(inbox.some(t=>t.sessionId?.startsWith('grok@')))warnings.push('Grok needs a running monitor for notifications between turns.');
    warnings.push('No native turn was started for these inbox items. Avoid resending.');
  }
  // Delivery is observable. Starting a model turn is not guaranteed by queue
  // acceptance. A definite false is useful even when room storage succeeded.
  const senderAlias=message?.source?.alias ? '@'+message.source.alias : null;
  const recipientRows=targets.slice(0,32).map(currentDeliveryTarget).map(t=>{
    const state=deliveryState(t);
    const destination=t.destination??(group?conversationDestination(group,message):message.destination??'side');
    const inbox=t.status==='available-in-native-inbox';
    const wakeRequested=(retryAt||waitingForHook) ? true : inbox ? ['pending','submitting','accepted','uncertain'].includes(t.nativeQueue?.state)
      : destination!=='main' || ['not-sent','side-unavailable','digest','withdrawn','cancelled'].includes(state) ||
        t.status?.startsWith('pending native eligibility') || t.undispatched===true ? false
      : state==='unconfirmed' ? null : true;
    const allowance=engine&&destination==='main'?wakeBudget(engine,t.sessionId,caller):undefined;
    // Do not multiply a full policy snapshot by every broadcast recipient.
    const budget=!allowance||targets.length===1?allowance:{
      applies:allowance.applies,dailyRemaining:allowance.dailyRemaining,perThreadRemaining:allowance.perThreadRemaining,
      cooldownUntil:allowance.cooldownUntil,resetsAt:allowance.resetsAt};
    const alias=t.alias??group?.members.find(m=>m.sessionId===t.sessionId)?.alias;
    return {sessionId:t.sessionId,alias:alias?'@'+alias:null,status:t.status,destination,
      wakeRequested,willStartTurn:wakeRequested===false?false:null,
      ...(retryAt?{retryAt}:{}),
      ...(t.nativeQueue?{nativeNotification:t.nativeQueue.state}:{}),
      deliveryMode:t.deliveryMode??null,reasonCode:waitingForHook?null:retryAt?'quiet_cooldown':t.nativeQueue?.reason??(['accepted','replied','fetched'].includes(state)?null:t.reasonCode??null),
      ...(budget?{wakeBudget:budget}:{})};
  });
  const single=targets.length===1?recipientRows[0]:null;
  const willStartTurn=targets.length>recipientRows.length||recipientRows.some(t=>t.willStartTurn===null)?null:false;
  // Do not guess intent or silently upgrade side to main. A sender needs to
  // see this even if the catalog failed to observe that a chat went idle.
  const attention=cancelled||retryAt||waitingForHook ? warnings[0] : single?.destination==='side'&&single.status==='available-in-native-inbox'
    ? 'NO WAKE. Side delivery saved this message in the inbox. An idle chat may stay asleep. Use main for work that needs a turn. Check this message before sending anything else.'
    : single?.status==='side-chat-unavailable'
      ? 'NO WAKE. Saved to the room only. This chat cannot receive side notifications. Choose main for work that needs a turn.'
    : single?.destination==='main'&&single.status==='available-in-native-inbox'&&!single.wakeRequested&&signal!=='fetched'
      ? 'NO WAKE. Saved to the inbox. Check the native route and wake budget before retrying.'
      : null;
  return { ...(retryAt?{retryAt}:{}),...(attention?{attention}:{}),willStartTurn,senderAlias,
    ...(single?{wakeRequested:single.wakeRequested,recipientAlias:single.alias}:{}),
    ...(single?.wakeBudget?{wakeBudget:single.wakeBudget}:{}),
    ...(blockedReason?{routingStatus:message.routing.status}:{}),messageId: message?.id, roomPosted: !!message, selectedRecipients: targets.length,
    notificationStatus: cancelled?'notification-cancelled':waitingForHook?'waiting-for-native-transport':retryAt?'waiting-for-quiet-interval':queued??(blockedReason ? 'routing-limited' : !targets.length ? 'no-recipients' : inboxOnly ? 'inbox-only' : sidePending ? 'side-chat-unavailable' : uncertain ? 'delivery-uncertain' : deliveryPending ? 'delivery-pending' : held === targets.length ? 'held-for-digest' : held ? 'some-held-for-digest' : 'see-recipient-receipts'),
    targets:recipientRows,
    ...(inbox.length?{inboxRecipients:inbox.length}:{}),
    ...(warnings.length?{warning:warnings.join(' ')}:{}),
    workExecution:'not-attested',
    nativeAnswerConfirmed: targets.some(target => ['native-agent-replied', 'native-participant-contributed', 'recipient replied; not dispatched'].includes(target.status)) };
}
export { readNativeInbox as readGrokInbox }; // Existing managed Grok clients keep their endpoint.
export function readNativeInbox(engine, binding, options = {}) {
  const { limit = 10, discussionId } = options;
  const caller = engine.discussions.participant(binding);
  if (!INBOX_PROVIDERS.includes(caller.provider) || !Number.isInteger(limit) || limit < 1 || limit > 25 ||
      Object.keys(options).some(key => !['limit', 'discussionId'].includes(key)) ||
      discussionId !== undefined && (typeof discussionId !== 'string' || discussionId.length > 100))
    throw new Error('An inbox-capable participant and limit of 1–25 are required');
  const items = [];
  for (const room of engine.store.data.discussions) {
    if (discussionId && room.id !== discussionId || !room.members.some(member => member.sessionId === caller.id)) continue;
    const ownPosts = new Set(room.messages.filter(message => message.source?.sessionId === caller.id).map(message => message.id));
    let count = 0;
    for (let index = room.messages.length - 1; index >= 0 && count < limit + 1; index--) {
      const message = room.messages[index];
      const target = message.targets?.find(row => row.sessionId === caller.id && row.status === 'available-in-native-inbox');
      const reply = ownPosts.has(message.replyTo) && message.source?.sessionId !== caller.id;
      if ((!target && !reply) || message.synthetic) continue;
      const permitted = !message.source || engine.discussions.allowed(message.source);
      if (!permitted) continue;
      if (count === 0) {
        try { if (!engine.discussions.context(room.id, binding).available) break; }
        catch { break; }
      }
      count++;
      const reference=messageReference(room,message);
      items.push({
        ...reference, discussionTitle: room.title,
        ...(target?.nativeQueue?.exactFetch || room.inboxFetches?.[caller.id]?.[message.id]===reference.sha256 ? {exactFetch:true} : {}),
        at: message.at, author: message.author, replyTo: message.replyTo ?? null, addressed:!!target,
        preview: message.text.slice(0, 240), contentOmitted: message.text.length > 240,
        destination: target?.destination ?? (message.nativeSideReply ? 'side' : conversationDestination(room, message)),
      });
    }
  }
  items.sort((a, b) => b.at.localeCompare(a.at) || b.messageId.localeCompare(a.messageId));
  const nativeWake = caller.provider === 'antigravity' && !!engine.antigravityQueue?.ready(caller.id);
  return { items: items.slice(0, limit), truncated: items.length > limit, transport: 'pull', nativeWake };
}
// Bounded direct room delivery only; no work claims, scheduler or idle models.
export async function routeConversation(engine, { codexAgents, channels }, group, message, { maxTargets = Infinity } = {}) {
  if (!message || message.nativeSideReply || engine.discussions.group(group.id) !== group || !group.messages.includes(message)) return;
  codexAgents.observeContribution?.(group,message);
  const policy = engine.discussions.policy(group);
  const permitted = sessionId => {
    try { engine.discussions.context(group.id, { sessionId }); return true; }
    catch { return false; }
  };
  const ancestry = item => {
    let depth = 0, current = item; const visited = new Set();
    while (current?.replyTo) {
      if (visited.has(current.id) || depth++ > 100) return null;
      visited.add(current.id); current = group.messages.find(candidate => candidate.id === current.replyTo);
    }
    if (!current || current.synthetic) return null;
    if (current.source && !policy.agentInitiation) return null;
    return { root: current, depth };
  };
  const blocked = status => {
    message.routing ??= { status, allocated: true };
    message.routing.status = status;
    message.wire.metadata.routingStatus = status;
    message.notice = messageDelivery(message).warning ?? null;
    for (const target of message.targets ?? []) if (!target.routingAttempted) {
      target.routingAttempted = true; target.status = status;
    }
    engine.store.save();
  };
  const chain = ancestry(message);
  if (!chain) { blocked(message.source && !message.replyTo ? "agent-initiation-disabled" : "invalid-or-unapproved-ancestry"); return; }
  if (chain.root.source && group.messages.indexOf(message) < (group.policy?.agentInitiationFromMessage ?? 0)) {
    blocked("message-predates-room-activation"); return;
  }
  if (message.source && (!permitted(message.source.sessionId) || !permitted(chain.root.source?.sessionId ?? message.source.sessionId))) {
    blocked("participant-access-unavailable"); return;
  }
  if (chain.depth > policy.maxForwardHops) { blocked("forward-hop-limit-reached"); return; }
  // Allocation is durable even when no target is selected. Policy changes and
  // transport reconnects never reinterpret and replay historical messages.
  if (!message.routing) {
    const used = group.messages.filter(item => item !== message && ancestry(item)?.root.id === chain.root.id)
      .reduce((count, item) => count + (item.targets?.length ?? 0), 0);
    const remaining = Math.max(0, policy.maxDeliveries - used);
    const existing = message.targets ?? [];
    let candidates = existing, replyReturn = false;
    if (message.source && !existing.length) {
      const aliases = [...message.text.matchAll(/(?:^|\s)@([a-zA-Z0-9_-]+)/g)].map(match => match[1]);
      // Status posts remain in the room; waking every peer requires an explicit address.
      const broadcast = aliases.includes("all");
      candidates = group.members.filter(member => member.sessionId !== message.source.sessionId &&
        (broadcast || aliases.includes(member.alias) || !aliases.length && !message.replyTo && implicitRoomWake(group,member.sessionId,message.text,{peer:true,messageIndex:group.messages.indexOf(message)})) && permitted(member.sessionId))
        .map(member => ({ sessionId: member.sessionId, alias: member.alias, status: "connecting-native-agent", ...(!aliases.length ? {implicitSubscription:true} : {}) }));
      // Return one answer to an explicitly addressed, single-recipient request.
      // Answers to this return notification stay quiet, so acknowledgement turns
      // cannot bounce forever. Broadcast/status posts keep explicit addressing.
      if (message.replyNotificationVersion === 1 && !aliases.length && message.replyTo && !candidates.length) {
        const parent = group.messages.find(item => item.id === message.replyTo);
        const requester = parent?.source?.sessionId;
        if (requester && requester !== message.source.sessionId && parent.targets?.length === 1 &&
            parent.targets[0].sessionId === message.source.sessionId && !parent.targets[0].implicitSubscription && parent.routing?.kind !== 'reply-return' &&
            !group.messages.some(item => item !== message && item.routing?.kind === 'reply-return' && item.replyTo === parent.id) && permitted(requester)) {
          const member = group.members.find(item => item.sessionId === requester);
          if (member) { candidates = [{ sessionId: requester, alias: member.alias, status: 'connecting-native-agent' }]; replyReturn = true; }
        }
      }
      // An Antigravity requester explicitly chose the main thread for a
      // direct question. Return its first linked answer via the same queue.
      // A coordinator following up on a main report must also name the
      // reporting lane. A plain acknowledgement in that position stays quiet.
      if(message.replyTo && message.replyNotificationVersion===1 && message.destination===undefined &&
          candidates.length===1 && !broadcast && !message.audienceBroadcast){
        const parent=group.messages.find(item=>item.id===message.replyTo);
        const followUp=parent?.replyTo===chain.root.id && aliases.includes(candidates[0].alias) &&
          chain.root.source?.sessionId===message.source.sessionId && chain.root.destination==='main' &&
          chain.root.targets?.length===1 && chain.root.targets[0].sessionId===parent.source?.sessionId &&
          !chain.root.targets[0].implicitSubscription && !chain.root.audienceBroadcast &&
          !chain.root.wire?.metadata?.agentSelection && chain.root.deliveryClass!=='broadcast' &&
          !/(?:^|\s)@(?:all\b|topic\(|recent\()/i.test(chain.root.text);
        if(parent?.source?.provider==='antigravity' && parent.destination==='main' && (!parent.replyTo||followUp) &&
            parent.source.sessionId===candidates[0].sessionId && parent.targets?.length===1 &&
            parent.targets[0].sessionId===message.source.sessionId && !parent.targets[0].implicitSubscription &&
            !parent.audienceBroadcast && !parent.wire?.metadata?.agentSelection &&
            !/(?:^|\s)@(?:all\b|topic\(|recent\()/i.test(parent.text) &&
            !group.messages.some(item=>item!==message&&item.replyTo===parent.id&&
              item.source?.sessionId===message.source.sessionId&&item.targets?.some(t=>t.sessionId===parent.source.sessionId))){
          replyReturn=true;
          message.returnToRequester=true;
        }
      }
    }
    message.targets = candidates.slice(0, remaining);
    message.routing = { rootId: chain.root.id, depth: chain.depth, allocated: true,
      kind: replyReturn ? 'reply-return' : 'addressed',
      status: candidates.length > remaining ? "target-budget-exhausted" : message.targets.length ? "targets-allocated" : "no-addressed-targets",
      maxForwardHops: policy.maxForwardHops, maxDeliveries: policy.maxDeliveries };
    message.wire.metadata.targets = JSON.stringify(message.targets.map(target => target.sessionId));
    message.wire.metadata.routingStatus = message.routing.status;
    message.notice = messageDelivery(message).warning ?? null;
    if (message.source && message.targets.length) group.version++;
    engine.store.save();
  }
  let attempts = 0;
  for (const target of message.targets) {
    if (target.routingAttempted) continue;
    if (message.source?.sessionId === target.sessionId) continue;
    if (attempts >= maxTargets) break;
    attempts++;
    const requestId = createHash("sha256").update(group.id + message.id + target.sessionId).digest("hex");
    // Adopt old transport receipts without redispatching a legacy message.
    const previous = engine.store.data.codexDiscussionDeliveries?.[requestId] ?? engine.store.data.channelReceipts?.[requestId];
    target.routingAttempted = true; target.requestId = requestId;
    if (previous) { target.status = previous.status; engine.store.save(); continue; }
    target.status = "dispatch-allocated"; engine.store.save();
    try {
      const currentPolicy = engine.discussions.policy(group);
      if ((chain.root.source && (!currentPolicy.agentInitiation || group.messages.indexOf(message) < (group.policy?.agentInitiationFromMessage ?? 0))) || chain.depth > currentPolicy.maxForwardHops) {
        target.status = "room-policy-changed; not dispatched"; engine.store.save(); continue;
      }
      if (!permitted(target.sessionId) || (message.source && !permitted(message.source.sessionId)))
        throw new Error("Room access changed");
      if (chain.root.source && !permitted(chain.root.source.sessionId)) throw new Error("Initiating participant access changed");
      if (target.implicitSubscription && !implicitRoomWake(group,target.sessionId,message.text,{peer:!!message.source,messageIndex:group.messages.indexOf(message)})) {
        target.status = "subscription changed; not dispatched"; engine.store.save(); continue;
      }
      const source = engine.session(target.sessionId);
      const destination = target.destination ??= conversationDestination(group, message);
      if (!source.fixture && INBOX_PROVIDERS.includes(source.provider)) {
        target.status = 'available-in-native-inbox';
        target.deliveryMode = 'pull';
        target.undispatched = true;
        if(source.provider==='antigravity')engine.antigravityQueue?.offer(group,message,target);
      } else if (!source.fixture && destination === 'side' && source.provider !== 'codex') {
        target.status = 'side-chat-unavailable';
        target.deliveryMode = 'side';
        target.undispatched = true;
        target.reasonCode = 'native_side_provider_unavailable';
        target.reason = 'Automatic native side chat is unavailable for this client; kept in the room';
      } else if (!source.fixture && source.provider === "codex" || channels.isConnected(target.sessionId) || channels.canQueue?.(target.sessionId)) {
        const pending=engine.store.data.pendingQuietWakes;
        const deferCooldown=!source.fixture && (!pending || Object.keys(pending).length<500);
        if (!admitPeerWake(engine,message,target,{deferCooldown})) {
          if(target.status==='waiting-for-quiet-interval'){
            const waiting=engine.store.data.pendingQuietWakes??={};
            waiting[requestId]={id:group.id,messageId:message.id,
              retryAt:target.retryAt,key:quietWakeKey(group,message)};
          }
          continue;
        }
        await submitWake({codexAgents,channels},group,message,target,source);
      } else target.status = "participant transport unavailable; not dispatched";
    } catch(error) { dispatchError(target,error); }
    engine.store.save();
  }
  message.notice=messageDelivery(message).warning??null;engine.store.save();
}

function dispatchError(target,error) {
  target.status = "native agent unavailable or access changed";
  if (['native_delivery_capacity_busy','channel_inbox_capacity_busy'].includes(error.code)) {
    target.reasonCode=error.code;target.undispatched=true;target.reason='Native delivery capacity is busy; no input was submitted';
  }
}

// Eligibility and the durable reservation precede this shared transport path.
async function submitWake({codexAgents,channels},group,message,target,source) {
  const input = {sessionId:target.sessionId, discussionId:group.id, messageId:message.id,
    text:message.text, requestId:target.requestId};
  if (!source.fixture && source.provider === 'codex') {
    const delivery = codexAgents.dispatch({...input,destination:target.destination});
    target.status = delivery.status;
    if (delivery.reasonCode) target.reasonCode = delivery.reasonCode;
    if (delivery.undispatched === true) target.undispatched = true;
  } else {
    target.status = (await channels.deliver(input, {waitForTransport:false})).status;
  }
}

export async function allowHeldWake(engine,services,input) {
  const {group,message,target} = reviewedWake(engine,input);
  const source = engine.session(target.sessionId);
  if (source.provider === 'antigravity') {
    if (!engine.antigravityQueue) throw Error('The Antigravity queue is offline.');
    engine.antigravityQueue.allowHeld(group,message,target);
  } else {
    const {channels} = services;
    if (source.provider !== 'codex' && !channels.isConnected(source.id) && !channels.canQueue?.(source.id))
      throw Error('The original delivery route is unavailable. Check the connection before approving.');
    admitPeerWake(engine,message,target,{ownerOnce:true});
    try { await submitWake(services,group,message,target,source); }
    catch(error) { dispatchError(target,error); }
  }
  message.notice = messageDelivery(message).warning ?? null;
  engine.store.save();
  return {requestId:target.requestId, status:target.nativeQueue?.state ?? target.status, state:deliveryState(target)};
}

// An exact fetch by this recipient supersedes its pending notification.
// Never infer a fetch from an owner read, room preview or another member.
export function noteWaitingFetch(engine,binding,reference) {
  const {store}=engine;
  const waiting=store.data.pendingQuietWakes;
  if (!waiting || !binding?.sessionId) return;
  const id=createHash('sha256').update(reference.id+reference.messageId+binding.sessionId).digest('hex');
  const entry=waiting[id];
  if (!entry || entry.id!==reference.id || entry.messageId!==reference.messageId) return;
  const group=engine.discussions.group(entry.id);
  const message=group.messages.find(m=>m.id===entry.messageId);
  const target=message?.targets?.[0];
  if (target?.status!=='waiting-for-quiet-interval'||target.requestId!==id||
      target.sessionId!==binding.sessionId || messageReference(group,message).sha256!==reference.sha256) return;
  delete waiting[id];
  finishWait(target,'message fetched; not dispatched');
  message.notice=messageDelivery(message).warning??null;
  store.save();
}

function finishWait(target,status){
  delete target.retryAt;
  delete target.waitingForHook;
  delete target.reasonCode;
  delete target.reason;
  delete target.deliveryMode;
  target.status=status;
}

// Process at most one waiting reference per tick on the existing companion
// clock. A target is never rediscovered by scanning historical room posts.
export async function advanceQuietWake(engine,services) {
  const {store}=engine, waiting=store.data.pendingQuietWakes;
  if(!waiting||store.batching||!engine.dispatchAllowed())return;
  const now=engine.clock();
  let id;
  for(const [key,item] of Object.entries(waiting)){
    const due=item.checkedAt??item.retryAt;
    if(due<=now && (!id || due<(waiting[id].checkedAt??waiting[id].retryAt)))id=key;
  }
  if(!id)return;
  const entry=waiting[id];
  const group=store.data.discussions.find(g=>g.id===entry.id);
  const message=group?.messages.find(m=>m.id===entry.messageId);
  const target=message?.targets?.[0];
  if(target?.requestId!==id||target.status!=='waiting-for-quiet-interval'){
    delete waiting[id];store.save();return;
  }
  let source;
  try{
    if(canReleaseQuietWake(engine,group,message,entry)){
      const s=engine.session(target.sessionId);
      if(s.provider==='codex'||services.channels.isConnected(s.id)) source=s;
      else if(services.channels.canQueue?.(s.id)){
        // A Claude Stop hook is consumed on first use. Keep the original
        // reference eligible for fetch/reply suppression until it rearms.
        entry.checkedAt=now+5000;
        if(!target.waitingForHook){
          target.waitingForHook=true;
          message.notice=messageDelivery(message).warning;
        }
        return;
      }
    }
  }catch{ /* inactive membership or route */ }
  delete waiting[id];
  if(!source){
    finishWait(target,'no longer eligible; not dispatched');
  }else{
    const before={...target};
    finishWait(target,'dispatch-allocated');
    delete target.undispatched;
    target.quietQueueOnly=true;
    let admitted;
    try{
      // Persist removal and the normal budget reservation before transport.
      // A newer reservation can move this same reference to a later tick.
      admitted=admitPeerWake(engine,message,target,{deferCooldown:true});
      if(target.status==='waiting-for-quiet-interval')
        waiting[id]={...entry,checkedAt:undefined,retryAt:target.retryAt};
      // Limits may have been disabled while the request waited. The
      // allocation still needs its own durable fence in that case.
      if(admitted&&store.data.deliveryPolicy?.settings?.enabled===false)store.save();
    }catch(error){
      delete target.quietQueueOnly;
      Object.assign(target,before);
      waiting[id]=entry;
      throw error;
    }
    if(admitted){
      try{await submitWake(services,group,message,target,source);}
      catch(error){dispatchError(target,error);}
    }
  }
  message.notice=messageDelivery(message).warning??null;
  store.save();
}
