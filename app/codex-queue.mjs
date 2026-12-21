import { nativeExecution } from './native-execution.mjs';
import { REMOTE_HOST, SSH_ALIAS, executesHere, sshAliasForHost } from "./remote-host.mjs";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { Duplex } from "node:stream";
import { posix } from "node:path";
import { hostPaths, hostOS } from "./platform.mjs";

const fail = (code, uncertainOutcome = false, receipt = null) =>
  Object.assign(new Error(code), { code, uncertainOutcome, receipt });
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function finiteNativePolicy(sandbox, approval, reviewer, fullAccessGranted = false) {
  if (!sandbox || typeof sandbox !== "object" || !["readOnly", "workspaceWrite", "dangerFullAccess"].includes(sandbox.type)) return false;
  if (sandbox.type === "dangerFullAccess" && !fullAccessGranted) return false;
  if (sandbox.networkAccess !== undefined && typeof sandbox.networkAccess !== "boolean") return false;
  if (sandbox.type === "workspaceWrite") {
    if (sandbox.writableRoots !== undefined && (!Array.isArray(sandbox.writableRoots) || sandbox.writableRoots.some(root => typeof root !== "string" || !posix.isAbsolute(root)))) return false;
    if (["excludeSlashTmp", "excludeTmpdirEnvVar"].some(key => sandbox[key] !== undefined && typeof sandbox[key] !== "boolean")) return false;
  }
  if (!["user", "auto_review", "guardian_subagent"].includes(reviewer)) return false;
  if (typeof approval === "string") return ["untrusted", "on-request", "never"].includes(approval);
  const granular = approval?.granular, required = ["mcp_elicitations", "rules", "sandbox_approval"], optional = ["request_permissions", "skill_approval"];
  return !!(granular && Object.keys(approval).length === 1 && required.every(key => typeof granular[key] === "boolean") && Object.entries(granular).every(([key, value]) => [...required, ...optional].includes(key) && typeof value === "boolean"));
}
export class CodexQueueAdapter {
  constructor({
    host = REMOTE_HOST,
    platform = process.platform,
    spawnProcess = spawn,
    persistReceipt,
    loadReceipt = async () => null,
    persistPermissionProof,
    loadPermissionProof = async () => null,
    pollIntervalMs = 2000,
    queueWaitTimeoutMs = 1800000,
    steeringSupported = false,
    handshakeTimeoutMs = 8000,
  } = {}) {
    if (!["local", REMOTE_HOST].includes(host)) throw fail("shared_daemon_host_not_qualified");
    this.paths = hostPaths(host, platform);
    this.platform = platform;
    if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 20 || pollIntervalMs > 5000 || !Number.isInteger(queueWaitTimeoutMs) || queueWaitTimeoutMs < 20 || queueWaitTimeoutMs > 1800000) throw fail("invalid_native_delivery_poll_bound");
    Object.assign(this, { host, spawnProcess, persistReceipt, loadReceipt, persistPermissionProof, loadPermissionProof, steeringSupported });
    if (!Number.isInteger(handshakeTimeoutMs) || handshakeTimeoutMs < 20 || handshakeTimeoutMs > 20000) throw fail("invalid_native_handshake_bound");
    this.handshakeTimeoutMs = handshakeTimeoutMs;
    this.events = new EventEmitter();
    this.pending = new Map();
    this.proofs = new Map();
    this.inflight = new Set();
    this.bindingThreads = new Set();
    this.activeOwnedTurns = new Map();
    this.readTargets = new Map();
    this.nextId = 1;
    this.pollIntervalMs = pollIntervalMs; this.queueWaitTimeoutMs = queueWaitTimeoutMs;
  }
  async open() {
    if (this.child) return;
    const { default: WebSocket } = await import("ws");
    const execution=nativeExecution(this.host,'codex',['app-server','proxy']);
    if (!executesHere(this.host) && hostOS(this.host)!=='Windows') execution.args=[sshAliasForHost(this.host),'codex app-server proxy'];
    this.child = this.spawnProcess(
      execution.file, execution.args,
      // Windows OpenSSH needs overlapped handles for duplex input before EOF.
      { windowsHide: true, shell: false, stdio: Array(3).fill(!executesHere(this.host) && this.platform === "win32" ? "overlapped" : "pipe") },
    );
    this.child.stderr.on("data", () => {});
    const disconnected = () => {
      for (const request of this.pending.values()) {
        clearTimeout(request.timer);
        request.reject(Object.assign(fail("native_proxy_disconnected", true), { rpcMethod: request.method }));
      }
      this.pending.clear();
      this.events.emit("disconnect");
    };
    this.child.on("error", disconnected);
    this.child.on("close", disconnected);
    // The native proxy relays raw UDS bytes. Use the standard WebSocket library
    // over that duplex; standalone app-server --stdio has a different JSONL transport.
    const bridge = Duplex.from({
      readable: this.child.stdout,
      writable: this.child.stdin,
    });
    this.websocket = new WebSocket("ws://localhost/", {
      createConnection: () => bridge,
      handshakeTimeout: this.handshakeTimeoutMs,
      maxPayload: 1024 * 1024,
      perMessageDeflate: false,
    });
    this.websocket.on("error", disconnected);
    this.websocket.on("close", disconnected);
    this.websocket.on("message", (payload, isBinary) => {
      if (isBinary) {
        this.close();
        return;
      }
      let message;
      try {
        message = JSON.parse(payload.toString("utf8"));
      } catch {
        this.close();
        return;
      }
      if (message.id !== undefined && !message.method) {
        const request = this.pending.get(message.id);
        if (request) {
          this.pending.delete(message.id);
          clearTimeout(request.timer);
          message.error
            ? request.reject(Object.assign(fail("native_rpc_rejected", true), { rpcMethod: request.method, nativeRpcCode: message.error.code }))
            : request.resolve(message.result);
        }
      } else if (message.method && message.id !== undefined) {
        const params = message.params ?? {};
        const owned = this.activeOwnedTurns.get(params.threadId + "\0" + params.turnId);
        if (!owned) {
          this.events.emit("foreign-native-request", { host: this.host, method: message.method, requestId: message.id, nativeThreadId: params.threadId ?? null, nativeTurnId: params.turnId ?? null });
          return;
        }
        if (message.method.includes("requestApproval")) {
          this.events.emit("native-attention", { host: this.host, kind: "approval-required", method: message.method, requestId: message.id,
            nativeThreadId: params.threadId ?? null, nativeTurnId: params.turnId ?? null, action: "native owner response required; client approval preserved" });
          // Native clients own approval decisions. Notification delivery never
          // accepts or declines a command on the owner's behalf.
        } else {
          this.events.emit("native-attention", { host: this.host, kind: "native-interaction-required", method: message.method, requestId: message.id, nativeThreadId: params.threadId ?? null, nativeTurnId: params.turnId ?? null, action: "native owner response required" });
        }
      } else this.events.emit("notification", message);
    });
    try {
      await new Promise((resolve, reject) => {
        // HTTP's socket timeout is not sufficient for a child-process duplex.
        const timer = setTimeout(() => reject(fail("native_websocket_handshake_failed")), this.handshakeTimeoutMs);
        const finish = callback => value => { clearTimeout(timer); callback(value); };
        this.websocket.once("open", finish(resolve));
        this.websocket.once("error", finish(() => reject(fail("native_websocket_handshake_failed"))));
        this.websocket.once("close", finish(() => reject(fail("native_proxy_disconnected"))));
      });
    } catch (error) { this.close(); throw error; }
    const result = await this.request("initialize", {
      clientInfo: {
        name: "agentspaces_desktop_queue",
        title: "AgentSpaces Desktop",
        version: "0.1.0",
      },
      capabilities: { experimentalApi: true },
    });
    this.serverInfo = { userAgent: typeof result?.userAgent === 'string' ? result.userAgent.slice(0, 200) : null };
    this.send({ method: "initialized", params: {} });
    return result;
  }
  send(message) {
    if (this.websocket?.readyState !== 1)
      throw fail("native_websocket_not_ready");
    this.websocket.send(JSON.stringify(message));
  }
  request(method, params, timeoutMs = 8000) {
    if (method === "turn/interrupt") return Promise.reject(fail("native_turn_cancellation_disabled"));
    if (!this.child) return Promise.reject(fail("native_proxy_not_connected"));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Object.assign(fail("native_rpc_timeout", true), { rpcMethod: method }));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.send({ id, method, params });
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(Object.assign(fail("native_proxy_disconnected", true), { rpcMethod: method }));
      }
    });
  }
  close() {
    this.websocket?.terminate();
    this.child?.kill?.("SIGTERM");
    this.child = null;
  }
  async createOwnedThread({ cwd, grant, ownedScratch, model } = {}) {
    if (
      grant !== true ||
      ownedScratch !== true ||
      typeof cwd !== "string" ||
      !/^\/tmp\/agentspaces-[a-zA-Z0-9_-]+$/.test(cwd)
    )
      throw fail("owned_scratch_and_creation_grant_required");
    const config = { web_search: "disabled", mcp_servers: {} };
    for (const feature of [
      "hooks",
      "shell_tool",
      "unified_exec",
      "apps",
      "plugins",
      "browser_use",
      "computer_use",
      "image_generation",
      "view_image",
      "shell_snapshot",
      "skill_mcp_dependency_install",
    ])
      config["features." + feature] = false;
    const result = await this.request("thread/start", {
      cwd,
      sandbox: "read-only",
      approvalPolicy: "never",
      ephemeral: false,
      config,
      ...(model ? { model } : {}),
      developerInstructions:
        "Answer only from the supplied question and evidence. Never use tools, modify files, contact agents, or request escalations. Keep replies short.",
      serviceName: "agentspaces_desktop_owned_queue_proof",
    });
    const id = result.thread?.id;
    if (
      !id ||
      result.sandbox?.type !== "readOnly" ||
      result.sandbox.networkAccess === true ||
      result.cwd !== cwd ||
      result.approvalPolicy !== "never"
    )
      throw fail("native_readonly_permission_not_verified");
    const proof = {
      nativeThreadId: id,
      host: this.host,
      cwd,
      sandbox: result.sandbox,
      approvalPolicy: result.approvalPolicy,
      activePermissionProfile: result.activePermissionProfile ?? null,
      verifiedAt: new Date().toISOString(),
      source: "owned-native-thread-start-response",
    };
    this.proofs.set(id, proof);
    return {
      nativeThreadId: id,
      permissionProof: proof,
      limitations: [
        "Proof covers this owned session; arbitrary existing thread permission profiles are not exposed by metadata reads",
        "No hard native output-token cap",
        "Managed native configuration remains authoritative",
      ],
    };
  }
  async bindExistingThread({ threadId, cwd, grant } = {}) {
    if (this.host === "local") throw fail("local_native_loaded_target_required");
    const executionGranted = grant === true || grant?.execution === true;
    const fullAccessGranted = grant?.execution === true && grant.allowFullAccess === true;
    if (!executionGranted || !UUID.test(threadId ?? "") || typeof cwd !== "string" || !this.paths.isAbsolute(cwd) || cwd.includes("\0")) throw fail("existing_thread_identity_and_execution_grant_required");
    if (this.bindingThreads.has(threadId)) throw fail("existing_thread_bind_inflight");
    this.bindingThreads.add(threadId);
    try {
      const response = await this.request("thread/read", { threadId, includeTurns: false });
      const before = response.thread;
      if (!before || before.id !== threadId || before.cwd !== cwd) throw fail("native_existing_thread_identity_mismatch");
      if (!before.status || !["idle", "notLoaded"].includes(before.status.type)) throw fail("native_existing_thread_busy_or_unavailable");
      if (before.canAcceptDirectInput === false || before.ephemeral) throw fail("native_existing_thread_cannot_accept_input");
      // A native cold resume may dispatch its prior queue. Binding must not
      // activate unrelated messages before this exact targeted request exists.
      const queued = await this.request("thread/queue/list", { threadId, limit: 1 });
      if (!Array.isArray(queued.data) || queued.data.length || queued.nextCursor) throw fail("native_existing_thread_pending_queue");
      const resumed = await this.request("thread/resume", { threadId }, 30000);
      const after = resumed.thread;
      if (!after || after.id !== threadId || after.cwd !== cwd || resumed.cwd !== cwd || after.status?.type !== "idle" || after.ephemeral || after.canAcceptDirectInput === false) throw fail("native_existing_thread_resume_not_eligible");
      if (!finiteNativePolicy(resumed.sandbox, resumed.approvalPolicy, resumed.approvalsReviewer, fullAccessGranted)) throw fail("native_existing_permission_policy_not_qualified");
      const proof = { nativeThreadId: threadId, host: this.host, cwd, sandbox: structuredClone(resumed.sandbox), approvalPolicy: structuredClone(resumed.approvalPolicy), approvalsReviewer: resumed.approvalsReviewer,
        activePermissionProfile: resumed.activePermissionProfile ?? null, fullAccessGranted, verifiedAt: new Date().toISOString(), source: "existing-native-thread-resume-response" };
      if (this.persistPermissionProof) await this.persistPermissionProof(structuredClone(proof));
      this.proofs.set(threadId, proof);
      return { nativeThreadId: threadId, permissionProof: proof, limitations: ["Native configuration and approvals preserved; no policy overrides", "Native tools follow preserved policy; approval requests remain with the native client", "Persisted permission evidence requires explicit rebind after restart", "Output token ceiling is checked after completion"] };
    } finally { this.bindingThreads.delete(threadId); }
  }
  async bindLoadedThread({ threadId, cwd, grant } = {}) {
    if (grant?.execution !== true || grant.allowExistingNativePolicy !== true || !UUID.test(threadId ?? "") || typeof cwd !== "string" || !this.paths.isAbsolute(cwd) || cwd.includes("\0")) throw fail("loaded_native_input_grant_required");
    const response = await this.request("thread/read", { threadId, includeTurns: false }), thread = response.thread;
    if (!thread || thread.id !== threadId || thread.cwd !== cwd) throw fail("native_loaded_target_identity_mismatch");
    if (!["active", "idle"].includes(thread.status?.type) || thread.canAcceptDirectInput !== true || thread.ephemeral) throw fail("native_loaded_target_not_available");
    const proof = { nativeThreadId: threadId, host: this.host, cwd, source: "loaded-native-input-target", policyKnown: false, allowExistingNativePolicy: true, verifiedAt: new Date().toISOString() };
    this.proofs.set(threadId, proof);
    return { nativeThreadId: threadId, permissionProof: proof, limitations: ["Loaded native input target only; effective sandbox and approval policy are not asserted", "Explicit owner accepts existing native policy; no settings are overridden", "Correlated approval requests raise attention without responding for the owner"] };
  }
  async bindReadTarget({ threadId, cwd, grant } = {}) {
    if (grant !== true || !UUID.test(threadId ?? "") || typeof cwd !== "string" || !this.paths.isAbsolute(cwd) || cwd.includes("\0")) throw fail("native_read_target_grant_required");
    const result = await this.request("thread/read", { threadId, includeTurns: false });
    if (!result.thread || result.thread.id !== threadId || result.thread.cwd !== cwd) throw fail("native_read_target_identity_mismatch");
    const target = { nativeThreadId: threadId, host: this.host, cwd, source: "native-readonly-metadata-target" };
    this.readTargets.set(threadId, target);
    return { nativeThreadId: threadId, readTarget: { ...target }, executionAuthorized: false };
  }
  async eligible(threadId) {
    const response = await this.request("thread/read", {
      threadId,
      includeTurns: false,
    });
    const thread = response.thread;
    if (!thread || thread.id !== threadId)
      return { eligible: false, reason: "native_thread_mismatch" };
    if (thread.status?.type === "notLoaded" || !thread.status)
      return {
        eligible: false,
        reason: "cold_thread_requires_native_owner_resume",
      };
    let proof = this.proofs.get(threadId);
    if (!proof) {
      const saved = await this.loadPermissionProof(threadId);
      if (saved?.nativeThreadId === threadId && saved.host === this.host && saved.source === "existing-native-thread-resume-response") {
        proof = { ...saved, requiresRebind: true }; this.proofs.set(threadId, proof);
      }
    }
    if (!proof)
      return {
        eligible: false,
        reason: "native_readonly_permission_not_verified",
      };
    if (proof.requiresRebind) return { eligible: false, reason: "native_permission_proof_requires_rebind" };
    if (proof.host !== this.host || proof.nativeThreadId !== threadId) return { eligible: false, reason: "native_permission_proof_identity_mismatch" };
    if (proof.source === "loaded-native-input-target" && (proof.policyKnown !== false || proof.allowExistingNativePolicy !== true || !["active", "idle"].includes(thread.status?.type) || thread.canAcceptDirectInput !== true)) return { eligible: false, reason: "native_loaded_target_not_available" };
    if (proof.source === "existing-native-thread-resume-response" && !finiteNativePolicy(proof.sandbox, proof.approvalPolicy, proof.approvalsReviewer, proof.fullAccessGranted === true)) return { eligible: false, reason: "native_existing_permission_policy_not_qualified" };
    if (
      thread.cwd !== proof.cwd ||
      thread.ephemeral ||
      thread.canAcceptDirectInput === false
    )
      return { eligible: false, reason: "native_thread_not_eligible" };
    return {
      eligible: true,
      nativeThreadId: threadId,
      status: thread.status.type,
      permissionProof: proof,
    };
  }
  async reconcile({ threadId, clientId, grant } = {}) {
    if (grant !== true || !this.proofs.has(threadId))
      throw fail("reconciliation_grant_and_permission_proof_required");
    const queue = await this.request("thread/queue/list", {
      threadId,
      limit: 100,
    });
    const pending = queue.data?.find(
      (item) => item.clientUserMessageId === clientId,
    );
    if (pending)
      return {
        status: "queued",
        nativeThreadId: threadId,
        clientId,
        queuedSubmissionId: pending.id,
      };
    const turns = await this.request("thread/turns/list", {
      threadId,
      limit: 100,
      itemsView: "summary",
    });
    const turn = (turns.data ?? turns.turns ?? []).find((t) =>
      t.items?.some(
        (item) => item.type === "userMessage" && item.clientId === clientId,
      ),
    );
    if (!turn)
      return {
        status: "uncertain",
        nativeThreadId: threadId,
        clientId,
        retryAllowed: false,
      };
    return {
      status: turn.status,
      nativeThreadId: threadId,
      nativeTurnId: turn.id,
      clientId,
      retryAllowed: false,
    };
  }
  async steer(args={}) {
    return this.deliverMessage(args,'steer');
  }
  async queueMessage(args={}) {
    return this.deliverMessage(args,'queue');
  }
  async deliverMessage(args,mode) {
    if(this.inflight.has(args.clientId))throw fail('request_already_inflight');
    this.inflight.add(args.clientId);
    try{return await this.executeMessage(args,mode);}finally{this.inflight.delete(args.clientId);}
  }
  async executeMessage({threadId,clientId,question,grant,dispatchFence,signal}={},mode){
    if(grant!==true||typeof this.persistReceipt!=='function')throw fail('execution_grant_and_durable_receipt_required');
    if(typeof question!=='string'||!question.trim()||question.length>12000||typeof clientId!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(clientId)||dispatchFence!==undefined&&typeof dispatchFence!=='function')throw fail('invalid_steering_request');
    if(signal?.aborted)throw fail('cancelled');
    const existing=await this.loadReceipt(clientId);if(existing)throw fail('receipt_exists_reconcile_without_retry',true,existing);
    if(mode==='steer'&&!this.steeringSupported)return {supported:false,reason:'native_steering_unqualified'};
    const eligible=await this.eligible(threadId);if(!eligible.eligible)throw fail(eligible.reason);
    let turn;
    if(mode==='steer'){
      if(eligible.permissionProof.source!=='loaded-native-input-target'||eligible.status!=='active')return {supported:false,reason:'native_target_not_active'};
      const turns=await this.request('thread/turns/list',{threadId,limit:1,itemsView:'summary',sortDirection:'desc'});turn=turns.data?.[0];
      if(turn?.status!=='inProgress'||typeof turn.id!=='string'||!turn.id||turn.id.length>200)return {supported:false,reason:'native_active_turn_unknown'};
    }
    const receipt={clientId,nativeThreadId:threadId,nativeTurnId:turn?.id??null,host:this.host,deliveryMode:mode,expectExplicitReply:true,status:'prepared',retryAllowed:false,preparedAt:new Date().toISOString(),permissionProof:structuredClone(eligible.permissionProof)};
    await this.persistReceipt({...receipt});
    const checkFence=async()=>{
      let permitted=!signal?.aborted;
      if(dispatchFence)try{permitted=permitted&&(await dispatchFence())!==false;}catch{permitted=false;}
      if(!permitted){receipt.status='not-dispatched';receipt.undispatched=true;await this.persistReceipt({...receipt});throw fail('native_dispatch_grant_revoked',false,receipt);}
    };
    await checkFence();receipt.status='dispatching';await this.persistReceipt({...receipt});await checkFence();
    try{
      const response=await this.request(mode==='steer'?'turn/steer':'thread/queue/add',{threadId,...(turn?{expectedTurnId:turn.id}:{}),clientUserMessageId:clientId,input:[{type:'text',text:question}]});
      if(mode==='steer'&&response?.turnId!==turn.id||mode==='queue'&&(typeof response?.queuedSubmission?.id!=='string'||!response.queuedSubmission.id||response.queuedSubmission.clientUserMessageId!==clientId))throw fail('native_message_ack_identity_mismatch',true);
      if(mode==='queue')receipt.queuedSubmissionId=response.queuedSubmission.id;
      receipt.status=mode==='steer'?'steered':'queued';receipt.acceptedAt=new Date().toISOString();await this.persistReceipt({...receipt});
      // The active turn belongs to the native owner. Its output, usage and
      // approvals are never collected or forwarded as this message's answer.
      return {supported:true,nativeThreadId:threadId,nativeTurnId:turn?.id??null,receipt:{...receipt},replyMode:'explicit-discussion-contribution'};
    }catch{
      receipt.status='uncertain';receipt.nativeCancellationRequested=false;await this.persistReceipt({...receipt}).catch(()=>{});
      throw fail(mode==='steer'?'native_steer_ack_uncertain':'native_queue_ack_uncertain',true,receipt);
    }
  }
  async answer(args = {}) {
    if (this.inflight.has(args.clientId))
      throw fail("request_already_inflight");
    this.inflight.add(args.clientId);
    try {
      return await this.executeAnswer(args);
    } finally {
      this.inflight.delete(args.clientId);
    }
  }
  async findOwnSummary(threadId, clientId, maxTurns = 100) {
    let cursor = null, observed = 0; const visited = new Set();
    while (observed < maxTurns) {
      const result = await this.request("thread/turns/list", { threadId, limit: Math.min(8, maxTurns - observed), itemsView: "summary", ...(cursor ? { cursor } : {}) });
      const turns = result.data ?? result.turns ?? []; observed += turns.length;
      const matches = turns.filter(turn => turn.items?.some(item => item.type === "userMessage" && item.clientId === clientId));
      if (matches.length === 1) return matches[0];
      if (matches.length > 1) return null;
      cursor = result.nextCursor;
      if (!cursor || !turns.length || visited.has(cursor)) break; visited.add(cursor);
    }
    return null;
  }
  async ownFinalText(threadId, turn) {
    const extract = items => {
      const messages = items.filter(item => item.type === "agentMessage" && typeof item.text === "string" && item.phase !== "commentary");
      const finals = messages.filter(item => item.phase === "final_answer");
      return finals.length ? finals.map(item => item.text).join("\n") : messages.at(-1)?.text ?? "";
    };
    let text = extract(turn.items ?? []);
    if (text) { if (text.length > 8000) throw fail("native_answer_output_limit", true); return text; }
    // Read only the already-correlated own turn. Never hydrate unrelated turns.
    const ownItems = []; let cursor = null; const visited = new Set();
    for (let page = 0; page < 16; page++) {
      const response = await this.request("thread/items/list", { threadId, turnId: turn.id, limit: 16, ...(cursor ? { cursor } : {}) });
      for (const entry of response.data ?? []) {
        if (entry.turnId !== turn.id) throw fail("native_own_item_identity_mismatch", true);
        if (entry.item?.type === "agentMessage") ownItems.push(entry.item);
      }
      cursor = response.nextCursor;
      if (!cursor) { text = extract(ownItems); if (text.length > 8000) throw fail("native_answer_output_limit", true); return text; }
      if (visited.has(cursor)) break; visited.add(cursor);
    }
    throw fail("native_own_items_incomplete", true);
  }
  async reconcileAnswer({ threadId, clientId, grant } = {}) {
    if (grant !== true || typeof clientId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(clientId)) throw fail("reconciliation_grant_required");
    const target = this.readTargets.get(threadId);
    if (target) {
      const result = await this.request("thread/read", { threadId, includeTurns: false });
      if (target.host !== this.host || !result.thread || result.thread.id !== target.nativeThreadId || result.thread.cwd !== target.cwd) throw fail("native_read_target_identity_mismatch");
    } else { const eligible = await this.eligible(threadId); if (!eligible.eligible) throw fail(eligible.reason); }
    const turn = await this.findOwnSummary(threadId, clientId);
    if (turn) {
      const users=(turn.items??[]).filter(item=>item.type==='userMessage');
      if(users.length!==1||users[0].clientId!==clientId)return {status:'explicit-reply-required',nativeThreadId:threadId,nativeTurnId:turn.id,clientId,retryAllowed:false};
      if (turn.status === "completed") {
        let text;
        try { text = await this.ownFinalText(threadId, turn); } catch (error) { if (error.code === "native_answer_output_limit") return { status: "uncertain", reason: "output_limit", nativeThreadId: threadId, nativeTurnId: turn.id, clientId, retryAllowed: false }; throw error; }
        if (!text.trim()) return { status: "uncertain", nativeThreadId: threadId, nativeTurnId: turn.id, clientId, retryAllowed: false };
        return { status: "completed", nativeThreadId: threadId, nativeTurnId: turn.id, clientId, text, usage: { inputTokens: null, outputTokens: null, totalTokens: null, known: false }, retryAllowed: false };
      }
      return { status: turn.status, nativeThreadId: threadId, nativeTurnId: turn.id, clientId, retryAllowed: false };
    }
    const queue = await this.request("thread/queue/list", { threadId, limit: 100 });
    const pending = queue.data?.find(item => item.clientUserMessageId === clientId);
    return pending ? { status: "queued", nativeThreadId: threadId, clientId, queuedSubmissionId: pending.id, retryAllowed: false } : { status: "uncertain", nativeThreadId: threadId, clientId, retryAllowed: false };
  }
  async executeAnswer({
    threadId,
    clientId,
    question,
    grant,
    budget,
    signal,
    dispatchFence,
  } = {}) {
    if (dispatchFence !== undefined && typeof dispatchFence !== "function") throw fail("invalid_dispatch_fence");
    if (grant !== true || typeof this.persistReceipt !== "function")
      throw fail("execution_grant_and_durable_receipt_required");
    if (
      !Number.isInteger(budget?.timeoutMs) ||
      budget.timeoutMs <= 0 ||
      budget.timeoutMs > 90000 ||
      !Number.isInteger(budget?.maxOutputTokens) ||
      budget.maxOutputTokens <= 0 ||
      budget.maxOutputTokens > 800
    )
      throw fail("invalid_queue_budget");
    if (
      typeof question !== "string" ||
      !question.trim() ||
      question.length > 12000 ||
      typeof clientId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(clientId)
    )
      throw fail("invalid_queue_question_or_client_id");
    if (signal?.aborted) throw fail("cancelled");
    const existing = await this.loadReceipt(clientId);
    if (existing)
      throw fail(
        "receipt_exists_reconcile_without_retry",
        !["completed", "not-dispatched"].includes(existing.status),
        existing,
      );
    const eligible = await this.eligible(threadId);
    if (!eligible.eligible) throw fail(eligible.reason);
    const receipt = {
      clientId,
      nativeThreadId: threadId,
      host: this.host,
      status: "prepared",
      deliveryMode:'queue',
      queuedSubmissionId: null,
      nativeTurnId: null,
      retryAllowed: false,
      preparedAt: new Date().toISOString(),
      permissionProof: structuredClone(eligible.permissionProof),
    };
    await this.persistReceipt({ ...receipt }); // Durable allocation before any queue mutation.
    const checkDispatchFence = async persist => {
      if (!dispatchFence) return;
      let allowed = false;
      try { allowed = (await dispatchFence()) !== false; } catch { /* Source grant details stay private. */ }
      if (allowed) return;
      receipt.status = "not-dispatched"; receipt.undispatched = true; receipt.retryAllowed = false;
      try { await persist(); } catch { throw fail("receipt_persistence_failed", false, { ...receipt }); }
      throw fail("native_dispatch_grant_revoked", false, { ...receipt });
    };
    await checkDispatchFence(() => this.persistReceipt({ ...receipt }));
    let usage = {
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        known: false,
      },
      text = "",
      timer,
      pollTimer,
      pollDelay = this.pollIntervalMs,
      settled = false,
      stopping = false;
    let saveTail = Promise.resolve();
    const save = () => {
      const copy = { ...receipt };
      saveTail = saveTail.then(() => this.persistReceipt(copy));
      return saveTail;
    };
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        clearTimeout(pollTimer);
        signal?.removeEventListener("abort", cancel);
        this.events.off("notification", notification);
        this.events.off("disconnect", disconnect);
        for (const [key, owner] of this.activeOwnedTurns) if (owner === clientId) this.activeOwnedTurns.delete(key);
      };
      const finish = async (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          await saveTail;
        } catch {
          error = fail("receipt_persistence_failed", receipt.undispatched !== true, { ...receipt });
        }
        if (error) reject(error);
        else
          resolve({
            provider: "codex",
            host: this.host,
            executionKind: "native-shared-daemon-queue",
            nativeThreadId: threadId,
            nativeTurnId: receipt.nativeTurnId,
            queuedSubmissionId: receipt.queuedSubmissionId,
            clientId,
            text,
            usage,
            receipt: { ...receipt },
            limitations: [
              "Output token ceiling is post-completion checked",
              "Native source session owns configuration and approval rules",
            ],
          });
      };
      const stop = async (code) => {
        if (settled || stopping) return;
        stopping = true;
        // Observation controls never cancel native execution. Revocation may
        // withdraw only an exact pending input; a dispatch race stays native-owned.
        if (code === "native_delivery_grant_revoked" && !receipt.nativeTurnId && receipt.queuedSubmissionId) {
          try {
            const result = await this.request("thread/queue/delete", { threadId, queuedSubmissionId: receipt.queuedSubmissionId });
            if (result.deleted === true) receipt.status = "input-withdrawn";
          } catch { /* Keep the durable receipt when withdrawal is uncertain. */ }
        }
        receipt.observationEnded = true;
        receipt.observationReason = code;
        receipt.nativeCancellationRequested = false;
        await save().catch(() => {});
        await finish(fail(code, true, { ...receipt }));
      };
      const cancel = () => {
        void stop("cancelled");
      };
      const disconnect = () => {
        receipt.status = "uncertain";
        void save().then(
          () => finish(fail("native_proxy_disconnected", true, { ...receipt })),
          () =>
            finish(fail("receipt_persistence_failed", true, { ...receipt })),
        );
      };
      const notification = (event) => {
        const p = event.params ?? {};
        if (p.threadId !== threadId || settled || stopping) return;
        const item = p.item;
        if (item?.type === "userMessage" && item.clientId === clientId) {
          if (typeof p.turnId !== "string" || !p.turnId || p.turnId.length > 200) return;
          if (receipt.nativeTurnId && receipt.nativeTurnId !== p.turnId) return;
          if (!receipt.nativeTurnId && eligible.permissionProof.source === "loaded-native-input-target") {
            clearTimeout(timer); timer = setTimeout(() => { void stop("native_queue_timeout"); }, budget.timeoutMs);
          }
          receipt.nativeTurnId = p.turnId;
          this.activeOwnedTurns.set(threadId + "\0" + p.turnId, clientId);
          receipt.status = "running";
          void save().catch(() => stop("receipt_persistence_failed"));
        }
        if (
          !receipt.nativeTurnId ||
          (p.turnId ?? p.turn?.id) !== receipt.nativeTurnId
        )
          return;
        if (event.method === "thread/tokenUsage/updated") {
          const u = p.tokenUsage?.last;
          if (
            u &&
            Number.isFinite(u.inputTokens) &&
            Number.isFinite(u.outputTokens)
          )
            usage = {
              inputTokens: u.inputTokens,
              outputTokens: u.outputTokens,
              totalTokens: u.totalTokens ?? u.inputTokens + u.outputTokens,
              known: true,
            };
        }
        if (
          !["existing-native-thread-resume-response", "loaded-native-input-target"].includes(eligible.permissionProof.source) &&
          item &&
          [
            "commandExecution",
            "mcpToolCall",
            "fileChange",
            "webSearch",
          ].includes(item.type)
        ) {
          void stop("unexpected_native_tool_execution");
          return;
        }
        if (event.method === "item/completed" && item?.type === "agentMessage")
          text += (text ? "\n" : "") + (item.text ?? "");
        if (text.length > 16000) {
          void stop("native_answer_output_limit");
          return;
        }
        if (event.method === "turn/completed") {
          receipt.status =
            p.turn.status === "completed" ? "completed" : "failed";
          if (!text)
            text =
              p.turn.items
                ?.filter((item) => item.type === "agentMessage")
                .map((item) => item.text)
                .join("\n") ?? "";
          const error =
            receipt.status !== "completed" || !text
              ? fail("native_queue_turn_failed", true, { ...receipt })
              : usage.known && usage.outputTokens > budget.maxOutputTokens
                ? fail("native_queue_token_budget_exceeded", true, {
                    ...receipt,
                  })
                : null;
          void save().then(
            () => finish(error),
            () =>
              finish(fail("receipt_persistence_failed", true, { ...receipt })),
          );
        }
      };
      const pollOwnDelivery = async () => {
        if (settled || stopping) return;
        if (dispatchFence) {
          let permitted = false; try { permitted = (await dispatchFence()) !== false; } catch { /* No private grant diagnostics. */ }
          if (!permitted) { await stop("native_delivery_grant_revoked", false); return; }
        }
        try {
          const result = await this.request("thread/turns/list", { threadId, limit: 8, itemsView: "summary" });
          if (settled || stopping) return;
          // Inspect only the stable client-ID discriminator. Never retain or
          // publish another native turn's messages or tool arguments.
          const own = (result.data ?? result.turns ?? []).find(turn => turn.items?.some(item => item.type === "userMessage" && item.clientId === clientId));
          if (own && typeof own.id === "string") {
            notification({ method: "item/started", params: { threadId, turnId: own.id, item: { type: "userMessage", clientId } } });
            const reported = own.tokenUsage?.last ?? own.usage;
            if (reported) notification({ method: "thread/tokenUsage/updated", params: { threadId, turnId: own.id, tokenUsage: { last: reported } } });
            if (["completed", "failed", "interrupted"].includes(own.status)) {
              text = own.status === "completed" ? await this.ownFinalText(threadId, own) : "";
              if (text.length > 16000) { await stop("native_answer_output_limit"); return; }
              notification({ method: "turn/completed", params: { threadId, turn: { id: own.id, status: own.status, items: [] } } });
            }
          }
          pollDelay = this.pollIntervalMs;
        } catch (error) {
          if (["native_answer_output_limit", "native_own_item_identity_mismatch", "native_own_items_incomplete"].includes(error.code)) {
            receipt.status = "uncertain"; await save().catch(() => {}); await finish(error); return;
          }
          pollDelay = Math.min(pollDelay * 2, 5000); /* Read uncertainty never retries inference. */
        }
        if (!settled && !stopping) pollTimer = setTimeout(() => { void pollOwnDelivery(); }, pollDelay);
      };
      this.events.on("notification", notification);
      this.events.on("disconnect", disconnect);
      signal?.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(() => {
        void stop("native_queue_timeout");
      }, eligible.permissionProof.source === "loaded-native-input-target" ? this.queueWaitTimeoutMs : budget.timeoutMs);
      receipt.status = "dispatching";
      void save().then(
        async () => {
          if (settled || signal?.aborted) return;
          try {
            await checkDispatchFence(save);
            const response = await this.request("thread/queue/add", {
              threadId,
              clientUserMessageId: clientId,
              input: [
                {
                  type: "text",
                  text:
                    question +
                    "\nReply within " +
                    budget.maxOutputTokens +
                    " tokens." + (["existing-native-thread-resume-response", "loaded-native-input-target"].includes(eligible.permissionProof.source) ? "" : " Do not use tools."),
                },
              ],
            });
            if (typeof response.queuedSubmission?.id !== "string" || !response.queuedSubmission.id || response.queuedSubmission.clientUserMessageId !== clientId) throw fail("native_queue_ack_identity_mismatch", true);
            receipt.queuedSubmissionId = response.queuedSubmission.id;
            if (!receipt.nativeTurnId && !settled) receipt.status = "queued";
            await save();
            this.events.emit("queued", { threadId, clientId, queuedSubmissionId: receipt.queuedSubmissionId, status: "queued" });
            if (eligible.permissionProof.source === "loaded-native-input-target" && !settled && !stopping) pollTimer = setTimeout(() => { void pollOwnDelivery(); }, this.pollIntervalMs);
          } catch (error) {
            if (error.code === "native_dispatch_grant_revoked" || receipt.undispatched === true) { await finish(error); return; }
            if (!settled) {
              receipt.status = "uncertain";
              await save().catch(() => {});
              await stop("native_queue_ack_uncertain");
            }
          }
        },
        () => finish(fail("receipt_persistence_failed", false, { ...receipt })),
      );
    });
  }
}
