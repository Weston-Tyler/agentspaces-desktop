// Owner preference for this companion. Never expose the reservation ledger to a
// participant. Only the original discussion owns the text and delivery receipt.
import {createHash} from 'node:crypto';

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

export function deliveryPolicy(engine) {
  const now = engine.clock();
  const {settings,date,reservations,reasons} = snapshot(engine,now);
  const reserved = reservations.filter(r=>r.at >= Math.floor(now/day)*day).length;
  // Keep only the effective settings on disk. Custom edits, rollbacks and
  // older clients cannot leave behind a profile name that no longer applies.
  const profile = Object.keys(profiles).find(name =>
    Object.keys(profiles[name]).every(key => profiles[name][key] === settings[key])) ?? 'custom';
  return {...settings,profile,profiles,date,reserved,remaining:Math.max(0,settings.dailyLimit-reserved),
    suppressed:Object.values(reasons).reduce((a,b)=>a+b,0),reasons};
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
export function admitPeerWake(engine,message,target,{requireBudget=false,ownerOnce=false}={}) {
  const peerPolicy = !ownerOnce && !requireBudget;
  if (peerPolicy && (!message.source?.sessionId || message.nativeOwnerDecision || message.continuation)) return true;
  const now = engine.clock();
  const state = snapshot(engine,now);
  const {settings,reservations,reasons} = state;
  if (peerPolicy && settings.enabled !== true) return true;
  const {recipient,fingerprint,duplicate} = wakeReservation(message,target,reservations,now);
  const broad = isBroad(message,target);
  const today = reservations.filter(r=>r.at >= Math.floor(now/day)*day);
  let reason;
  if (broad && settings.digestBroadcasts) reason = 'quiet_broadcast';
  else if (duplicate) reason = 'quiet_duplicate';
  else if (today.length >= settings.dailyLimit) reason = 'quiet_daily_limit';
  else if (today.filter(r=>r.recipient===recipient).length >= settings.perThreadLimit) reason = 'quiet_thread_limit';
  else if (reservations.some(r=>r.recipient===recipient && now-r.at < settings.cooldownMinutes*60000))
    reason = 'quiet_cooldown';

  if (ownerOnce) {
    // Attach the audit receipt and consume the exception before touching the
    // transport. Never reopen a target on a timeout or uncertain submission.
    const reasonCode = wakeHoldReason(message,target);
    if (!reasonCode || target.wakeException || reason === 'quiet_duplicate')
      throw Error('This notification is ineligible or already reserved.');
    const prior = {...target};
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
