import {replyFallbackFor} from './reply-fallback.mjs';
import {deliveryState,recipientReply} from "./delivery-review.mjs";
import {answerCodexSide} from './codex-side-chat.mjs';
import {clearPreviousDeliveryFailure,deliveryIntent,formatAgentMessage} from './agent-message.mjs';
import { REMOTE_HOST } from "./remote-host.mjs";
import { createHash } from "node:crypto";
import { CodexQueueAdapter } from "./codex-queue.mjs";
import { codexDaemonCapabilities } from './native-versions.mjs';
const MAX_ACTIVE_NATIVE_DELIVERIES = 12;
const transientTransport = new Set(['native_delivery_capacity_busy', 'local_native_loaded_target_required', 'companion_update_deferred', 'native_proxy_disconnected', 'native_proxy_not_connected', 'native_websocket_handshake_failed', 'native_websocket_not_ready', 'native_rpc_timeout']);
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
// Direct user-addressed conversation transport. These receipts are not work
// claims, a task queue, a scheduler or upstream completion authority.
export class CodexDiscussionHub {
  constructor(engine, { adapterFactory, onContribution, daemonProtocolCheck } = {}) {
    this.engine = engine; this.adapterFactory = adapterFactory ?? (options => new CodexQueueAdapter(options)); this.verifyProvider = !adapterFactory; this.adapters = new Map(); this.bindings = new Map(); this.pending = new Map(); this.aborters = new Map(); this.closed = false;
    this.onContribution = onContribution;
    this.daemonProtocolCheck = daemonProtocolCheck;
    this.sideActive = new Set();
    this.sideAdapters = new Set();
    engine.store.data.codexDiscussionDeliveries ??= {};
    engine.store.data.codexDiscussionNativeReceipts ??= {};
    engine.store.data.codexDiscussionProofs ??= {};
    if (this.verifyProvider) { this.recoveryTimer = setInterval(() => { void this.recoverUndispatched().then(() => this.reconcileSubmitted()).catch(() => {}); }, 60000); this.recoveryTimer.unref?.(); }
  }
  async inspectContinuation(sessionId) {
    const source=this.engine.session(sessionId),grant=this.engine.permissions(source);
    if(source.fixture||source.provider!=='codex'||!['local',REMOTE_HOST].includes(source.host))return {state:'unsupported',reason:'This native route does not expose qualified idle state'};
    if(!grant.enrolled||!grant.retrieve||!grant.share||!grant.content)return {state:'unknown',reason:'Native source grant unavailable'};
    if(this.engine.store.data.desktopPreferences?.allowNativeFullAccess!==true)return {state:'unsupported',reason:'Owner opt-in to existing native client policy is required'};
    let adapter;
    try {
      const tool=await this.probeCli(source.host);
      adapter=this.adapterFactory({host:source.host});await adapter.open();
      if(this.verifyProvider&&!(await this.probeDaemon(source.host,tool,adapter)).queue)
        return {state:'unsupported',reason:'Running daemon has no verified queue contract'};
      const current=this.engine.session(sessionId),permission=this.engine.permissions(current);
      if(!permission.enrolled||!permission.retrieve||!permission.share||!permission.content||
          current.nativeThreadId!==source.nativeThreadId||current.cwd!==source.cwd)
        return {state:'unknown',reason:'Native source changed during qualification'};
      const response=await adapter.request('thread/read',{threadId:source.nativeThreadId,includeTurns:false}),thread=response.thread;
      const cwd=source.cwd??this.engine.target(source).path;
      if(!thread||thread.id!==source.nativeThreadId||thread.cwd!==cwd||thread.ephemeral||thread.canAcceptDirectInput!==true)return {state:'unknown',reason:'Loaded native target unavailable'};
      if(thread.status?.type==='active')return {state:'busy',reason:'Native turn active; no wake issued'};
      if(thread.status?.type!=='idle')return {state:'unknown',reason:'Native target is not loaded and idle; no resume attempted'};
      const queue=await adapter.request('thread/queue/list',{threadId:source.nativeThreadId,limit:1});
      if(!Array.isArray(queue.data))return {state:'unknown',reason:'Native queue observation unavailable'};
      if(queue.data.length||queue.nextCursor)return {state:'queued',reason:'Native queue already contains input; no wake or resume issued'};
      return {state:'idle',reason:'Loaded native target idle with empty queue; delivery remains native queue-only'};
    } catch{return {state:'unknown',reason:'Native lifecycle observation unavailable'};}
    finally{adapter?.close();}
  }
  validateContinuation(sessionId,discussionId,messageId) {
    const message=this.engine.discussions.group(discussionId).messages.find(item=>item.id===messageId);
    if(!message?.continuation)return;
    const current=this.engine.workBoard.continuations({sessionId},{limit:200}).items.find(item=>item.deliveryId===message.continuation.deliveryId&&item.resultEntryId===message.continuation.resultEntryId);
    if(!['wake_recorded','ready_to_deliver'].includes(current?.state))throw new Error('Standing continuation is no longer authorized');
  }
  validate(sessionId, discussionId, messageId) {
    if (this.closed) throw new Error("Native conversation service is closed");
    const source = this.engine.session(sessionId), grant = this.engine.permissions(source);
    if (source.fixture || source.provider !== "codex" || !["local", REMOTE_HOST].includes(source.host)) throw new Error("Supported local or remote native Codex source required");
    if (!grant.enrolled || !grant.content || !grant.share || !grant.retrieve) throw new Error("Native agent connection was revoked or unavailable");
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(source.nativeThreadId ?? "")) throw new Error("Original native thread identity is unavailable");
    const group = this.engine.discussions.group(discussionId);
    if (!group.members.some(member => member.sessionId === sessionId) || !group.messages.some(message => message.id === messageId)) throw new Error("Group message or native participant is unavailable");
    this.engine.discussions.context(discussionId, { sessionId });
    const addressed = group.messages.find(message => message.id === messageId);
    let root = addressed, depth = 0; const visited = new Set();
    if (root.source) this.engine.discussions.context(discussionId, { sessionId: root.source.sessionId });
    while (root.replyTo) {
      if (visited.has(root.id) || depth++ > 100) throw new Error('Invalid conversation ancestry');
      visited.add(root.id); root = group.messages.find(message => message.id === root.replyTo);
      if (!root) throw new Error('Missing conversation ancestry');
    }
    const policy = this.engine.discussions.policy(group);
    if (root.synthetic || depth > policy.maxForwardHops || (root.source && (!policy.agentInitiation || group.messages.indexOf(addressed) < (group.policy?.agentInitiationFromMessage ?? 0)))) throw new Error('Room delivery policy changed');
    if (root.source) this.engine.discussions.context(discussionId, { sessionId: root.source.sessionId });
    return source;
  }
  async probeCli(host) {
    if (!this.verifyProvider) return;
    try { await this.engine.probe(host); } catch { return; }
    return this.engine.tools.find(t=>t.host===host&&t.provider==='codex');
  }
  probeDaemon(host,tool,adapter) {
    return codexDaemonCapabilities(host,tool,adapter.serverInfo?.userAgent,{protocolCheck:this.daemonProtocolCheck});
  }
  async bind(source, effect) {
    if (this.bindings.has(source.id)) return this.bindings.get(source.id);
    const promise = (async () => {
      if (source.host === "local" && this.engine.store.data.desktopPreferences?.allowNativeFullAccess !== true) throw Object.assign(new Error("Existing native policy acceptance is required for local loaded delivery"), { code: "local_native_policy_acceptance_required" });
      const tool = await this.probeCli(source.host);
      if (effect && this.verifyProvider) { effect.cliVersion = tool?.version ?? null; effect.compatibilityStatus = tool?.compatibilityStatus ?? null; }
      const options = { host: source.host,
        persistReceipt: async receipt => { this.engine.store.data.codexDiscussionNativeReceipts[receipt.clientId] = receipt; this.engine.store.save(); },
        loadReceipt: async id => this.engine.store.data.codexDiscussionNativeReceipts[id] ?? null,
        persistPermissionProof: async proof => { this.engine.store.data.codexDiscussionProofs[proof.nativeThreadId] = proof; this.engine.store.save(); },
        loadPermissionProof: async id => this.engine.store.data.codexDiscussionProofs[id] ?? null,
      };
      const adapter = this.adapterFactory(options); this.adapters.set(source.id, adapter);
      adapter.events?.on('disconnect', () => {
        if (this.adapters.get(source.id) === adapter) { this.bindings.delete(source.id); this.adapters.delete(source.id); }
      });
      await adapter.open();
      let coldResume = !this.verifyProvider;
      if (this.verifyProvider) {
        const caps = await this.probeDaemon(source.host,tool,adapter);
        coldResume=caps.coldResume;
        adapter.steeringSupported = caps.steering;
        if (effect) { effect.daemonVersion = caps.version; effect.nativeContractSource = caps.source; }
        if (!caps.queue) {
          const code = caps.version && caps.cliVersion && caps.version !== caps.cliVersion
            ? 'native_daemon_version_mismatch' : 'native_protocol_unavailable';
          throw Object.assign(new Error('Running native daemon is not qualified'), { code });
        }
      }
      if (effect) this.validate(effect.sessionId, effect.discussionId, effect.messageId);
      const current = this.engine.session(source.id), grant = this.engine.permissions(current);
      if (!grant.enrolled || !grant.content || !grant.share || !grant.retrieve || current.nativeThreadId !== source.nativeThreadId || current.account !== source.account || current.project !== source.project) throw new Error("Native source grant or identity changed");
      const cwd = source.cwd ?? this.engine.target(source).path;
      const nativeGrant = this.engine.store.data.desktopPreferences?.allowNativeFullAccess === true ? { execution: true, allowFullAccess: true } : true;
      let loaded = false;
      if (nativeGrant?.allowFullAccess === true && adapter.bindLoadedThread) {
        try { await adapter.bindLoadedThread({ threadId: source.nativeThreadId, cwd, grant: { execution: true, allowExistingNativePolicy: true } }); loaded = true; }
        catch (error) { if (effect?.continuation||error.code !== 'native_loaded_target_not_available') throw error; }
      }
      if(effect?.quietQueueOnly&&!loaded)throw Object.assign(new Error('Quiet delivery requires a loaded target'),{code:'native_loaded_target_not_available'});
      if(effect?.retryCount>0&&!loaded)throw Object.assign(new Error('Recovery requires a loaded target; no resume attempted'),{code:'native_loaded_target_not_available'});
      if(effect?.continuation&&!loaded)throw new Error('Standing wake requires a loaded native target; no resume attempted');
      if (!loaded && source.host === "local") throw Object.assign(new Error("Local native delivery requires a loaded target on its existing control socket"), { code: "local_native_loaded_target_required" });
      if (!loaded && !coldResume) throw Object.assign(Error('Only the loaded-thread contract was verified; no resume attempted'), {code:'native_loaded_target_not_available'});
      if (!loaded) await adapter.bindExistingThread({ threadId: source.nativeThreadId, cwd, grant: nativeGrant });
      if (loaded && this.engine.store.data.desktopPreferences?.allowNativeFullAccess !== true) throw new Error('Existing native policy grant changed');
      const connector = this.engine.issueConnector(source.id), binding = this.engine.connector(connector.token);
      return { adapter, binding, nativeThreadId: source.nativeThreadId, cwd, account: source.account, project: source.project, scopeId: source.scopeId ?? null, allowExistingNativePolicy: loaded };
    })();
    this.bindings.set(source.id, promise);
    try { return await promise; } catch (error) { this.bindings.delete(source.id); this.adapters.get(source.id)?.close(); this.adapters.delete(source.id); throw error; }
  }
  dispatch({ sessionId, discussionId, messageId, text, requestId, destination = 'main', budget = { timeoutMs: 90000, maxOutputTokens: 800 } }) {
    this.validate(sessionId, discussionId, messageId);
    this.validateContinuation(sessionId,discussionId,messageId);
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(requestId ?? "") || typeof text !== "string" || !text.trim() || text.length > 8000) throw new Error("Invalid native conversation message");
    if (!Number.isInteger(budget.timeoutMs) || budget.timeoutMs < 1 || budget.timeoutMs > 90000 || !Number.isInteger(budget.maxOutputTokens) || budget.maxOutputTokens < 1 || budget.maxOutputTokens > 800) throw new Error("Invalid native conversation budget");
    if (!['main','side'].includes(destination)) throw new Error('Unknown native delivery destination');
    const inputHash = hash({ sessionId, discussionId, messageId, text, budget, ...(destination==='side'?{destination}:{}) });
    const effects = this.engine.store.data.codexDiscussionDeliveries, previous = effects[requestId];
    if (previous) { if (previous.inputHash !== inputHash) throw new Error("Native message identity reused for different content"); return { ...previous, duplicate: true, replayed: false }; }
    const message=this.engine.discussions.group(discussionId).messages.find(m=>m.id===messageId);
    const continuation=!!message?.continuation;
    const quietQueueOnly=message?.targets?.some(t=>t.sessionId===sessionId && t.quietQueueOnly);
    const effect = { requestId, sessionId, discussionId, messageId, inputHash, continuation, ...(quietQueueOnly?{quietQueueOnly:true}:{}), ...(destination==='side'?{destination,deliveryMode:'side'}:{}), status: "connecting-native-agent", retryAllowed: false, at: new Date().toISOString() };
    if (this.aborters.size >= MAX_ACTIVE_NATIVE_DELIVERIES) {
      Object.assign(effect,{status:'waiting-for-native-delivery-capacity',reasonCode:'native_delivery_capacity_busy',reason:'Waiting for native delivery capacity; no input submitted',undispatched:true,uncertainOutcome:false,recoveryDeadline:new Date(Date.now()+86400000).toISOString(),nextRetryAt:new Date(Date.now()+15000).toISOString()});
      effects[requestId]=effect;this.engine.store.save();return {...effect};
    }
    effects[requestId] = effect; this.engine.store.save();
    const abort = new AbortController(); this.aborters.set(requestId, abort);
    const run = (destination==='side' ? this.runSide(effect, budget, abort.signal) : this.run(effect, text, budget, abort.signal)).finally(() => { this.aborters.delete(requestId); this.pending.delete(requestId); });
    this.pending.set(requestId, run); return { ...effect };
  }
  async runSide(effect, budget, signal) {
    let adapter, occupied = false, submitted = false;
    const { discussionId, messageId, sessionId, requestId } = effect;
    const group = this.engine.discussions.group(discussionId);
    const message = group.messages.find(m=>m.id===messageId);
    const target = message.targets?.find(t=>t.sessionId===sessionId);
    const save = (status, extra = {}) => {
      Object.assign(effect,{status,...extra});
      if (target) Object.assign(target,{status,deliveryMode:'side',...Object.fromEntries(['reason','reasonCode','undispatched'].filter(k=>extra[k]!==undefined).map(k=>[k,extra[k]]))});
      this.engine.store.save();
    };
    const denied = (code, reason) => Object.assign(Error(code), { code, publicReason:reason });
    try {
      const source = this.validate(sessionId,discussionId,messageId), cwd = source.cwd ?? this.engine.target(source).path;
      const boundary = row => hash([row.nativeThreadId,row.host,row.account,row.project,row.scopeId??null,row.cwd??this.engine.target(row).path]);
      const expected = boundary(source);
      const fence = () => {
        if (this.engine.dispatchAllowed?.() === false || this.engine.store.data.desktopPreferences?.allowNativeFullAccess !== true)
          throw denied('native_side_policy_required','Native execution consent or the companion connection is unavailable');
        if (boundary(this.validate(sessionId,discussionId,messageId)) !== expected)
          throw denied('native_side_boundary_changed','The native source changed');
      };
      fence();
      if (this.sideActive.size >= 4 || this.sideActive.has(sessionId))
        throw denied('native_side_capacity','The side chat is busy; the message remains in the room');
      this.sideActive.add(sessionId); occupied = true;
      const tool = await this.probeCli(source.host);
      fence();
      adapter = this.adapterFactory({host:source.host});
      this.sideAdapters.add(adapter);
      await adapter.open();
      if (this.verifyProvider) {
        const caps = await this.probeDaemon(source.host,tool,adapter);
        effect.cliVersion = caps.cliVersion;
        effect.daemonVersion = caps.version;
        effect.nativeContractSource = caps.source;
        if (!caps.sideChat) throw denied('native_side_protocol_unavailable','The running Codex server has no verified side-chat contract');
      }
      const answer = await answerCodexSide(adapter,{
        parentId:source.nativeThreadId,cwd,signal,timeoutMs:budget.timeoutMs,maxOutputTokens:budget.maxOutputTokens,fence,
        question:formatAgentMessage({group,message,requestId,replyMode:'side',origin:this.engine.companionAddress}),
        beforeStart:childId=>{
          fence();
          save('side-chat-submitting',{sideThreadId:childId,undispatched:false,uncertainOutcome:true});
          submitted = true;
        },
      });
      fence();
      if (signal.aborted) throw Error('Side answer observation ended');
      const deliveryId='codex-side-'+hash(requestId);
      const binding={sessionId,account:source.account,project:source.project,scopeId:source.scopeId??null};
      this.engine.discussions.contribute({id:discussionId,text:answer.text,nativeTurnId:answer.nativeTurnId,deliveryId,replyTo:messageId},binding,{nativeSideReply:true});
      save('native-agent-replied',{nativeThreadId:source.nativeThreadId,nativeTurnId:answer.nativeTurnId,
        replyMessageId:group.messages.find(m=>m.deliveryId===deliveryId)?.id,uncertainOutcome:false,usage:answer.usage});
    } catch(error) {
      // Never send the question to the parent, even if the fork expired, a
      // model response is lost, or the user changes the room default.
      save(submitted?'side-chat-reply-unconfirmed':'side-chat-unavailable',{
        reasonCode: error.code?.startsWith('native_side_') ? error.code : 'native_side_unavailable',
        reason: error.publicReason ?? (submitted?'Side chat reply was not confirmed; no retry or main-thread delivery':'Native side chat unavailable; kept in the room'),
        undispatched:!submitted,uncertainOutcome:submitted,
      });
    } finally {
      if (occupied) this.sideActive.delete(sessionId);
      this.sideAdapters.delete(adapter);
      adapter?.close();
    }
    return {...effect};
  }
  async run(effect, text, budget, signal) {
    let answerAttempted = false;
    const update = status => {
      effect.status = status;
      clearPreviousDeliveryFailure(effect);
      const message = this.engine.discussions.group(effect.discussionId).messages.find(message => message.id === effect.messageId);
      const target = message?.targets.find(target => target.sessionId === effect.sessionId); if (target) {target.status = status;if(effect.deliveryMode)target.deliveryMode=effect.deliveryMode;if(effect.deliveryIntent)target.deliveryIntent=effect.deliveryIntent;if(effect.deliveryFallback)target.deliveryFallback=effect.deliveryFallback;clearPreviousDeliveryFailure(target);}
      this.engine.store.save();
    };
    try {
      if (this.engine.dispatchAllowed?.() === false) throw Object.assign(Error('Update drain'), {code:'companion_update_deferred'});
      let source = this.validate(effect.sessionId, effect.discussionId, effect.messageId);
      const snapshot = { ...source, cwd: source.cwd ?? this.engine.target(source).path };
      const connected = await this.bind(snapshot, effect);
      if(effect.quietQueueOnly && !connected.allowExistingNativePolicy)
        throw Object.assign(Error('Quiet delivery requires a loaded target'),{code:'native_loaded_target_not_available'});
      if (connected.allowExistingNativePolicy && this.engine.store.data.desktopPreferences?.allowNativeFullAccess !== true) throw new Error('Existing native policy grant changed');
      source = this.validate(effect.sessionId, effect.discussionId, effect.messageId);
      if (source.nativeThreadId !== connected.nativeThreadId || source.account !== connected.account || source.project !== connected.project || (source.scopeId ?? null) !== connected.scopeId || (source.cwd ?? this.engine.target(source).path) !== connected.cwd) throw new Error("Native source binding changed");
      this.engine.discussions.context(effect.discussionId, connected.binding);
      if (signal.aborted) throw new Error("Native conversation cancelled");
      update("awaiting-native-reply");
      let answer;
      const group = this.engine.discussions.group(effect.discussionId),message=group.messages.find(m=>m.id===effect.messageId);
      const target=message.targets?.find(t=>t.sessionId===effect.sessionId);
      effect.deliveryIntent=effect.quietQueueOnly||effect.retryCount>0?'queue':deliveryIntent(message,target);
      effect.sourceBoundaryHash=hash([source.nativeThreadId,source.host,source.account,source.project,source.scopeId??null,connected.cwd]);
      const fence=()=>{
        if(this.engine.dispatchAllowed?.()===false)throw Error('Update drain; dispatch deferred');
        if(connected.allowExistingNativePolicy&&this.engine.store.data.desktopPreferences?.allowNativeFullAccess!==true)throw Error('Existing native policy grant changed');
        const current=this.validate(effect.sessionId,effect.discussionId,effect.messageId);
        this.validateContinuation(effect.sessionId,effect.discussionId,effect.messageId);
        this.engine.discussions.context(effect.discussionId,connected.binding);
        if(hash([current.nativeThreadId,current.host,current.account,current.project,current.scopeId??null,current.cwd??this.engine.target(current).path])!==effect.sourceBoundaryHash)throw Error('Native source identity changed');
        return true;
      };
      if(effect.deliveryIntent==='steer'&&typeof connected.adapter.steer==='function'){
        effect.deliveryMode='steer';effect.nativeThreadId=connected.nativeThreadId;
        this.engine.store.save();answerAttempted=true;
        const steered=await connected.adapter.steer({threadId:connected.nativeThreadId,clientId:effect.requestId,question:formatAgentMessage({group,message,requestId:effect.requestId,replyMode:'discussion',origin:this.engine.companionAddress,replyFallback:replyFallbackFor(this.engine,source,{discussionId:group.id,messageId:message.id,requestId:effect.requestId})}),grant:true,signal,dispatchFence:fence});
        if(steered.supported){effect.nativeTurnId=steered.nativeTurnId;effect.replyMode='explicit-discussion-contribution';if(!effect.replyMessageId)update('steered-awaiting-reply');return {...effect};}
        effect.deliveryFallback=steered.reason;
      }
      if(effect.replyMessageId)return {...effect};
      effect.deliveryMode='queue';this.engine.store.save();
      if(typeof connected.adapter.queueMessage==='function'){
        answerAttempted=true;effect.replyMode='explicit-discussion-contribution';this.engine.store.save();
        await connected.adapter.queueMessage({threadId:connected.nativeThreadId,clientId:effect.requestId,question:formatAgentMessage({group,message,requestId:effect.requestId,replyMode:'discussion',origin:this.engine.companionAddress,replyFallback:replyFallbackFor(this.engine,source,{discussionId:group.id,messageId:message.id,requestId:effect.requestId})}),grant:true,signal,dispatchFence:fence});
        if(!effect.replyMessageId)update('queued-awaiting-reply');return {...effect};
      }
      if(effect.quietQueueOnly)throw Object.assign(Error('Quiet delivery requires a native queue'),{code:'native_queue_required'});
      if(effect.retryCount>0)throw Error('Native queue unavailable for recovery');
      const attention = () => { effect.attentionRequired = true; update('needs-native-attention'); }; connected.adapter.events?.on('native-attention', attention);
      const queued = event => { if (event.clientId === effect.requestId && event.threadId === connected.nativeThreadId) update('queued'); }; connected.adapter.events?.on('queued', queued);
      try { answerAttempted = true; answer = await connected.adapter.answer({ threadId: connected.nativeThreadId, clientId: effect.requestId,
        question: formatAgentMessage({group,message,requestId:effect.requestId,replyMode:'final',origin:this.engine.companionAddress}),
        grant: true, budget, signal, dispatchFence: () => {
          if (connected.allowExistingNativePolicy && this.engine.store.data.desktopPreferences?.allowNativeFullAccess !== true) throw new Error('Existing native policy grant changed');
          const current = this.validate(effect.sessionId, effect.discussionId, effect.messageId);
          this.validateContinuation(effect.sessionId,effect.discussionId,effect.messageId);
          this.engine.discussions.context(effect.discussionId, connected.binding);
          if (current.nativeThreadId !== connected.nativeThreadId || (current.cwd ?? this.engine.target(current).path) !== connected.cwd) throw new Error("Native source identity changed");
          return true;
        } }); }
      finally { connected.adapter.events?.off("native-attention", attention); connected.adapter.events?.off('queued', queued); }
      this.validate(effect.sessionId, effect.discussionId, effect.messageId);
      this.engine.discussions.context(effect.discussionId, connected.binding);
      if (answer.nativeThreadId !== connected.nativeThreadId || !answer.nativeTurnId || typeof answer.text !== "string" || !answer.text.trim()) throw new Error("Native reply attribution is unavailable");
      const deliveryId = "codex-" + hash(effect.requestId);
      this.engine.discussions.contribute({ id: effect.discussionId, text: answer.text, nativeTurnId: answer.nativeTurnId, deliveryId, replyTo: effect.messageId }, connected.binding);
      if (this.onContribution) await this.onContribution(group, group.messages.find(message => message.deliveryId === deliveryId));
      effect.nativeThreadId = answer.nativeThreadId; effect.nativeTurnId = answer.nativeTurnId; effect.usage = answer.usage ?? { known: false };
      update(effect.attentionRequired ? "needs-native-attention" : "native-agent-replied");
    } catch (error) {
      if(effect.replyMessageId)return {...effect};
      const nativeReceipt = this.engine.store.data.codexDiscussionNativeReceipts[effect.requestId];
      effect.uncertainOutcome = answerAttempted && (error.uncertainOutcome === true || (error.uncertainOutcome !== false && nativeReceipt != null && nativeReceipt.undispatched !== true));
      if (!answerAttempted) effect.undispatched = true;
      if (!nativeReceipt && error.uncertainOutcome === false) { effect.undispatched = true; effect.uncertainOutcome = false; }
      // Do not retain native diagnostics, prompts, tool arguments or secrets.
      effect.reason = "Native agent unavailable, busy, needs attention or access changed";
      const safeCodes = [...transientTransport, 'native_queue_required', 'local_native_policy_acceptance_required', 'native_protocol_unavailable', 'native_daemon_version_mismatch', 'native_loaded_target_not_available', 'native_existing_thread_busy_or_unavailable', 'native_rpc_rejected', 'native_rpc_timeout', 'native_steer_ack_uncertain', 'native_queue_ack_uncertain'];
      effect.reasonCode = safeCodes.includes(error.code) ? error.code : 'native_access_or_binding_unavailable';
      if (typeof error.rpcMethod === 'string') effect.failedMethod = error.rpcMethod;
      if (effect.undispatched && !effect.uncertainOutcome && !nativeReceipt && transientTransport.has(effect.reasonCode)) {
        effect.recoveryDeadline ??= new Date(Date.now() + 86400000).toISOString();
        effect.nextRetryAt = new Date(Date.now() + Math.min(300000, 15000 * 2 ** Math.min(effect.retryCount ?? 0, 5))).toISOString();
        effect.reason = 'Connection interrupted before message submission; waiting to reconnect';
      }
      const reasons = { native_queue_required:'Quiet delivery requires the native queue. No input was sent.', local_native_policy_acceptance_required: 'Existing native policy acceptance is required; no connection or resume attempted', local_native_loaded_target_required: 'Waiting for a loaded native target on the existing control socket; no local resume attempted', native_protocol_unavailable: 'Native protocol check failed; message was not queued', native_daemon_version_mismatch: 'Running Codex daemon uses a different version and its delivery contract could not be verified; no input was sent' };
      if (!answerAttempted && reasons[effect.reasonCode]) effect.reason = reasons[effect.reasonCode];
      const observationEnded = (nativeReceipt ?? error.receipt)?.observationEnded === true;
      if(effect.deliveryMode==='steer'&&effect.uncertainOutcome)effect.reason='Steering acceptance is uncertain; no duplicate was queued';
      if(observationEnded){effect.reason='Response observation ended; queued input and native work were not interrupted';effect.reasonCode='native_observation_ended';}
      const message = this.engine.discussions.group(effect.discussionId).messages.find(message => message.id === effect.messageId);
      const target = message?.targets.find(target => target.sessionId === effect.sessionId);
      if (target) { target.reason = effect.reason; target.reasonCode = effect.reasonCode; target.undispatched = effect.undispatched === true; }
      update(effect.status === "needs-native-attention" ? "needs-native-attention" : observationEnded ? "native-reply-pending" : effect.uncertainOutcome ? "native-reply-uncertain" : "native-agent-unavailable");
    }
    return { ...effect };
  }
  observeContribution(group,message){
    if(!message?.source||!message.replyTo||this.engine.discussions.group(group.id)!==group||!group.messages.includes(message))return false;
    let changed=false;
    for(const effect of Object.values(this.engine.store.data.codexDiscussionDeliveries)){
      if(!['steer','queue'].includes(effect.deliveryMode)||effect.replyMessageId||effect.sessionId!==message.source.sessionId||effect.discussionId!==group.id||effect.messageId!==message.replyTo)continue;
      try{
        const source=this.validate(effect.sessionId,effect.discussionId,effect.messageId),cwd=source.cwd??this.engine.target(source).path;
        if(effect.sourceBoundaryHash!==hash([source.nativeThreadId,source.host,source.account,source.project,source.scopeId??null,cwd]))continue;
        const receipt=this.engine.store.data.codexDiscussionNativeReceipts[effect.requestId];
        if(!receipt?.expectExplicitReply||receipt.deliveryMode!==effect.deliveryMode||receipt.nativeThreadId!==source.nativeThreadId||!['dispatching','steered','queued','uncertain'].includes(receipt.status))continue;
        effect.replyMessageId=message.id;effect.replyAt=message.at;effect.replyTurnAttribution='source-reported; not independently verified';effect.status='native-participant-contributed';clearPreviousDeliveryFailure(effect);
        const parent=group.messages.find(m=>m.id===effect.messageId),target=parent?.targets?.find(t=>t.sessionId===effect.sessionId);if(target){target.status=effect.status;clearPreviousDeliveryFailure(target);}
        changed=true;
      }catch{/* Current access and exact source identity remain mandatory. */}
    }
    if(changed)this.engine.store.save();return changed;
  }
  wait(requestId) { return this.pending.get(requestId) ?? Promise.resolve(this.engine.store.data.codexDiscussionDeliveries[requestId]); }
  recoveryEligible(effect,{includeLegacy=false,explicit=false}={}) {
    if(!effect||effect.destination==='side'||effect.undispatched!==true||effect.uncertainOutcome||effect.nativeTurnId||effect.replyMessageId||this.aborters.has(effect.requestId)||this.engine.store.data.codexDiscussionNativeReceipts[effect.requestId])return false;
    try{
      if(this.engine.store.data.channelReceipts?.[effect.requestId])return false;
      const group=this.engine.discussions.group(effect.discussionId);
      const member=group.members.find(m=>m.sessionId===effect.sessionId);
      if(!member||group.messages.some(m=>m.replyTo===effect.messageId&&recipientReply(m,member)))return false;
      const message=group.messages.find(m=>m.id===effect.messageId);
      const target=message?.targets?.find(t=>t.sessionId===effect.sessionId);
      if(!message||target?.destination==='side'||(target?.requestId&&target.requestId!==effect.requestId)||deliveryState(target??{},effect)!=='not-sent')return false;
    }catch{return false;}
    if(explicit)return true;
    if(transientTransport.has(effect.reasonCode)){
      const now=Date.now();return Date.parse(effect.recoveryDeadline)>now&&Date.parse(effect.nextRetryAt)<=now;
    }
    return (effect.retryCount??0)<3&&(effect.reasonCode==='native_protocol_unavailable'||(includeLegacy&&!effect.reasonCode));
  }
  async recoverUndispatched({ includeLegacy = false,requestId,requestIds } = {}) {
    if(requestIds!==undefined&&(!Array.isArray(requestIds)||!requestIds.length||requestIds.length>4||requestIds.some(id=>typeof id!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(id))))throw Error('Bounded exact recovery request IDs required');
    const selected=requestIds?new Set(requestIds):null;
    if (this.recoveryRunning || this.closed || this.aborters.size >= MAX_ACTIVE_NATIVE_DELIVERIES || this.engine.dispatchAllowed?.() === false) return { recovered: [], skipped: true };
    const candidates=Object.values(this.engine.store.data.codexDiscussionDeliveries).filter(e=>(!selected||selected.has(e.requestId))&&this.recoveryEligible(e,{includeLegacy,explicit:!!selected}));
    if(requestId){
      // A targeted recovery must not jump ahead of an earlier eligible input on the same thread.
      const selected=candidates.find(e=>e.requestId===requestId);
      if(!selected||candidates.find(e=>e.sessionId===selected.sessionId)!==selected)return {recovered:[]};
    }
    if (!candidates.length) return { recovered: [] };
    this.recoveryRunning = true;
    const recovered = [], sessions = new Set();
    try {
      for (const effect of candidates) {
        if(requestId&&effect.requestId!==requestId)continue;
        if (this.aborters.size >= MAX_ACTIVE_NATIVE_DELIVERIES) break;
        if (recovered.length >= 4 || sessions.has(effect.sessionId)) continue;
        let source, message;
        try {
          source = this.validate(effect.sessionId, effect.discussionId, effect.messageId);
          message = this.engine.discussions.group(effect.discussionId).messages.find(message => message.id === effect.messageId);
          const budget = { timeoutMs: 90000, maxOutputTokens: 800 };
          if (effect.inputHash !== hash({ sessionId: effect.sessionId, discussionId: effect.discussionId, messageId: effect.messageId, text: message.text, budget })) continue;
          if (!this.recoveryEligible(effect,{includeLegacy,explicit:!!selected})) continue;
          this.validate(effect.sessionId,effect.discussionId,effect.messageId);
          if(selected){
            if([...this.aborters.keys()].some(id=>id!==effect.requestId&&this.engine.store.data.codexDiscussionDeliveries[id]?.sessionId===effect.sessionId))continue;
            const previous=this.adapters.get(source.id);this.adapters.delete(source.id);this.bindings.delete(source.id);previous?.close();
          }
          effect.previousAttempts ??= []; effect.previousAttempts.push({ at: effect.at, status: effect.status, reasonCode: effect.reasonCode ?? 'legacy-binding-unavailable' });
          effect.previousAttempts = effect.previousAttempts.slice(-3); effect.retryCount = (effect.retryCount ?? 0) + 1;
          effect.undispatched = false; effect.uncertainOutcome = false; effect.status = 'connecting-native-agent'; this.engine.store.save();
          const target = message.targets?.find(target => target.sessionId === effect.sessionId); if (target) target.status = effect.status;
          const abort = new AbortController(); this.aborters.set(effect.requestId, abort);
          const run = this.run(effect, message.text, budget, abort.signal).finally(() => { this.aborters.delete(effect.requestId); this.pending.delete(effect.requestId); });
          this.pending.set(effect.requestId, run); recovered.push(effect.requestId); sessions.add(effect.sessionId);
        } catch { /* Current permissions or ancestry no longer admit delivery. */ }
      }
      return { recovered, replayedUncertain: false };
    } finally { this.recoveryRunning = false; }
  }
  async reconcileSubmitted() {
    if (this.reconciling || this.closed || this.engine.dispatchAllowed?.() === false) return { reconciled: [], skipped: true };
    this.reconciling = true; const reconciled = [];
    try {
      for (const effect of Object.values(this.engine.store.data.codexDiscussionDeliveries)) {
        const receipt = this.engine.store.data.codexDiscussionNativeReceipts[effect.requestId];
        if (reconciled.length >= 4 || !receipt?.queuedSubmissionId || receipt.expectExplicitReply || this.aborters.has(effect.requestId) || effect.status === 'native-agent-replied') continue;
        let adapter;
        try {
          const source = { ...this.validate(effect.sessionId, effect.discussionId, effect.messageId) };
          if (receipt.clientId !== effect.requestId || receipt.nativeThreadId !== source.nativeThreadId) continue;
          if (this.engine.store.data.desktopPreferences?.allowNativeFullAccess !== true) continue;
          const fence = () => {
            if (this.engine.dispatchAllowed?.() === false) throw new Error('Update drain; observation deferred');
            const current = this.validate(effect.sessionId, effect.discussionId, effect.messageId);
          this.validateContinuation(effect.sessionId,effect.discussionId,effect.messageId);
            if (this.engine.store.data.desktopPreferences?.allowNativeFullAccess !== true || current.nativeThreadId !== source.nativeThreadId || current.cwd !== source.cwd || current.account !== source.account || current.project !== source.project || current.scopeId !== source.scopeId || receipt.clientId !== effect.requestId || receipt.nativeThreadId !== current.nativeThreadId) throw new Error('Reconciliation access changed');
          };
          adapter = this.adapterFactory({ host: source.host }); await adapter.open();
          fence();
          if (adapter.bindReadTarget) await adapter.bindReadTarget({ threadId: source.nativeThreadId, cwd: source.cwd ?? this.engine.target(source).path, grant: true });
          else await adapter.bindLoadedThread({ threadId: source.nativeThreadId, cwd: source.cwd ?? this.engine.target(source).path, grant: { execution: true, allowExistingNativePolicy: true } });
          fence();
          const answer = await adapter.reconcileAnswer({ threadId: source.nativeThreadId, clientId: effect.requestId, grant: true });
          if(answer.status==='explicit-reply-required'&&answer.clientId===effect.requestId&&answer.nativeThreadId===source.nativeThreadId){
            fence();
            Object.assign(receipt,{expectExplicitReply:true,deliveryMode:'queue',nativeTurnId:answer.nativeTurnId});
            Object.assign(effect,{deliveryMode:'queue',status:'queued-awaiting-reply',replyMode:'explicit-discussion-contribution',sourceBoundaryHash:hash([source.nativeThreadId,source.host,source.account,source.project,source.scopeId??null,source.cwd??this.engine.target(source).path])});
            const parent=this.engine.discussions.group(effect.discussionId).messages.find(m=>m.id===effect.messageId),target=parent?.targets?.find(t=>t.sessionId===effect.sessionId);clearPreviousDeliveryFailure(effect);
            if(target){target.status=effect.status;target.deliveryMode='queue';clearPreviousDeliveryFailure(target);}
            this.engine.store.save();continue;
          }
          if (answer.status !== 'completed' || answer.clientId !== effect.requestId || answer.nativeThreadId !== source.nativeThreadId || !answer.nativeTurnId || !answer.text) continue;
          fence();
          const issued = this.engine.issueConnector(source.id), binding = this.engine.connector(issued.token);
          const deliveryId = 'codex-' + hash(effect.requestId);
          this.engine.discussions.contribute({ id: effect.discussionId, text: answer.text, nativeTurnId: answer.nativeTurnId, deliveryId, replyTo: effect.messageId }, binding);
          Object.assign(receipt, { status: 'completed', nativeTurnId: answer.nativeTurnId, reconciled: true, retryAllowed: false });
          Object.assign(effect, { status: 'native-agent-replied', nativeThreadId: answer.nativeThreadId, nativeTurnId: answer.nativeTurnId, uncertainOutcome: false, usage: answer.usage, reconciled: true });
          const group = this.engine.discussions.group(effect.discussionId), target = group.messages.find(message => message.id === effect.messageId)?.targets.find(target => target.sessionId === effect.sessionId);
          clearPreviousDeliveryFailure(effect);
          if (target) { target.status = effect.status; clearPreviousDeliveryFailure(target); }
          this.engine.store.save(); reconciled.push(effect.requestId);
          // Reconciliation publishes the already completed reply only. It
          // never reroutes old mentions or starts another conversation turn.
        } catch { /* Preserve uncertainty; reading a reply never retries input. */ }
        finally { adapter?.close(); }
      }
      return { reconciled, nativeInputRetried: false };
    } finally { this.reconciling = false; }
  }
  async refreshTools(host) {
    if (!['local',REMOTE_HOST].includes(host)) return { status: 'native-host-unavailable' };
    const adapter = this.adapterFactory({ host });
    try { await adapter.open(); await adapter.request('config/mcpServer/reload', null); return { status: 'refresh-requested-for-next-native-turn' }; }
    catch { return { status: 'native-refresh-unavailable' }; }
    finally { adapter.close(); }
  }
  close() {
    if (this.closePromise) return this.closePromise;
    this.closed = true; clearInterval(this.recoveryTimer);
    this.closePromise = (async () => {
      const pending = [...this.pending.values()], closures = [];
      const detach = () => {
        for (const adapter of [...this.adapters.values(), ...this.sideAdapters]) {
          try { closures.push(Promise.resolve(adapter.close()).catch(() => {})); } catch { /* Preserve durable receipts if a transport close fails. */ }
        }
      };
      // Closing the companion is not permission to cancel input already owned
      // by the native daemon. Disconnect persists uncertainty for later reads.
      detach();
      let timer;
      try { await Promise.race([Promise.allSettled([...pending, ...closures]), new Promise(resolve => { timer = setTimeout(resolve, 2000); })]); }
      finally { clearTimeout(timer); }
      return { status: 'closed', nativeCancellationRequested: false };
    })();
    return this.closePromise;
  }
}
