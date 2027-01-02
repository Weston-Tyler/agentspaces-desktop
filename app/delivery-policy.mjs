// Owner preference for this companion. Never expose the reservation ledger to a
// participant. Only the original discussion owns the text and delivery receipt.
import {createHash} from 'node:crypto';
import {canonicalParticipant} from './agent-selection.mjs';

const profiles = Object.freeze({
  active:Object.freeze({enabled:true,dailyLimit:150,perThreadLimit:30,cooldownMinutes:1,digestBroadcasts:true}),
  'high-volume':Object.freeze({enabled:true,dailyLimit:500,perThreadLimit:100,cooldownMinutes:0,digestBroadcasts:true}),
});
// A partial preference written by an older version must not silently grant
// more wakes. Only a workspace without a saved policy takes the new default.
const legacyDefaults = Object.freeze({
  enabled:false, dailyLimit:24, perThreadLimit:4, cooldownMinutes:10, digestBroadcasts:true,
});
const maxima = {dailyLimit:500, perThreadLimit:100, cooldownMinutes:1440};
const day = 86400000;
const duplicateWindow = 10 * 60000;
const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

export const quietReasons = Object.freeze({
  quiet_broadcast:'Broadcast saved for the room digest',
  quiet_duplicate:'Same notification already reserved within ten minutes',
  quiet_daily_limit:'Daily wake allowance reached',
  quiet_thread_limit:'Daily wake allowance for this thread reached',
  quiet_cooldown:'Thread is inside its quiet interval',
});

function snapshot(engine, now) {
  const saved = engine.store.data.deliveryPolicy;
  const settings = saved ? {...legacyDefaults, ...saved.settings} : {...profiles.active};
  const start = Math.floor(now / day) * day;
  const date = new Date(start).toISOString().slice(0,10);
  // Carry yesterday's reservations only as far as needed for a quiet interval
  // that can straddle UTC midnight. Changes in preference never reset counters.
  const reservations = (saved?.reservations ?? []).filter(r=>r.at > now-day);
  const reasons = saved?.date === date ? {...saved.reasons} : {};
  return {settings,date,reservations,reasons};
}

function profileFor(settings) {
  // Keep only the effective settings on disk. Custom edits, rollbacks and
  // older clients cannot leave behind a profile name that no longer applies.
  return Object.keys(profiles).find(name =>
    Object.keys(profiles[name]).every(key => profiles[name][key] === settings[key])) ?? 'custom';
}

export function deliveryPolicy(engine) {
  const now = engine.clock();
  const {settings,date,reservations,reasons} = snapshot(engine,now);
  const reserved = reservations.filter(r=>r.at >= Math.floor(now/day)*day).length;
  return {...settings,profile:profileFor(settings),profiles,date,reserved,remaining:Math.max(0,settings.dailyLimit-reserved),
    suppressed:Object.values(reasons).reduce((a,b)=>a+b,0),reasons};
}

// Both admission and the read-only view use the same UTC window, cooldown
// and priority. Broadcast and duplicate checks require an actual message.
function allowance({settings,reservations},recipient,now) {
  const start = Math.floor(now/day)*day;
  const today = reservations.filter(r=>r.at >= start);
  const received = today.filter(r=>r.recipient===recipient);
  const interval = settings.cooldownMinutes*60000;
  let cooldownUntil = null;
  for (const r of reservations) {
    if (r.recipient===recipient && now-r.at < interval)
      cooldownUntil = Math.max(cooldownUntil ?? -Infinity,r.at+interval);
  }
  let reason;
  if (today.length >= settings.dailyLimit) reason = 'quiet_daily_limit';
  else if (received.length >= settings.perThreadLimit) reason = 'quiet_thread_limit';
  else if (cooldownUntil !== null) reason = 'quiet_cooldown';
  return {reason,cooldownUntil,resetsAt:start+day,dailyRemaining:Math.max(0,settings.dailyLimit-today.length),
    perThreadRemaining:Math.max(0,settings.perThreadLimit-received.length)};
}

// A receipt already has a permitted recipient. A separate participant query
// also needs the caller's discovery boundary. Recheck revocations in both cases.
export function wakeBudget(engine,sessionId,caller) {
  let source;
  try {
    source = engine.session(sessionId);
    if (!source.fixture && !canonicalParticipant(source)) return;
    if (caller) {
      if (caller.scopeId && source.scopeId !== caller.scopeId) return;
      engine.discussions.sharingBoundary(caller,[sessionId]);
    } else {
      const grant = engine.permissions(source);
      if (!grant.enrolled || !grant.retrieve || !grant.share) return;
    }
  } catch { return; }

  const now = engine.clock(), state = snapshot(engine,now);
  const {enabled,dailyLimit,perThreadLimit,cooldownMinutes,digestBroadcasts} = state.settings;
  const {reason,cooldownUntil,resetsAt,dailyRemaining,perThreadRemaining} = allowance(state,hash(sessionId),now);
  // These describe notification reservations only. They make no assertion
  // about an opted-in queue, a connected transport, admission or actual usage.
  const scope = source.provider === 'antigravity' ? 'antigravity-native-queue'
    : source.provider === 'grok' ? 'inbox-only' : 'peer-notifications';
  const applies = scope === 'antigravity-native-queue' || (scope === 'peer-notifications' && enabled === true);
  const status = scope === 'inbox-only' ? 'inbox-only' : !applies ? 'disabled' : reason ?? 'within-limits';
  return {scope,enabled,profile:profileFor(state.settings),applies,status,
    dailyLimit,dailyRemaining,perThreadLimit,perThreadRemaining:applies ? perThreadRemaining : null,
    cooldownMinutes,cooldownUntil:applies && cooldownUntil !== null ? new Date(cooldownUntil).toISOString() : null,
    digestBroadcasts,duplicateWindowMinutes:duplicateWindow/60000,
    observedAt:new Date(now).toISOString(),resetsAt:new Date(resetsAt).toISOString()};
}

export function readWakeBudget(engine,binding,options={}) {
  const caller = engine.discussions.participant(binding);
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key=>key!=='sessionId') ||
      options.sessionId !== undefined && (typeof options.sessionId !== 'string' ||
        !options.sessionId.trim() || options.sessionId.length > 300))
    throw Object.assign(Error('Invalid wake budget query'),{code:'wake_budget_invalid'});
  const budget = wakeBudget(engine,options.sessionId ?? caller.id,caller);
  if (!budget) throw Object.assign(Error('Wake budget unavailable for this chat'),{code:'wake_budget_unavailable'});
  return budget;
}

function persist(store,state) {
  if (store.batching) throw Error('Quiet delivery requires a durable save');
  const old = store.data.deliveryPolicy;
  store.data.deliveryPolicy = state;
  try { store.save(); } catch (error) {
    if (old === undefined) delete store.data.deliveryPolicy;
    else store.data.deliveryPolicy = old;
    throw error;
  }
}

export function changeDeliveryPolicy(engine,input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).length)
    throw Error('Choose at least one quiet delivery setting');
  const state = snapshot(engine,engine.clock());
  if (Object.hasOwn(input,'profile')) {
    if (Object.keys(input).length !== 1 || typeof input.profile !== 'string' || !Object.hasOwn(profiles,input.profile))
      throw Error('Choose only one available wake profile');
    state.settings = {...profiles[input.profile]};
  } else {
    for (const [key,value] of Object.entries(input)) {
      if (!Object.hasOwn(legacyDefaults,key)) throw Error('Unknown quiet delivery setting');
      if (typeof legacyDefaults[key] === 'boolean') {
        if (typeof value !== 'boolean') throw Error('Boolean required for '+key);
      } else if (!Number.isInteger(value) || value<0 || value>maxima[key]) {
        throw Error(key+' must be an integer from 0 to '+maxima[key]);
      }
      state.settings[key] = value;
    }
  }
  persist(engine.store,state);
  return deliveryPolicy(engine);
}

function isBroad(message,target) {
  return target.implicitSubscription || message.audienceBroadcast || message.targets.length > 1 ||
    message.deliveryClass === 'broadcast' || /(?:^|\s)@(?:all\b|topic\(|recent\()/i.test(message.text);
}

export function wakeHoldReason(message,target) {
  if (isBroad(message,target)) return;
  if (target.status === 'waiting-for-quiet-interval' && target.reasonCode === 'quiet_cooldown' &&
      target.deliveryMode === 'deferred' && !target.nativeQueue) return 'quiet_cooldown';
  const code = target.status === 'held-for-digest' && target.deliveryMode === 'digest' && !target.nativeQueue
    ? target.reasonCode
    : target.status === 'available-in-native-inbox' && target.nativeQueue?.state === 'held'
      ? target.nativeQueue.reason : null;
  if (['quiet_daily_limit','quiet_thread_limit','quiet_cooldown'].includes(code)) return code;
}

export function wakeReservation(message,target,reservations,now) {
  const recipient = hash(target.sessionId);
  const fingerprint = hash([message.source?.sessionId??'desktop-owner',recipient,target.destination,
    message.replyTo ?? null,message.text.trim()]);
  const duplicate = reservations.some(r=>r.requestId===target.requestId ||
    (r.fingerprint===fingerprint && now-r.at < duplicateWindow));
  return {recipient,fingerprint,duplicate};
}

// Called once, synchronously, after room/grant checks and before a new native
// effect. No wake is inferred from a receipt. Recovery owns the same reservation.
export function admitPeerWake(engine,message,target,{requireBudget=false,ownerOnce=false,deferCooldown=false}={}) {
  const peerPolicy = !ownerOnce && !requireBudget;
  if (peerPolicy && (!message.source?.sessionId || message.nativeOwnerDecision || message.continuation)) return true;
  const now = engine.clock();
  const state = snapshot(engine,now);
  const {settings,reservations,reasons} = state;
  if (peerPolicy && settings.enabled !== true) return true;
  const {recipient,fingerprint,duplicate} = wakeReservation(message,target,reservations,now);
  const broad = isBroad(message,target);
  let reason;
  if (broad && settings.digestBroadcasts) reason = 'quiet_broadcast';
  else if (duplicate) reason = 'quiet_duplicate';
  else {
    const budget = allowance(state,recipient,now);
    reason = budget.reason;
    // Only the original dispatch can create a waiting item. The caller saves
    // it together with the room reference or the sidecar's pending state.
    if (deferCooldown && !ownerOnce && reason==='quiet_cooldown' && !broad &&
        message.source?.sessionId && target.destination==='main' && message.targets?.length===1 &&
        !message.wire?.metadata?.agentSelection && !message.nativeOwnerDecision && !message.continuation &&
        !message.businessNotice && !message.synthetic && !message.nativeSideReply &&
        budget.cooldownUntil < Date.parse(message.at)+day) {
      Object.assign(target,{status:'waiting-for-quiet-interval',deliveryMode:'deferred',
        reasonCode:reason,retryAt:budget.cooldownUntil,undispatched:true});
      return false;
    }
  }

  if (ownerOnce) {
    // Attach the audit receipt and consume the exception before touching the
    // transport. Never reopen a target on a timeout or uncertain submission.
    const reasonCode = wakeHoldReason(message,target);
    if (!reasonCode || target.wakeException || reason === 'quiet_duplicate')
      throw Error('This notification is ineligible or already reserved.');
    const prior = {...target};
    const waiting = engine.store.data.pendingQuietWakes?.[target.requestId];
    if (waiting) delete engine.store.data.pendingQuietWakes[target.requestId];
    delete target.retryAt;
    delete target.waitingForHook;
    target.wakeException = {reasonCode,at:now};
    if (target.nativeQueue) {
      target.nativeQueue = {...target.nativeQueue,state:'pending',at:now};
      delete target.nativeQueue.reason;
    } else {
      target.status = 'dispatch-allocated';
      delete target.reasonCode;
      delete target.reason;
      delete target.deliveryMode;
      delete target.undispatched;
      if (target.destination === 'main') target.quietQueueOnly = true;
    }
    reservations.push({at:now,recipient,fingerprint,requestId:target.requestId});
    try { persist(engine.store,state); }
    catch (error) {
      if (waiting) engine.store.data.pendingQuietWakes[target.requestId]=waiting;
      delete target.wakeException;
      delete target.quietQueueOnly;
      Object.assign(target,prior);
      throw error;
    }
    return true;
  }
  if (reason) {
    reasons[reason] = (reasons[reason] ?? 0) + 1;
    Object.assign(target,{status:'held-for-digest',deliveryMode:'digest',undispatched:true,
      reasonCode:reason,reason:quietReasons[reason]});
  } else {
    if (target.destination === 'main') target.quietQueueOnly = true;
    reservations.push({at:now,recipient,fingerprint,requestId:target.requestId});
  }
  persist(engine.store,state);
  return !reason;
}
