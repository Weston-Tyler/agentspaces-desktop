import {createHash} from 'node:crypto';
import {INBOX_PROVIDERS} from './agent-selection.mjs';
import {messageReference, conversationDestination} from './agent-message.mjs';
import {deliveryState} from './delivery-review.mjs';

const inboxTarget = (message, id) => message.targets?.find(t =>
  t.sessionId === id && t.status === 'available-in-native-inbox');

// Called only on completion of an exact message response. Reading a preview
// or receiving a notification never marks a message as fetched.
export function noteLaneInboxFetch(engine, binding, reference) {
  if (!binding || !reference || engine.store.batching) return;
  let caller, room;
  try {
    caller = engine.discussions.participant(binding);
    if (!INBOX_PROVIDERS.includes(caller.provider)) return;
    room = engine.discussions.group(reference.id);
    if (!engine.discussions.context(room.id, binding).available) return;
  } catch { return; }
  const message = room.messages.find(m => m.id === reference.messageId);
  if (!message || message.synthetic || message.source && !engine.discussions.allowed(message.source)) return;
  const target = inboxTarget(message, caller.id);
  const reply = message.replyTo && message.source?.sessionId !== caller.id &&
    room.messages.some(parent => parent.id === message.replyTo && parent.source?.sessionId === caller.id);
  if ((!target && !reply) || target?.nativeQueue?.exactFetch ||
      room.inboxFetches?.[caller.id]?.[message.id] === reference.sha256 ||
      messageReference(room, message).sha256 !== reference.sha256) return;
  room.inboxFetches ??= {};
  room.inboxFetches[caller.id] ??= {};
  room.inboxFetches[caller.id][message.id] = reference.sha256;
  engine.store.save();
}

function iso(value, now) {
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && ms > 0 && ms <= now ? new Date(ms).toISOString() : null;
}

function observeWake(data, room, message, target, member, row, now) {
  const id = target.requestId;
  const postedAt = iso(message.at, now);
  if (!id || !postedAt || (target.destination ?? conversationDestination(room,message)) !== 'main' ||
      id !== createHash('sha256').update(room.id+message.id+member.sessionId).digest('hex')) return;
  let status, acceptedAt = null, accepted = null, at = postedAt;
  if (INBOX_PROVIDERS.includes(member.provider)) {
    const queue = target.nativeQueue;
    if (member.provider !== 'antigravity' || !queue || target.status !== 'available-in-native-inbox') return;
    if (queue.digest !== messageReference(room,message).sha256) return;
    at = iso(queue.at, now);
    if (!at) return;
    status = queue.state;
    if (status === 'accepted') { accepted = true; acceptedAt = at; }
    if (['held','fetched','cancelled'].includes(status)) accepted = false;
  } else {
    const codex = data.codexDiscussionNativeReceipts?.[id];
    const channel = data.channelReceipts?.[id];
    const effect = data.codexDiscussionDeliveries?.[id];
    const same = r => r.sessionId === member.sessionId && r.messageId === message.id && r.discussionId === room.id;
    const mismatch = effect && !same(effect) ||
      codex && (member.provider !== 'codex' || codex.clientId !== id ||
        codex.nativeThreadId !== member.nativeThreadId || codex.host && codex.host !== member.host) ||
      channel && (member.provider !== 'claude' || channel.requestId !== id ||
        channel.nativeThreadId !== member.nativeThreadId || !same(channel));
    status = mismatch ? 'unknown' : deliveryState(target, effect, codex, channel);
    if (!mismatch) {
      acceptedAt = iso(codex?.acceptedAt ?? channel?.acceptedAt, now);
      at = acceptedAt ?? iso(codex?.preparedAt ?? channel?.at, now) ?? postedAt;
      if (acceptedAt || status === 'accepted' || status.startsWith('turn-')) accepted = true;
      if (['not-sent','digest','cancelled'].includes(status)) accepted = false;
      // A steering target can be an unrelated, already running turn.
      if (codex?.deliveryMode === 'queue' && codex.nativeTurnId) {
        const started = iso(codex.turnStartedAt, now), ended = iso(codex.turnEndedAt, now);
        if (started && started > (row.lastTurnStartedAt ?? '')) row.lastTurnStartedAt = started;
        if (ended && ended > (row.lastTurnEndedAt ?? '')) row.lastTurnEndedAt = ended;
      }
    }
  }
  if (!row.lastWake || at >= row.lastWake.at)
    row.lastWake = {status, accepted, at, acceptedAt, discussionId:room.id, messageId:message.id};
}

// One scan of authorized shared rooms per query, irrespective of page size.
// Do not join a room while projecting a lane or reveal hidden room counts.
export function laneDeliveries(engine, binding, sources, now) {
  const evidence = new Map(sources.map(s => [s.id, {
    lastWake:null, lastTurnStartedAt:null, lastTurnEndedAt:null,
    unreadInboxCount:INBOX_PROVIDERS.includes(s.provider) ? 0 : null,
  }]));
  const data = engine.store?.data;
  for (const room of data?.discussions ?? []) {
    if (!room.members.some(m => evidence.has(m.sessionId))) continue;
    if (binding && !room.members.some(m => m.sessionId === binding.sessionId)) continue;
    const profile = engine.workspace.index.profile;
    if (!room.members.every(m => m.account === profile.account && m.scopeId === profile.id)) continue;
    try {
      if (!engine.discussions.context(room.id, binding ?? {sessionId:room.members[0].sessionId}).available) continue;
    } catch { continue; }
    const members = new Map(room.members.map(m => [m.sessionId,m]));
    const authors = new Map(room.messages.map(m => [m.id,m.source?.sessionId]));
    for (const message of room.messages) {
      if (message.synthetic || message.source && !engine.discussions.allowed(message.source)) continue;
      const inbox = new Set();
      const parent = authors.get(message.replyTo);
      if (parent && parent !== message.source?.sessionId) inbox.add(parent);
      for (const target of message.targets ?? []) {
        const member = members.get(target.sessionId), row = evidence.get(target.sessionId);
        if (!member || !row) continue;
        if (target.status === 'available-in-native-inbox') inbox.add(target.sessionId);
        observeWake(data, room, message, target, member, row, now);
      }
      for (const id of inbox) {
        const row = evidence.get(id);
        if (!members.has(id) || !row || row.unreadInboxCount === null) continue;
        const queue = inboxTarget(message,id)?.nativeQueue;
        const fetched = queue?.exactFetch ? queue.digest : room.inboxFetches?.[id]?.[message.id];
        if (!fetched || fetched !== messageReference(room,message).sha256) row.unreadInboxCount++;
      }
    }
  }
  return evidence;
}
