import { MAX_DISCUSSION_MESSAGES } from './discussions.mjs';
import {wakeBudget} from './delivery-policy.mjs';
import {confirmedDeliveryExists,peerDeliveryKey,validDestination} from './agent-message.mjs';
import { canonicalParticipant, INBOX_PROVIDERS, PARTICIPANT_PROVIDERS } from './agent-selection.mjs';
import { REMOTE_HOST } from "./remote-host.mjs";
import { createHash } from "node:crypto";

const DEFAULT_TITLE = "Peer conversation";
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = code => Object.assign(new Error(code), { code });
const pendingByEngine = new WeakMap();

const identityHash=(...peers)=>hash(peers.map(p=>[p.id,p.host,p.provider,p.nativeThreadId,p.account,p.project,p.scopeId]));
function scheduledTime(value) {
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)||
      !Number.isFinite(Date.parse(value))||new Date(value).toISOString()!==(value.includes('.')?value:value.replace('Z','.000Z')))
    throw fail('peer_schedule_time_invalid');
  return new Date(value).toISOString();
}

export class PeerMessaging {
  constructor(engine, { resolveTarget, targetTimeoutMs=8000 } = {}) {
    if (!engine?.discussions || !engine?.store || resolveTarget !== undefined && typeof resolveTarget !== "function") throw fail("invalid_peer_messaging_configuration");
    if(!Number.isInteger(targetTimeoutMs)||targetTimeoutMs<10||targetTimeoutMs>9000)throw fail("invalid_peer_target_timeout");
    Object.assign(this, { engine, resolveTarget, targetTimeoutMs });
    // Private effect receipts protect group/post identity across crashes. They
    // never contain work claims, message text or credentials.
    engine.store.data.peerMessageReceipts ??= {};
    if (!pendingByEngine.has(engine)) pendingByEngine.set(engine, new Map());
    this.pending = pendingByEngine.get(engine);
  }
  validate(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)
      || Object.keys(input).some(key => !["sessionId", "nativeThreadId", "host", "provider", "text", "nativeTurnId", "deliveryId", "title", "discussionId", "destination", "notBefore"].includes(key))
      || !validDestination(input.destination)
      || (input.sessionId !== undefined) === (input.nativeThreadId !== undefined)
      || input.sessionId !== undefined && (typeof input.sessionId !== "string" || !input.sessionId || input.sessionId.length > 300)
      || input.nativeThreadId !== undefined && !UUID.test(input.nativeThreadId ?? "")
      || input.host !== undefined && !["local", REMOTE_HOST].includes(input.host)
      || input.provider !== undefined && !PARTICIPANT_PROVIDERS.includes(input.provider)
      || typeof input.text !== "string" || !input.text.trim() || input.text.length > 8000
      || typeof input.nativeTurnId !== "string" || !input.nativeTurnId || input.nativeTurnId.length > 200
      || !/^[a-zA-Z0-9-]{8,100}$/.test(input.deliveryId ?? "")
      || input.discussionId !== undefined && (typeof input.discussionId !== "string" || !UUID.test(input.discussionId))
      || input.title !== undefined && (typeof input.title !== "string" || !input.title.trim() || input.title.length > 80)) throw fail("bounded_peer_message_required");
    if(input.notBefore!==undefined&&input.destination!=='main')throw fail('peer_schedule_main_required');
    return { ...(input.notBefore!==undefined?{notBefore:scheduledTime(input.notBefore)}:{}),
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : { nativeThreadId: input.nativeThreadId.toLowerCase() }),
      ...(input.host !== undefined ? { host: input.host } : {}), ...(input.provider !== undefined ? { provider: input.provider } : {}),
      ...(input.destination ? {destination:input.destination} : {}),
      text: input.text, nativeTurnId: input.nativeTurnId, deliveryId: input.deliveryId,
      ...(input.discussionId !== undefined ? { discussionId: input.discussionId.toLowerCase() } : {}),
      ...(input.title !== undefined ? { title: input.title.trim() } : {}) };
  }
  targetAllowed(target, caller) {
    if (!canonicalParticipant(target) || target.id === caller.id) throw fail("eligible_native_peer_required");
    this.engine.discussions.sharingBoundary(caller, [target.id]);
    return target;
  }
  async target(input, caller) {
    let target;
    if (input.sessionId !== undefined) target = this.engine.session(input.sessionId);
    else {
      const matches = this.engine.catalog.filter(source => canonicalParticipant(source)
        && source.nativeThreadId.toLowerCase() === input.nativeThreadId
        && (input.host === undefined || source.host === input.host)
        && (input.provider === undefined || source.provider === input.provider));
      if (matches.length > 1) throw fail("peer_native_identity_ambiguous");
      if (matches.length === 1) target = this.engine.session(matches[0].id);
      else {
        if (!this.resolveTarget) throw fail("peer_target_unavailable");
        const host = input.host ?? caller.host, provider = input.provider ?? caller.provider;
        if (INBOX_PROVIDERS.includes(provider)) throw fail("peer_target_unavailable");
        let observed;
        let timer;
        try { observed = await Promise.race([
          Promise.resolve().then(()=>this.resolveTarget({nativeThreadId:input.nativeThreadId,host,provider})),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(fail('peer_target_unavailable')),this.targetTimeoutMs);}),
        ]); }
        catch { throw fail("peer_target_unavailable"); }
        finally {clearTimeout(timer);}
        const id = typeof observed === "string" ? observed : observed?.sessionId;
        if (typeof id !== "string") throw fail("peer_target_unavailable");
        target = this.engine.session(id);
        if (target.host !== host || target.provider !== provider) throw fail("peer_target_identity_mismatch");
      }
    }
    if (input.nativeThreadId !== undefined && target.nativeThreadId?.toLowerCase() !== input.nativeThreadId
      || input.host !== undefined && target.host !== input.host
      || input.provider !== undefined && target.provider !== input.provider) throw fail("peer_target_identity_mismatch");
    return this.targetAllowed(target, caller);
  }
  visibleToPair(group, caller, target) {
    if (!group.members.some(m => m.sessionId === caller.id) ||
        !group.members.some(m => m.sessionId === target.id)) return false;
    try { return this.engine.discussions.context(group.id, { sessionId: caller.id }).available === true; }
    catch { return false; }
  }
  openForDirect(group, exact) {
    const policy = this.engine.discussions.policy(group);
    return policy.agentInitiation && policy.selfRegistration && group.members.length === 2 &&
      group.messages.length < (exact ? MAX_DISCUSSION_MESSAGES : 100);
  }
  reusable(group, caller, target, exact = false) {
    return this.openForDirect(group, exact) && this.visibleToPair(group, caller, target);
  }
  // A direct message must never acquire a group audience. A title can
  // create a dedicated pair only when it doesn't already name their room.
  selectRoom(request, caller, target) {
    let matched = false, shared = false, selected;
    for (const group of this.engine.store.data.discussions) {
      if (request.discussionId && group.id !== request.discussionId ||
          request.title && group.title !== request.title ||
          !this.visibleToPair(group, caller, target)) continue;
      // A revoked room must look absent even for an exact title guess.
      // A matching group or closed room can also be the intended audience.
      // Never let the available direct room win by silently discarding it.
      if (matched) throw fail("peer_discussion_ambiguous");
      matched = true;
      if (group.members.length > 2) {
        shared = true;
        continue;
      }
      if (!this.openForDirect(group, true)) continue;
      selected = group;
    }
    if (selected) return selected;
    if (shared) throw fail("peer_discussion_requires_contribution");
    if (request.discussionId || matched) throw fail("peer_discussion_no_longer_eligible");
    return null;
  }
  async send(input, binding) {
    const request = this.validate(input), caller = this.engine.discussions.participant(binding);
    const key = peerDeliveryKey(caller.id,request.deliveryId);
    const existing = this.engine.store.data.peerMessageReceipts[key];
    // Older receipts hashed an omitted title as the literal default. Their
    // original room stays authoritative even if it mismatches today's selector.
    if (existing && existing.exactRoom === undefined && request.title === undefined) request.title = DEFAULT_TITLE;
    const fingerprint = hash({ sourceId: caller.id, request });
    if (existing && (existing.sourceId !== caller.id || existing.fingerprint !== fingerprint)) throw fail("peer_delivery_id_conflict");
    const pending = this.pending.get(key);
    if (pending) {
      if (pending.fingerprint !== fingerprint) throw fail("peer_delivery_id_conflict");
      return pending.operation;
    }
    const operation = this.perform(request, binding, caller, key, fingerprint);
    this.pending.set(key, { fingerprint, operation });
    try { return await operation; }
    finally { if (this.pending.get(key)?.operation === operation) this.pending.delete(key); }
  }
  // A future direct message is a private draft. Do not create a room, notify
  // the peer or spend budget until the clock and the original grants allow it.
  defer(request,binding,caller,target,key,receipt) {
    const now=this.engine.clock(), due=Date.parse(request.notBefore);
    if(due<=now || due-now>7*86400000) throw fail('peer_schedule_time_invalid');
    const store=this.engine.store, drafts=store.data.scheduledPeerMessages??={};
    if(store.batching || Object.keys(drafts).length>=200) throw fail('peer_schedule_capacity');
    const connectorKey=Object.keys(store.data.connectors).find(k=>store.data.connectors[k]===binding);
    if(!connectorKey)throw fail('peer_schedule_binding_required');
    const identity=identityHash(caller,target);
    drafts[key]={request,connectorKey,identity,pinnedDiscussionId:receipt.discussionId};
    Object.assign(receipt,{state:'scheduled',notBefore:request.notBefore});
    store.data.peerMessageReceipts[key]=receipt;
    try{store.save();}
    catch(error){delete drafts[key];delete store.data.peerMessageReceipts[key];throw error;}
    return this.scheduledView(receipt,false);
  }
  scheduledView(receipt,duplicate=true) {
    const {sourceId,deliveryId,notBefore,targetSessionId,state}=receipt;
    const budget=wakeBudget(this.engine,targetSessionId,this.engine.session(sourceId));
    return {deliveryId,targetSessionId,state,notBefore,duplicate,willStartTurn:false,
      ...(receipt.discussionId ? {discussionId:receipt.discussionId} : {}),
      posting:{notificationStatus:state,roomPosted:false,willStartTurn:false,wakeRequested:false,
        ...(budget?{wakeBudget:budget}:{}),nativeAnswerConfirmed:false,workExecution:'not-attested'}};
  }
  closeDraft(key,state) {
    const store=this.engine.store, receipt=store.data.peerMessageReceipts[key];
    const old=store.data.scheduledPeerMessages[key];
    delete store.data.scheduledPeerMessages[key];
    receipt.state=state;
    try{store.save();}
    catch(error){store.data.scheduledPeerMessages[key]=old;receipt.state='scheduled';throw error;}
  }
  scheduleStatus(input,binding) {
    const source=this.engine.discussions.participant(binding);
    if(!input||typeof input.deliveryId!=='string'||!/^[a-zA-Z0-9-]{8,100}$/.test(input.deliveryId)||
        Object.keys(input).some(k=>!['deliveryId','cancel'].includes(k))||
        input.cancel!==undefined&&typeof input.cancel!=='boolean')throw fail('peer_schedule_invalid');
    const key=peerDeliveryKey(source.id,input.deliveryId),r=this.engine.store.data.peerMessageReceipts[key];
    if(!r?.notBefore||r.sourceId!==source.id)throw fail('peer_schedule_unavailable');
    if(input.cancel && r.state==='scheduled')this.closeDraft(key,'cancelled');
    if(r.state!=='posted')return this.scheduledView(r);
    this.targetAllowed(this.engine.session(r.targetSessionId),source);
    this.engine.discussions.context(r.discussionId,binding);
    return {state:r.state,deliveryId:r.deliveryId,notBefore:r.notBefore,discussionId:r.discussionId,
      messageId:r.messageId,targetSessionId:r.targetSessionId};
  }
  async routeDue(route) {
    const {store}=this.engine;
    if(store.batching || this.engine.dispatchAllowed?.()===false)return;
    if(!Object.keys(store.data.pendingScheduledRoutes??{}).length) await this.releaseDue();
    if(store.batching || this.engine.dispatchAllowed?.()===false)return;
    const routes=store.data.pendingScheduledRoutes;
    const key=Object.keys(routes??{})[0];
    if(!key)return;
    const receipt=store.data.peerMessageReceipts[key];
    let group,message;
    try{
      // On recovery, never retry an attempted or ambiguous submission.
      const {connectorKey,identity}=routes[key];
      const binding=store.data.connectors[connectorKey];
      const caller=this.engine.discussions.participant(binding);
      const target=this.targetAllowed(this.engine.session(receipt.targetSessionId),caller);
      group=this.engine.discussions.group(receipt.discussionId);
      message=group.messages.find(m=>m.id===receipt.messageId);
      const elapsed=this.engine.clock()-Date.parse(receipt.notBefore);
      if(receipt.state!=='posted'||!Number.isFinite(elapsed)||elapsed<0||elapsed>=86400000||
        identity!==identityHash(caller,target)||receipt.sourceId!==caller.id||
        key!==peerDeliveryKey(caller.id,receipt.deliveryId)||message?.deliveryId!==receipt.messageDeliveryId||
        message.source?.sessionId!==caller.id||message.destination!=='main'||group.members.length!==2||
        !this.engine.discussions.policy(group).agentInitiation || !this.engine.discussions.policy(group).selfRegistration ||
        message.targets?.length!==1||message.targets[0].sessionId!==target.id||
        message.targets[0].routingAttempted||!this.engine.discussions.context(group.id,binding).available) return;
      await route(group,message);
      return {discussionId:group.id,messageId:message.id};
    }finally{
      // The original post stays available to authorized readers. A change
      // of grants, expiry or uncertain submission never triggers a new send.
      delete routes[key];
      store.save();
    }
  }
  async releaseDue() {
    const {store}=this.engine;
    if(store.batching || this.engine.dispatchAllowed?.()===false)return null;
    const drafts=store.data.scheduledPeerMessages;
    if(!drafts)return null;
    const now=this.engine.clock();
    // One item per tick, oldest deadline first. There is no model polling.
    const key=Object.keys(drafts).filter(k=>!this.pending.has(k)&&Date.parse(drafts[k].request.notBefore)<=now)
      .sort((a,b)=>drafts[a].request.notBefore.localeCompare(drafts[b].request.notBefore))[0];
    if(!key)return null;
    const {request,connectorKey,identity,pinnedDiscussionId}=drafts[key], receipt=store.data.peerMessageReceipts[key];
    if(!receipt||receipt.state!=='scheduled')throw fail('peer_schedule_invalid');
    if(now-Date.parse(request.notBefore)>=86400000){this.closeDraft(key,'expired');return null;}
    const binding=store.data.connectors[connectorKey];
    let caller;
    try{
      caller=this.engine.discussions.participant(binding);
      const target=this.targetAllowed(this.engine.session(receipt.targetSessionId),caller);
      if (pinnedDiscussionId && receipt.discussionId !== pinnedDiscussionId) throw fail('peer_schedule_invalid');
      if (receipt.discussionId) {
        const group = this.engine.discussions.group(receipt.discussionId);
        if (!this.reusable(group,caller,target,true)) throw fail("peer_discussion_no_longer_eligible");
      }
      if(identityHash(caller,target)!==identity || receipt.sourceId!==caller.id ||
          receipt.fingerprint!==hash({sourceId:caller.id,request}) ||
          key!==peerDeliveryKey(caller.id,request.deliveryId) || request.destination!=='main' ||
          receipt.notBefore!==request.notBefore)throw fail('peer_schedule_invalid');
    }catch{this.closeDraft(key,'blocked');return null;}
    // The receipt already pins the resolved identity. perform() takes the
    // synchronous existing-target path and uses the normal idempotent post.
    const operation=this.perform(request,binding,caller,key,receipt.fingerprint,true);
    this.pending.set(key,{fingerprint:receipt.fingerprint,operation});
    try{return await operation;}
    catch(error){
      if(receipt.state==='scheduled')this.closeDraft(key,'blocked');
      throw error;
    }finally{this.pending.delete(key);}
  }
  async perform(request, binding, caller, key, fingerprint, release=false) {
    const receipts = this.engine.store.data.peerMessageReceipts;
    let receipt = receipts[key];
    if(receipt?.notBefore && receipt.state!=='posted' && !release)return this.scheduledView(receipt);
    const target = receipt ? this.targetAllowed(this.engine.session(receipt.targetSessionId), caller) : await this.target(request, caller);
    caller = this.engine.discussions.participant(binding); this.targetAllowed(target, caller);
    // Preserve old implicit rollover for untitled sends and old pending
    // drafts. Explicit selection allows continuing past the rollover point.
    const exactRoom = receipt?.exactRoom ?? (request.discussionId !== undefined ||
      request.title !== undefined && (!receipt || request.title !== DEFAULT_TITLE));
    if (!receipt) {
      // A confirmed post can arrive while the peer identity is resolving.
      if (confirmedDeliveryExists(this.engine.store.data.discussions,caller.id,request.deliveryId))
        throw fail('peer_delivery_id_conflict');
      if (Object.keys(receipts).length >= 2000) throw fail("peer_message_receipt_limit_reached");
      // Pin the exact pair before persisting a draft. At the deadline the
      // same room must still be eligible, even if a namesake appeared.
      const selected = exactRoom && this.selectRoom(request, caller, target);
      receipt = { sourceId: caller.id, deliveryId: request.deliveryId, fingerprint, exactRoom,
        ...(selected ? {discussionId:selected.id,createdGroup:false} : {}),
        targetSessionId: target.id, groupDeliveryId: "peer-group-" + key, messageDeliveryId: "peer-message-" + key, state: "prepared" };
      if(request.notBefore)return this.defer(request,binding,caller,target,key,receipt);
      receipts[key]=receipt;
      this.engine.store.save();
    }
    let group = receipt.discussionId ? this.engine.discussions.group(receipt.discussionId) : null;
    if (!group) {
      const previouslyCreated = this.engine.store.data.discussions.find(item => item.creation?.sessionId === caller.id && item.creation.deliveryId === receipt.groupDeliveryId);
      group = previouslyCreated ?? (exactRoom ? this.selectRoom(request, caller, target)
        : this.engine.store.data.discussions.find(item => this.reusable(item, caller, target)));
      if (!group) {
        const created = this.engine.discussions.createFor({ title: request.title ?? DEFAULT_TITLE, sessionIds: [target.id], deliveryId: receipt.groupDeliveryId }, binding);
        group = this.engine.discussions.group(created.id); receipt.createdGroup = true;
      } else receipt.createdGroup = !!previouslyCreated;
      receipt.discussionId = group.id; this.engine.store.save();
    }
    const existing = group.messages.find(message => message.deliveryId === receipt.messageDeliveryId);
    this.engine.discussions.context(group.id, binding);
    if (!existing && !this.reusable(group, caller, target, exactRoom)) throw fail("peer_discussion_no_longer_eligible");
    // append() persists the new message before contribute() adds its input hash.
    // The durable receipt and exact fields make that narrow crash recoverable.
    if (existing && !existing.inputHash) {
      if (existing.source?.sessionId !== caller.id || existing.text !== request.text || existing.turnId !== request.nativeTurnId || existing.replyTo !== null || existing.destination !== request.destination) throw fail("peer_delivery_id_conflict");
      existing.inputHash = hash({ text: request.text, nativeTurnId: request.nativeTurnId, replyTo: null, sessionId: caller.id, ...(request.destination?{destination:request.destination}:{}) });
      this.engine.store.save();
    }
    this.engine.discussions.contribute({ id: group.id, text: request.text, nativeTurnId: request.nativeTurnId, deliveryId: receipt.messageDeliveryId, destination:request.destination }, binding);
    const message = group.messages.find(item => item.deliveryId === receipt.messageDeliveryId);
    if (!message.routing) {
      const member = group.members.find(item => item.sessionId === target.id);
      if (!member) throw fail("peer_discussion_no_longer_eligible");
      // Select the peer explicitly. User text and later room membership cannot
      // turn a direct message into an implicit broadcast.
      message.targets = [{ sessionId: target.id, alias: member.alias, status: "pending native eligibility check; no wake dispatched" }];
      message.wire.metadata.targets = JSON.stringify([target.id]);
    }
    if(release){
      const data=this.engine.store.data;
      const {connectorKey,identity}=data.scheduledPeerMessages[key];
      // Journal the gap between durable post and first route, without
      // retaining a second copy of the draft. Scheduled messages only queue.
      const routes=data.pendingScheduledRoutes??={};
      routes[key]={connectorKey,identity};
      for(const t of message.targets) t.quietQueueOnly=true;
      delete data.scheduledPeerMessages[key];
    }
    receipt.messageId = message.id; receipt.state = "posted"; this.engine.store.save();
    return { discussionId: group.id, messageId: message.id, targetSessionId: target.id,
      ...(receipt.notBefore?{notBefore:receipt.notBefore,state:'posted'}:{}),
      createdGroup: !!receipt.createdGroup, duplicate: !!existing };
  }
}
