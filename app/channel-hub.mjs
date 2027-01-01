import {replyFallbackFor} from './reply-fallback.mjs';
import {formatAgentMessage,contributionReceipt,conversationDestination,messageReference} from './agent-message.mjs';
import {recipientReply} from './delivery-review.mjs';
import { createHash } from "node:crypto";

const fail = code => Object.assign(new Error(code), { code });
const boundary = session => ({ account: session.account, project: session.project, scopeId: session.scopeId ?? null, host: session.host ?? "local" });
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function channelReceiptMatches(receipt, session, message) {
  if (!receipt?.boundary || !receipt.sessionId || !receipt.messageId || !receipt.discussionId) return false;
  const {sessionId, discussionId, messageId} = receipt;
  return session?.provider === 'claude' && (session.sessionId ?? session.id) === sessionId &&
    (session.nativeThreadId ?? session.id) === receipt.nativeThreadId &&
    digest(boundary(session)) === digest(receipt.boundary) && message?.id === messageId &&
    receipt.inputHash === digest({sessionId, discussionId, messageId, text:message.text});
}

// Only an unsent peer notification may be superseded. Keep owner messages,
// explicitly approved wakes and all allocated/uncertain effects intact.
function pendingPeer(receipt, group, message) {
  const target = message.targets?.[0];
  if (receipt.status !== 'waiting-for-native-transport' || target?.status !== receipt.status ||
      message.targets.length !== 1 || target.sessionId !== receipt.sessionId ||
      !message.source?.sessionId || message.source.sessionId === receipt.sessionId ||
      message.synthetic || message.nativeOwnerDecision || message.continuation || message.businessNotice ||
      message.nativeSideReply || target.implicitSubscription || target.wakeException ||
      target.destination !== 'main' || target.requestId !== receipt.requestId ||
      receipt.requestId !== createHash('sha256').update(group.id+message.id+receipt.sessionId).digest('hex') ||
      [receipt,target].some(r => r.transportKind || r.acceptedAt || r.replyAt || r.replyDeliveryId ||
        r.replyMessageId || r.uncertainOutcome || r.queuedSubmissionId || r.nativeTurnId)) return false;
  return true;
}

export class ChannelHub {
  constructor(engine, {deliveryTimeoutMs=3000} = {}) {
    if (!Number.isInteger(deliveryTimeoutMs)||deliveryTimeoutMs<10||deliveryTimeoutMs>10000) throw fail("invalid_channel_delivery_timeout");
    this.deliveryTimeoutMs=deliveryTimeoutMs;
    this.engine = engine;
    this.connections = new Map(); this.flushing = new Map();
    engine.store.data.channelTransports ??= {};
    engine.store.data.channelReceipts ??= {};
  }
  validate(binding, discussionId) {
    if (!binding || !Object.values(this.engine.store.data.connectors).some(item => item === binding)) throw fail("channel_connector_revoked");
    const session = this.engine.session(binding.sessionId), grant = this.engine.permissions(session);
    if (session.provider !== "claude" || session.project !== binding.project || session.account !== binding.account || (session.scopeId ?? null) !== (binding.scopeId ?? null)) throw fail("channel_binding_stale");
    if (!grant.enrolled || !grant.retrieve || !grant.share) throw fail("channel_participation_grant_denied");
    if (discussionId) this.engine.discussions.context(discussionId, binding);
    return session;
  }
  connect(binding, send, { kind = 'channel', close } = {}) {
    this.validate(binding);
    if (typeof send !== "function") throw fail("channel_transport_required");
    if (!['channel', 'async-hook'].includes(kind)) throw fail('native_transport_kind_invalid');
    const previous = this.connections.get(binding.sessionId);
    const connection = { binding, send, kind, close };
    this.connections.set(binding.sessionId, connection);
    previous?.close?.();
    // Retain only a reference to an already admitted connector, never its token.
    const connectorKey = Object.entries(this.engine.store.data.connectors).find(([, value]) => value === binding)?.[0];
    this.engine.store.data.channelTransports[binding.sessionId] = { connectorKey, kind };
    this.engine.store.save();
    void this.flush(binding.sessionId).catch(() => {});
    return { close: () => { if (this.connections.get(binding.sessionId) === connection) this.connections.delete(binding.sessionId); } };
  }
  isConnected(sessionId) {
    const connection = this.connections.get(sessionId);
    if (!connection) return false;
    try { this.validate(connection.binding); return true; }
    catch { this.connections.delete(sessionId); return false; }
  }
  transportKind(sessionId) {
    return this.isConnected(sessionId) ? this.connections.get(sessionId).kind : null;
  }
  knownBinding(sessionId) {
    let key = this.engine.store.data.channelTransports[sessionId]?.connectorKey;
    if (!key) {
      const source = this.engine.session(sessionId);
      if (this.engine.store.data.nativeAutomaticInstallations?.[source.host + ':claude']?.hookWakeInstalled === true)
        key = Object.values(this.engine.store.data.nativeSourceBindings ?? {}).find(row => row.identity?.sessionId === sessionId)?.connectorKey;
    }
    const binding = this.engine.store.data.connectors[key];
    if (!binding || binding.sessionId !== sessionId) throw fail('native_channel_not_connected');
    this.validate(binding); return binding;
  }
  canQueue(sessionId) {
    try { this.knownBinding(sessionId); return true; } catch { return false; }
  }
  health() {
    const receipts = Object.values(this.engine.store.data.channelReceipts);
    return { connected: [...this.connections.keys()].filter(id => this.isConnected(id)).length,
      waiting: receipts.filter(receipt => receipt.status === 'waiting-for-native-transport').length,
      uncertain: receipts.filter(receipt => ['dispatch-allocated', 'uncertain-native-transport'].includes(receipt.status)).length };
  }
  message(receipt, binding) {
    this.validate(binding, receipt.discussionId);
    const group = this.engine.discussions.group(receipt.discussionId);
    const message = group.messages.find(item => item.id === receipt.messageId);
    if (!message) throw fail('channel_message_parent_unknown');
    let root = message, depth = 0; const seen = new Set();
    while (root) {
      if (root.source) this.engine.discussions.context(group.id, { sessionId: root.source.sessionId });
      if (!root.replyTo) break;
      if (seen.has(root.id) || depth++ > 100) throw fail('channel_message_ancestry_invalid');
      seen.add(root.id); root = group.messages.find(item => item.id === root.replyTo);
    }
    const policy = this.engine.discussions.policy(group);
    if (!root || root.synthetic || depth > policy.maxForwardHops || (root.source && (!policy.agentInitiation || group.messages.indexOf(message) < (group.policy?.agentInitiationFromMessage ?? 0)))) throw fail('channel_room_policy_changed');
    return message;
  }
  checkedMessage(receipt, binding) {
    const message = this.message(receipt, binding);
    if (!channelReceiptMatches(receipt, this.engine.session(binding.sessionId), message))
      throw fail('channel_message_content_mismatch');
    return message;
  }
  noteWaitingFetch(binding, reference) {
    if (!binding?.sessionId || !reference?.id || !reference.messageId || !reference.sha256) return;
    const requestId = createHash('sha256').update(reference.id+reference.messageId+binding.sessionId).digest('hex');
    const receipt = this.engine.store.data.channelReceipts[requestId];
    if (receipt?.status !== 'waiting-for-native-transport' || receipt.requestId !== requestId ||
        receipt.discussionId !== reference.id || receipt.messageId !== reference.messageId ||
        receipt.sessionId !== binding.sessionId) return;
    let message;
    try { message = this.checkedMessage(receipt, binding); } catch { return; }
    const group = this.engine.discussions.group(reference.id);
    if (pendingPeer(receipt,group,message) && messageReference(group,message).sha256 === reference.sha256)
      this.update(receipt, 'message fetched; not dispatched');
  }
  update(receipt, status) {
    receipt.status = status;
    // Transport acknowledgement only. A native turn requires separate evidence.
    if(status==='delivered-to-native-transport') receipt.acceptedAt=new Date(this.engine.clock()).toISOString();
    const message = this.engine.discussions.group(receipt.discussionId).messages.find(item => item.id === receipt.messageId);
    const target = message?.targets?.find(item => item.sessionId === receipt.sessionId);
    if (target) {
      target.status = status;
      if (status.endsWith('; not dispatched')) target.undispatched = true;
    }
    this.engine.store.save();
  }
  async deliver({ sessionId, discussionId, messageId, text, requestId }, {waitForTransport=true} = {}) {
    if (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{8,128}$/.test(requestId) || typeof text !== "string" || !text.trim() || text.length > 8000) throw fail("invalid_channel_delivery");
    const binding = this.connections.get(sessionId)?.binding ?? this.knownBinding(sessionId);
    const session = this.validate(binding, discussionId);
    const hash = digest({ sessionId, discussionId, messageId, text });
    const receipts = this.engine.store.data.channelReceipts, existing = receipts[requestId];
    if (existing) {
      if (existing.inputHash !== hash) throw fail("channel_request_id_collision");
      return { ...existing, duplicate: true, replayed: false };
    }
    const receipt = { requestId, sessionId, nativeThreadId: session.nativeThreadId ?? session.id, discussionId, messageId, inputHash: hash, boundary: boundary(session),
      status: "waiting-for-native-transport", attribution: "connector-bound; native turn not verified", retryAllowed: false, at: new Date(this.engine.clock()).toISOString() };
    const message = this.message(receipt, binding);
    // The room already owns the text. Reconnect may only recover that exact
    // persisted message, not an unrecorded or subsequently edited payload.
    if (message.text !== text) throw fail('channel_message_content_mismatch');
    if (Object.values(receipts).filter(item=>item.status==='waiting-for-native-transport').length >= 1000) throw fail("channel_inbox_capacity_busy");
    receipts[requestId] = receipt; this.engine.store.save();
    if (this.connections.has(sessionId)) {
      const delivery=this.sendPending(receipt);
      if(waitForTransport) await delivery;
      else void delivery.catch(()=>{}); // The durable receipt owns uncertain acceptance; never replay it.
    }
    return { ...receipt };
  }
  async sendPending(receipt) {
    // Change this durable state before calling transport, including a transport
    // that throws synchronously. Never retry an allocated/uncertain send.
    if (receipt.status !== 'waiting-for-native-transport' || this.engine.dispatchAllowed?.() === false) return;
    const connection = this.connections.get(receipt.sessionId); if (!connection) return;
    let message;
    try {
      message = this.checkedMessage(receipt, connection.binding);
    } catch { this.update(receipt, 'channel-access-changed; not dispatched'); return; }
    const group = this.engine.discussions.group(receipt.discussionId);
    if (pendingPeer(receipt,group,message)) {
      if (conversationDestination(group,message) !== 'main') {
        this.update(receipt, 'channel-access-changed; not dispatched'); return;
      }
      const member = group.members.find(m => m.sessionId === receipt.sessionId);
      if (group.messages.some(answer => answer.replyTo === message.id && recipientReply(answer,member) &&
          this.engine.discussions.allowed(answer.source))) {
        this.update(receipt, 'recipient replied; not dispatched'); return;
      }
    }
    // A native async wake hook exits after one notification. Consume it only
    // after validation, before any asynchronous send can admit a second effect.
    if (connection.kind === 'async-hook') this.connections.delete(receipt.sessionId);
    receipt.transportKind = connection.kind;
    this.update(receipt, 'dispatch-allocated');
    try {
      let timer;
      try {
        await Promise.race([
          Promise.resolve(connection.send({ content: formatAgentMessage({group:this.engine.discussions.group(receipt.discussionId),message,requestId:receipt.requestId,replyMode:'channel',maxLength:8000,origin:this.engine.companionAddress,replyFallback:replyFallbackFor(this.engine,this.engine.session(receipt.sessionId),{discussionId:receipt.discussionId,messageId:receipt.messageId,requestId:receipt.requestId})}), meta: { request_id: receipt.requestId, discussion_id: receipt.discussionId, message_id: receipt.messageId } })),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(fail('channel_transport_ack_timeout')),this.deliveryTimeoutMs);}),
        ]);
      } finally { clearTimeout(timer); }
      this.update(receipt, 'delivered-to-native-transport');
    } catch {
      this.update(receipt, 'uncertain-native-transport');
      throw Object.assign(fail('channel_transport_delivery_uncertain'), { uncertainOutcome: true, receipt: { ...receipt } });
    }
  }
  flush(sessionId) {
    if (this.flushing.has(sessionId)) return this.flushing.get(sessionId).then(() => this.flush(sessionId));
    const run = Promise.resolve().then(async () => {
      for (const receipt of Object.values(this.engine.store.data.channelReceipts)) {
        if (receipt.sessionId !== sessionId || receipt.status !== 'waiting-for-native-transport') continue;
        try { await this.sendPending(receipt); } catch { break; }
      }
    }).finally(() => this.flushing.delete(sessionId));
    this.flushing.set(sessionId, run); return run;
  }
  reply({ requestId, discussionId, text, nativeTurnId, deliveryId }, binding) {
    this.validate(binding, discussionId);
    const receipt = this.engine.store.data.channelReceipts[requestId];
    if (!receipt || receipt.sessionId !== binding.sessionId || receipt.discussionId !== discussionId) throw fail("channel_reply_request_source_mismatch");
    if (["dispatch-allocated", "waiting-for-native-transport"].includes(receipt.status) || receipt.status.endsWith("; not dispatched")) throw fail("channel_request_not_delivered");
    this.engine.discussions.contribute({ id: discussionId, text, nativeTurnId: nativeTurnId ?? "unreported", deliveryId, replyTo: receipt.messageId }, binding);
    const group=this.engine.discussions.group(discussionId),message=group.messages.find(item=>item.deliveryId===deliveryId);
    const view=contributionReceipt(group,message);
    receipt.replyDeliveryId = deliveryId;
    receipt.replyAt = new Date().toISOString();
    receipt.status = "native-participant-contributed";
    receipt.nativeTurnAttribution = nativeTurnId ? "self-reported; not verified" : "unreported; not verified";
    this.engine.store.save();
    return { discussion: view, receipt: { ...receipt }, attribution: receipt.nativeTurnAttribution };
  }
}
