import {startAntigravityQueue,noteAntigravityFetch} from './antigravity-queue.mjs';
import {createPairingHost} from './device-pairing.mjs';
import {desktopSetup,startGuidedSetup} from './desktop-setup.mjs';
import { isDirectApi, directApiStatus } from './api-answer.mjs';
import { scopedEvidence } from './agent-evidence.mjs';
import {createProviderInventory} from './provider-inventory.mjs';
import {connectionOverview,inspectConnection} from './connection-overview.mjs';
import {changeLaneProfile} from './lane-profile.mjs';
import {noteLaneInboxFetch} from './lane-status.mjs';
import {deliveryPolicy,changeDeliveryPolicy,readWakeBudget} from './delivery-policy.mjs';
import {createFederation} from './company-federation.mjs';
import {createPartnerRooms} from './partner-rooms.mjs';
import * as antigravity from './antigravity-reviews.mjs';
import {COMPANION_ROLE,COMPANION_SOURCE_HOST,executesHere} from './remote-host.mjs';
import { contributionReceipt } from './agent-message.mjs';
import { createBridgeHealth, probeRemoteBridge } from './bridge-health.mjs';
import { observedFleet } from './observed-fleet.mjs';
import { UpdateGate } from './update-gate.mjs';
import {nativeWakeReadiness,ensureNativeConnection} from './native-readiness.mjs';
import {ContinuationWaker} from './work-continuation.mjs';
import { ProviderRouting } from "./provider-routing.mjs";
import { RoomSubscriptions } from "./room-subscriptions.mjs";
import { HeadlessJobs } from './headless-jobs.mjs';
import { OwnerApprovalAuth } from './owner-approval-auth.mjs';
import { notifyApproval } from './approval-notification.mjs';
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { homedir } from 'node:os';
import { realpath } from 'node:fs/promises';
import { authorizeGrokRecovery } from './grok-source.mjs';
import { nativeWorkerNode } from './native-worker-node.mjs';
import { join, resolve } from "node:path";
import { Store } from "./store.mjs";
import { Engine } from "./engine.mjs";
import { FabricAdapter } from "./fabric.mjs";
import { openNativeSignIn } from "./native.mjs";
import { NativeThreadCreation } from './native-thread-creation.mjs';
import { scopePathExcluded } from './workspace-map.mjs';
import { nativeAdapterCompatible } from './native-versions.mjs';
import { hostPaths, normalizeHostPath } from './platform.mjs';
import { OwnerBrowserSession } from './owner-browser-session.mjs';
import { RecentHistory } from './recent-history.mjs';
import { addNativeToolPaths } from './native-tool-path.mjs';
import { PeerMessaging } from './peer-messaging.mjs';
import { AgentBroadcast } from './agent-broadcast.mjs';
import { parseAgentSelectors } from './agent-selection.mjs';
import { protectStateDirectory } from "./state-security.mjs";
import { loadWorkspaceFixture } from "./workspace-fixture.mjs";
import { installHostRouter } from "./router-install.mjs";
import { refreshManagedStartup } from "./router-startup.mjs";
import { detectAnswerProviders, activeNativeProcessCount } from "./answer-provider.mjs";
import { WebSocketServer } from "ws";
import { NativeTerminals } from "./native-terminal.mjs";
import { NativeConnections } from "./native-connections.mjs";
import { ChannelHub } from "./channel-hub.mjs";
import { ensureDesktopDiscovery } from "./desktop-discovery.mjs";
import { connectAllOwnedWork } from "./connect-all.mjs";
import { CodexDiscussionHub } from "./codex-discussions.mjs";
import { heldWakes } from './held-wakes.mjs';
import { advanceQuietWake, noteWaitingFetch, allowHeldWake, routeConversation, messageDelivery, readGrokInbox } from "./conversation-routing.mjs";
import { ParticipantConnections } from "./participant-connection.mjs";
import { SourceBindings } from './source-bindings.mjs';
import { resolveNativeSourceMetadata } from './native-source-metadata.mjs';
import { NativeAutoInstaller } from './native-auto-install.mjs';
const ui = fileURLToPath(new URL("../ui/", import.meta.url));
const staticFiles = {
  "/shell.js": "shell.js",
  "/setup-guide.txt": "setup-guide.txt",
  "/setup.js": "setup.js",
  "/setup.css": "setup.css",
  "/federation.js": "federation.js",
  "/federation.css": "federation.css",
  "/product.css": "product.css",
  "/inter-latin.woff2": "inter-latin.woff2",
  "/optical-bridge.webp": "optical-bridge.webp",
  "/ecosystem.js": "ecosystem.js",
  "/space-surface.js": "space-surface.js",
  "/outbox-reply.js": "outbox-reply.js",
  "/shared-folder.js": "shared-folder.js",
  "/ecosystem.css": "ecosystem.css",
  "/": "index.html",
  "/style.css": "style.css",
  "/app.js": "app.js",
  "/native-controls.js": "native-controls.js",
  "/coordinator-preset.js":"coordinator-preset.js",
  "/coordinator-tools.js":"coordinator-tools.js",
  "/commitments.css": "commitments.css",
  "/commitments.js": "commitments.js",
  "/usage-controls.js": "usage-controls.js",
  "/usage-controls.css": "usage-controls.css",
  "/coordinator.js": "coordinator.js",
  "/work-checkpoint.js": "work-checkpoint.js",
  "/checkpoint-note.js": "checkpoint-note.js",
  "/work-board.js": "work-board.js",
  "/digest.js": "digest.js",
  "/historical-recovery.js": "historical-recovery.js",
  "/provider-routing.js": "provider-routing.js",
  "/coordination.js": "coordination.js",
  "/handoff-inbox.js": "handoff-inbox.js",
  "/review-handoff.js": "review-handoff.js",
  "/workspace.js": "workspace.js",
  "/discussions.js": "discussions.js",
  "/discussion-link.js": "discussion-link.js",
  "/ask.js": "ask.js",
  "/native-chat.js": "native-chat.js",
  "/home-chat.js": "home-chat.js",
  "/answer-connection.js": "answer-connection.js",
};
const vendorFiles = {
  "/vendor/xterm.js": fileURLToPath(new URL("../node_modules/@xterm/xterm/lib/xterm.js", import.meta.url)),
  "/vendor/fit.js": fileURLToPath(new URL("../node_modules/@xterm/addon-fit/lib/addon-fit.js", import.meta.url)),
  "/vendor/xterm.css": fileURLToPath(new URL("../node_modules/@xterm/xterm/css/xterm.css", import.meta.url)),
};
const pairingFields = new Map([
  ['status',[]],['enable',['address']],['disable',[]],['invite',[]],['cancel',[]],
  ['approve',['id','code']],['revoke',['id']],
]);
async function pairingRequest(req) {
  if(req.url!=='/api/device-pairing' || req.headers['content-type']?.split(';')[0].trim()!=='application/json')
    throw Error();
  const chunks=[];
  let size=0;
  for await (const chunk of req) {
    if((size+=chunk.length)>2048) throw Error();
    chunks.push(chunk);
  }
  const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const fields=pairingFields.get(data?.action);
  if(!fields || Object.keys(data).length!==fields.length+1 ||
    fields.some(field=>typeof data[field]!=='string' || !data[field] || data[field].length>128))
    throw Error();
  return data;
}
export async function startServer({
  root = resolve(".local"),
  port = 43127,
  forwardedLoopbackPorts = [],
  claudeReviewPeer = null,
  engine: provided,
  terminals: providedTerminals,
  remoteInstall,
  desktopDiscovery = !provided,
  backgroundNative = true,
  allowDemo = false,
  codexAdapterFactory,
  participantInstallRemote,
  participantTunnelFactory,
  participantVerifyBridge,
  sourceMetadataResolver = resolveNativeSourceMetadata,
  localAntigravity,
  automaticInstallLocal,
  automaticInstallRemote,
  nativeThreadAdapterFactory,
  headlessJobOptions,
  pairingFactory,
} = {}) {
  if (COMPANION_ROLE === 'client') throw new Error('This device is configured as a companion client; no independent primary was started');
  if(!Array.isArray(forwardedLoopbackPorts)||forwardedLoopbackPorts.length>16||!forwardedLoopbackPorts.every(p=>Number.isInteger(p)&&p>=1&&p<=65535))throw Error("Invalid forwarded loopback ports");
  const forwarded = new Set(forwardedLoopbackPorts);
  // Only literal loopback authorities at the listener or a locally configured SSH forward.
  // Validate the browser Origin against the exact accepted Host for HTTP and WebSocket.
  const allowedHost = (host,port) => {
    for(const p of [port,...forwarded])if(host==="127.0.0.1:"+p || host==="localhost:"+p)return true;
    return false;
  };
  const store = provided?.store ?? new Store(root),
    fabric = provided?.fabric ?? new FabricAdapter({ stateRoot: root }),
    engine = provided ?? new Engine(store, fabric);
  protectStateDirectory(root);
  if (!provided) addNativeToolPaths();
  if (!provided) await engine.initialize();
  const inventory=createProviderInventory({engine,background:desktopDiscovery&&backgroundNative,onChange:({host})=>refreshMetadata(host)});
  const federation=createFederation(engine,{canWrite:()=>!closing&&!updateGate.draining});
  const partners=createPartnerRooms(engine,{canWrite:()=>!closing&&!updateGate.draining});
  if(desktopDiscovery)startGuidedSetup(engine);
  let desktopStartup = desktopDiscovery ? ensureDesktopDiscovery(engine) : null;
  let connectedWork = null;
  // A restart already has the owner's saved workspace. Reconnect using it
  // without repeating the filesystem inventory and its resource spikes.
  if (desktopStartup && desktopStartup.status !== "cached-native-metadata" &&
      store.data.desktopPreferences?.connectAll) {
    if (engine.workspace.running) desktopStartup.promise.then(() => { connectedWork = connectAllOwnedWork(engine, { hosts: store.data.desktopPreferences.hosts }); });
    else connectedWork = connectAllOwnedWork(engine, { hosts: store.data.desktopPreferences.hosts });
  }
  const providerRouting = new ProviderRouting(engine);
  const roomSubscriptions = new RoomSubscriptions(engine);
  const ownerApprovals = new OwnerApprovalAuth(store, {clock:engine.clock});
  const ownerBrowser = new OwnerBrowserSession(store), recentHistory = new RecentHistory(store);
  const admin = randomBytes(32).toString("hex"),
    instance = randomBytes(16).toString("hex");
  const bridgeHealth = createBridgeHealth();
  let closing = false, devicePairing = null;
  const headlessJobs = new HeadlessJobs(engine,{...headlessJobOptions,admitLaunch:()=>engine.dispatchAllowed()});
  const activeAnswers = new Map();
  let activeMutations = 0;
  const updateGate = new UpdateGate({ blockers: () => {
    const blockers = [];
    if (activeMutations) blockers.push('request-in-progress');
    if (engine.antigravityQueue?.busy) blockers.push('native-submission-unacknowledged');
    if (engine.workspace.running) blockers.push('workspace-indexing');
    if (engine.workBoard.writing) blockers.push('work-board-saving');
    if (codexAgents.reconciling || continuationWaker.running) blockers.push('native-observation-in-progress');
    if (activeAnswers.size || activeNativeProcessCount() || headlessJobs.activeCount()) blockers.push('embedded-native-process');
    if (terminals.list().some(item => ['starting','running'].includes(item.status))) blockers.push('embedded-native-terminal');
    for (const requestId of codexAgents.aborters.keys()) {
      if (!store.data.codexDiscussionNativeReceipts?.[requestId]?.queuedSubmissionId) blockers.push('native-submission-unacknowledged');
    }
    if (Object.values(store.data.channelReceipts ?? {}).some(item => item.status === 'dispatch-allocated')) blockers.push('channel-submission-unacknowledged');
    if (guidedSetup?.busy || automaticConnections?.pending?.size) blockers.push('native-setup-running');
    return blockers;
  } });
  engine.dispatchAllowed = () => backgroundNative && !closing && !updateGate.draining;
  const channels = new ChannelHub(engine);
  engine.nativeWakeReadiness=id=>nativeWakeReadiness(engine,channels,id);
  const codexAgents = new CodexDiscussionHub(engine, { adapterFactory: codexAdapterFactory, onContribution: (group, message) => routeConversation(engine, { codexAgents, channels }, group, message) });
  const nativeThreads = new NativeThreadCreation(engine, { adapterFactory: nativeThreadAdapterFactory, registerSource: async input => {
    const saved = store.data.nativeAutomaticInstallations?.[input.host + ':codex']?.device;
    let device;
    if (saved) { sourceBindings.device(saved.token); device = saved; }
    else device = sourceBindings.issueDevice({ host: input.host, provider: 'codex' });
    const registered = await sourceBindings.register(device.token, { nativeThreadId: input.nativeThreadId, cwd: input.cwd });
    return { sessionId: registered.sessionId };
  } });
  const peerMessages = new PeerMessaging(engine, { resolveTarget: async input => {
    const saved = store.data.nativeAutomaticInstallations?.[input.host + ':' + input.provider]?.device;
    let device;
    if (saved) { sourceBindings.device(saved.token); device = saved; }
    else device = sourceBindings.issueDevice({ host: input.host, provider: input.provider });
    const registered = await sourceBindings.register(device.token, { nativeThreadId: input.nativeThreadId });
    return { sessionId: registered.sessionId };
  } });
  const broadcasts = new AgentBroadcast(engine);
  const routeBatches = async (result,binding) => {
    const batches = [];
    for (const batch of result.batches) {
      const group = engine.discussions.group(batch.discussionId), message = group.messages.find(m => m.id === batch.messageId);
      await routeConversation(engine, { codexAgents, channels }, group, message);
      batches.push({...batch,posting:messageDelivery(message,engine,group,binding)});
    }
    return {...result,batches};
  };
  let routingBroadcast = false;
  const advanceBroadcast = async () => {
    if (routingBroadcast || !engine.dispatchAllowed()) return;
    const receipt = Object.values(store.data.agentBroadcastReceipts).find(item =>
      item.state === 'posted' && !item.routingError && item.nextRouteBatch < item.batches.length);
    if (!receipt) return;
    routingBroadcast = true;
    activeMutations++;
    try {
      const batch = receipt.batches[receipt.nextRouteBatch];
      const group = engine.discussions.group(batch.discussionId);
      const message = group.messages.find(item => item.id === batch.messageId && item.deliveryId === batch.messageDeliveryId);
      if (!message || message.source?.sessionId !== receipt.sourceId) throw new Error('Saved broadcast message unavailable');
      await routeConversation(engine, { codexAgents, channels }, group, message, { maxTargets: 1 });
      if (message.targets.every(target => target.routingAttempted || target.sessionId === receipt.sourceId)) {
        receipt.nextRouteBatch++;
        store.save();
      }
    } catch {
      receipt.routingError = 'saved_broadcast_routing_unavailable';
      store.save();
    } finally {
      activeMutations--;
      routingBroadcast = false;
    }
  };
  const continuationWaker=new ContinuationWaker(engine,{inspect:id=>codexAgents.inspectContinuation(id),route:(group,message)=>routeConversation(engine,{codexAgents,channels},group,message),dispatchAllowed:()=>!closing&&(!engine.dispatchAllowed||engine.dispatchAllowed())});
  let connections, participantConnections, sourceBindings, automaticConnections, guidedSetup;
  const terminals = providedTerminals ?? new NativeTerminals({ resolveLaunch: options => connections.resolveLaunch(options) });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false });
  const json = (res, status, value) => {
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(value));
  };
  const server = http.createServer(async (req, res) => {
    const expected = req.headers.host;
    if (!allowedHost(expected,server.address().port)) {
      json(res, 403, { error: "Host denied" });
      return;
    }
    const styleNonce = randomBytes(24).toString("base64");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'nonce-" + styleNonce + "'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
    );
    if (
      (req.headers.origin && req.headers.origin !== `http://${expected}`) ||
      req.headers["sec-fetch-site"] === "cross-site"
    ) {
      json(res, 403, { error: "Origin denied" });
      return;
    }
    const url = new URL(req.url, `http://${expected}`);
    const isAdmin = req.headers.authorization === `Bearer ${admin}`;
    if (url.pathname === "/favicon.ico" && req.method === "GET") {
      res.writeHead(204);
      res.end();
      return;
    }
    if ((staticFiles[url.pathname] || vendorFiles[url.pathname]) && req.method === "GET") {
      if (url.pathname === "/")
        res.setHeader(
          "Set-Cookie",
          ownerBrowser.cookie(),
        );
      const file = staticFiles[url.pathname] ?? vendorFiles[url.pathname];
      res.setHeader(
        "Content-Type",
        file.endsWith(".txt") ? "text/plain; charset=utf-8" :
        file.endsWith(".woff2") ? "font/woff2" :
        file.endsWith(".webp") ? "image/webp" :
        file.endsWith(".css")
          ? "text/css"
          : file.endsWith(".js")
            ? "text/javascript"
            : "text/html",
      );
      const bytes = readFileSync(vendorFiles[url.pathname] ?? join(ui, file));
      res.end(url.pathname === "/" ? bytes.toString("utf8").replace("<head>", '<head><meta name="terminal-style-nonce" content="' + styleNonce + '">') : bytes);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/native/bridge-probe') {
      const reply = bridgeHealth.respond(url.searchParams.get('nonce'), closing ? 'stopping' : 'running');
      json(res, reply ? 200 : 400, reply ?? { error: 'Invalid probe nonce' }); return;
    }
    const cookie = /\bas_session=([a-f0-9]+)/.exec(
      req.headers.cookie ?? "",
    )?.[1];
    if(url.pathname.startsWith('/api/antigravity/reviews/')){
      if(req.method!=='POST'||updateGate.draining){json(res,503,{error:'Unavailable'});return;}
      const token=/^Bearer (agreview_[a-f0-9]{64})$/.exec(req.headers.authorization??'')?.[1];
      try{if(!antigravity.device(engine,token)){json(res,403,{error:'Review device required'});return;}
        activeMutations++;try{const chunks=[];let n=0;for await(const chunk of req){n+=chunk.length;if(n>16384)throw Error('Too large');chunks.push(chunk);}
        const result=await antigravity.exchange(engine,token,url.pathname.split('/').at(-1),JSON.parse(Buffer.concat(chunks).toString()||'{}'));
        json(res,200,result);}finally{activeMutations--;}
      }catch{json(res,400,{error:'Review unavailable or already answered'});}return;
    }
    if (url.pathname === '/api/device-pairing' && !isAdmin) {
      json(res, 403, {error:'Local administration required'}); return;
    }
    // A participant credential must never borrow a browser's owner cookie.
    // The paired companion viewer cannot manage wake policy, either.
    if (url.pathname.startsWith('/api/ecosystem/') &&
        ((!isAdmin && req.headers.authorization !== undefined) || req.headers['x-agentspaces-link'] !== undefined)) {
      json(res, 403, {error:'Owner access required'}); return;
    }
    let connector = null, registrationDevice = null;
    if (!isAdmin && !ownerBrowser.valid(cookie)) {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
      try {
        if (token) connector = engine.connector(token);
      } catch {}
      if (!connector && token) {
        try { registrationDevice = sourceBindings.device(token); } catch {}
      }
      if (!connector && !registrationDevice) {
        json(res, 401, { error: "Local access required" });
        return;
      }
    }
    let countedMutation = false;
    try {
      if (url.pathname.startsWith('/api/updates/')) {
        if (!isAdmin) { json(res, 403, {error:'Local administration required'}); return; }
        if (req.method === 'GET' && url.pathname === '/api/updates/status') { json(res, 200, updateGate.status()); return; }
        if (req.method !== 'POST') { json(res, 405, {error:'Method denied'}); return; }
        let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 4096) throw Error('Update request too large'); }
        const data = JSON.parse(body || '{}');
        let result;
        if (url.pathname === '/api/updates/prepare') result = updateGate.prepare(data);
        else if (url.pathname === '/api/updates/abort') result = updateGate.abort(data.token);
        else if (url.pathname === '/api/updates/commit') { result = updateGate.commit(data.token); closing = true; setImmediate(() => close()); }
        else { json(res, 404, {error:'Unknown update operation'}); return; }
        json(res, 200, result); return;
      }
      if (req.method === 'POST') {
        if (updateGate.draining) {
          res.setHeader('Retry-After', '5');
          json(res, 503, {error:'companion_update_draining', undispatched:true, retryAllowed:true}); return;
        }
        activeMutations++; countedMutation = true;
      }
      if (url.pathname === '/api/device-pairing') {
        if (req.method !== 'POST') { json(res, 405, {error:'Method denied'}); return; }
        if (!devicePairing || closing) {
          json(res, 503, {error:'Pairing is unavailable on this companion.', unavailable:true}); return;
        }
        try {
          const request = await pairingRequest(req);
          json(res, 200, await devicePairing.control(request));
        } catch (e) {
          json(res, 400, {error:e?.pairing===true ? e.message : 'Check the pairing request and try again.'});
        }
        return;
      }
      if (registrationDevice && (req.method !== 'POST' || url.pathname !== '/api/native/register')) {
        json(res, 403, { error: 'Registration capability cannot access content or owner operations' }); return;
      }
      if (req.method === "GET" && url.pathname === "/api/health") {
        json(res, 200, {
          status: closing ? "stopping" : "running",
          instance,
          pid: process.pid,
          activeHeadlessJobs: headlessJobs.activeCount(),
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/state" && !connector) {
        json(res, 200, { ...engine.snapshot(), transportHealth: { bridge: participantConnections.health?.() ?? null, channels: channels.health?.() ?? null }, automaticNativeConnections: automaticConnections.summary(), demoAvailable: allowDemo, connectedWork: connectedWork ? { status: connectedWork.status, stage: connectedWork.stage, partial: connectedWork.partial } : null, desktopPreferences: { guided: !!store.data.desktopPreferences?.guidedSetup, showSetup: store.data.desktopPreferences?.guidedSetup?.show === true, connectAll: !!store.data.desktopPreferences?.connectAll }, desktopStartup: desktopStartup ? { ready: desktopStartup.ready, status: desktopStartup.status, retryRequired: desktopStartup.retryRequired } : null });
        return;
      }
      if (req.method !== "POST") {
        if (
          req.method === "GET" &&
          url.pathname === "/api/discussions" &&
          !connector
        ) {
          json(res, 200, engine.discussions.list());
          return;
        }
        if (
          req.method === "GET" &&
          url.pathname === "/api/workspace" &&
          !connector
        ) {
          json(res, 200, engine.workspace.view());
          return;
        }
        json(res, 404, { error: "Not found" });
        return;
      }
      if (
        !isAdmin &&
        !connector &&
        !registrationDevice &&
        req.headers["x-agentspaces"] !== "local-companion"
      ) {
        json(res, 403, { error: "CSRF check failed" });
        return;
      }
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (Buffer.byteLength(body) > 65536) {
          json(res, 413, { error: "Request too large" });
          return;
        }
      }
      const data = body ? JSON.parse(body) : {};
      if (
        connector &&
        ![
          "/api/business/agent",
          "/api/coordinator/workstream",
          "/api/fabric/observations",
          "/api/providers/status",
          "/api/providers/availability",
          "/api/providers/handoff/preview",
          "/api/providers/handoff/request",
          "/api/digest",
          "/api/history/search",
          "/api/history/status",
          "/api/discussions/subscriptions",
          "/api/discussions/subscription",
          "/api/decisions/list",
          "/api/approvals/verify",
          "/api/decisions/change",
          "/api/machines/list",
          "/api/machines/change",
          "/api/work-board/list",
          "/api/work-board/continuations",
          "/api/lanes/list",
          "/api/lanes/profile",
          "/api/agent/wake-budget",
          "/api/agent/delivery",
          "/api/discussions/preview-route",
          "/api/discussions/post-confirmed",
          "/api/agent/scheduled",
          "/api/headless/list",
          "/api/headless/request",
          "/api/artifacts/list",
          "/api/artifacts/create",
          "/api/work-board/change",
          "/api/discover",
          "/api/retrieve",
          "/api/workspace/search",
          "/api/workspace/inspect",
          "/api/discussions/context",
          "/api/discussions/discover",
          "/api/discussions/joinable",
          "/api/discussions/join",
          "/api/discussions/create",
          "/api/discussions/invite",
          "/api/native/thread/create",
          "/api/agent/capabilities",
          "/api/native/connection/ensure",
          "/api/native/grok/inbox",
          "/api/agent/message",
          "/api/agent/broadcast",
          "/api/workspace/compare",
          "/api/discussions/contribute",
          "/api/native/channel/reply",
        ].includes(url.pathname)
      )
        throw new Error("Connector capability denied");
      if (
        connector &&
        url.pathname.startsWith("/api/workspace/") &&
        (!connector.scopeId ||
          connector.scopeId !== engine.workspace.index?.profile?.id ||
          !engine.workspace.index?.profile?.active)
      )
        throw new Error("Connector has no granted workspace scope");
      let result;
      if(url.pathname.startsWith('/api/ecosystem/') && (connector || registrationDevice || (!isAdmin && !ownerBrowser.valid(cookie))))throw Error('Owner access required');
      if (data?.notBefore!==undefined && ['/api/agent/broadcast','/api/discussions/contribute','/api/native/channel/reply','/api/discussions/post'].includes(url.pathname))
        throw Object.assign(Error('Schedule one direct main message at a time'),{code:'peer_schedule_direct_only'});
      switch (url.pathname) {
        case '/api/ecosystem/federation':
          res.setHeader('Cache-Control','no-store');
          result=await federation.owner(data);break;
        case '/api/business/agent':
          if(!connector||registrationDevice||isAdmin)throw Error('A registered participant connection is required.');
          res.setHeader('Cache-Control','no-store');
          result=await federation.agent(connector,data);break;
        case '/api/ecosystem/partners':
          result=await partners.owner(data);break;
        case '/api/ecosystem/network':
        case '/api/ecosystem/refresh':
          if(url.pathname.endsWith('/refresh')&&desktopDiscovery){
            await inventory.refresh();refreshMetadata();
          }
          result={inventory:inventory.snapshot(),directory:connectionOverview(engine,data),policy:deliveryPolicy(engine),
            metadata:engine.workspace.recentRefreshState?.status??null};break;
        case '/api/ecosystem/inspect':
          if(!engine.dispatchAllowed())throw Error('Live route checks are offline.');
          result=await inspectConnection(engine,data,id=>codexAgents.inspectContinuation(id));break;
        case '/api/ecosystem/held-wakes':
          res.setHeader('Cache-Control','no-store');
          result=heldWakes(engine,data);break;
        case '/api/ecosystem/allow-wake':
          res.setHeader('Cache-Control','no-store');
          result={...await allowHeldWake(engine,{codexAgents,channels},data),policy:deliveryPolicy(engine)};break;
        case '/api/ecosystem/policy':
          result=changeDeliveryPolicy(engine,data);break;
        case '/api/history/search':
          result=engine.historicalRecovery.search(data,connector);break;
        case '/api/history/status':
          result=engine.historicalRecovery.status(data,connector);break;
        case '/api/history/batch':
          if(!isAdmin)throw Error('Local administration required for historical backfill');
          result=await engine.historicalRecovery.batch(data,connector);break;
        case '/api/approvals/status':
          result=ownerApprovals.status();break;
        case '/api/approvals/configure':
          if(!isAdmin)throw Error('Local administration required for owner password setup');
          if(Object.keys(data).some(k=>!['password','currentPassword'].includes(k)))throw Error('Unknown owner setup field');
          result=await ownerApprovals.configure(data.password,data.currentPassword);break;
        case '/api/approvals/answer': {
          if(connector)throw Error('Owner authentication required');
          if(Object.keys(data).some(k=>!['password','decision'].includes(k)))throw Error('Unknown approval field');
          if(!['decision_approve','decision_revoke'].includes(data.decision?.action))throw Error('Approval action required');
          const proof=await ownerApprovals.verify(data.password,data.decision);
          result=await engine.workBoard.mutate(data.decision,null,proof);
          try {result.notification=await notifyApproval(engine,result,(group,message)=>routeConversation(engine,{codexAgents,channels},group,message));}
          catch(error){result.notification={status:'not_delivered',reason:error.message};}
          break;
        }
        case "/api/approvals/verify":
          result = await engine.workBoard.verifyApproval(connector, data); break;
        case "/api/providers/status":
          result = providerRouting.view(data, connector); break;
        case "/api/providers/availability":
          result = providerRouting.report(data, connector); break;
        case "/api/providers/handoff/preview":
          result = providerRouting.preview(data, connector); break;
        case "/api/providers/handoff/request":
          result = await providerRouting.request(data, connector); break;
        case "/api/digest":
          result = roomSubscriptions.digest(data, connector); break;
        case "/api/discussions/subscriptions":
          result = roomSubscriptions.list(data, connector); break;
        case "/api/discussions/subscription":
          result = roomSubscriptions.change(data, connector); break;
        case "/api/decisions/list":
          result = {...engine.workBoard.decisions(connector, data),ownerAuthentication:ownerApprovals.status()}; break;
        case "/api/machines/list":
          result = engine.workBoard.machines(connector, data); break;
        case "/api/decisions/change":
          if (!String(data.action).startsWith('decision_')) throw new Error('Decision action required');
          result = await engine.workBoard.mutate(data, connector); break;
        case "/api/machines/change":
          if (!String(data.action).startsWith('machine_')) throw new Error('Machine action required');
          result = await engine.workBoard.mutate(data, connector); break;
        case "/api/work-board/continuations":
          result = continuationWaker.view(connector,data); break;
        case "/api/headless/request":
          result = await headlessJobs.request(data,connector); break;
        case "/api/headless/launch":
          result = await headlessJobs.launch(data,connector); break;
        case "/api/headless/list":
          result = headlessJobs.list(connector,data); break;
        case "/api/headless/log":
          result = headlessJobs.log(connector,data); break;
        case '/api/lanes/profile':
          result=changeLaneProfile(engine,connector,data);break;
        case '/api/agent/wake-budget':
          result=readWakeBudget(engine,connector,data);break;
        case '/api/discussions/preview-route':
        case '/api/discussions/post-confirmed':
        case '/api/agent/delivery': {
          if(!connector||registrationDevice||isAdmin)throw Error('A registered participant connection is required.');
          res.setHeader('Cache-Control','no-store');
          if(url.pathname==='/api/agent/delivery'){
            const {manageMessageDelivery}=await import('./sender-delivery.mjs');
            result=manageMessageDelivery(engine,connector,data);
            break;
          }
          const {previewRoomRoute,postToConfirmedRoom}=await import('./room-route.mjs');
          if(url.pathname==='/api/discussions/preview-route'){
            result=previewRoomRoute(engine,connector,data);
            break;
          }
          const {group,message,duplicate}=postToConfirmedRoom(engine,connector,data);
          if(!duplicate)await routeConversation(engine,{codexAgents,channels},group,message);
          const posting=messageDelivery(message,engine,group,connector);
          result={...contributionReceipt(group,message,posting),discussionId:group.id,duplicate};
          break;
        }
        case '/api/agent/scheduled': {
          result=peerMessages.scheduleStatus(data,connector);
          if(result.messageId){
            const group=engine.discussions.group(result.discussionId);
            result.posting=messageDelivery(group.messages.find(m=>m.id===result.messageId),engine,group,connector);
          }
          break;
        }
        case "/api/lanes/list":
          result = engine.workBoard.lanes(connector, data);
          if (desktopDiscovery) result.catalogRefresh=engine.workspace.refreshRecent({preferredHost:connector?engine.session(connector.sessionId).host:engine.workspace.index?.profile?.hosts.find(executesHere)});
          break;
        case "/api/artifacts/list":
          result = engine.workBoard.artifacts(connector, data); break;
        case "/api/artifacts/create":
          if (data.action !== undefined) throw new Error("Artifact action is fixed");
          result = await engine.workBoard.mutate({...data, action:"artifact_create"}, connector); break;
        case "/api/coordinator/workstream":{
          const {workstreamBrief}=await import("./coordinator.mjs");
          result=workstreamBrief(engine.workBoard,connector,data);break;
        }
        case "/api/antigravity/pair-device":
          if(!isAdmin)throw Error('Local administration required');
          result={token:antigravity.issue(engine,data.label,data.client)};break;
        case "/api/antigravity/unpair-device": {
          if(!isAdmin)throw Error('Local administration required');
          result=antigravity.revoke(engine,data.deviceId);break;
        }
        case "/api/coordinator/antigravity-share":
          if(connector||registrationDevice||(!isAdmin&&!ownerBrowser.valid(cookie)))throw Error('Owner access required');
          result=antigravity.changeShare(engine,data);break;
        case "/api/coordinator/send-review": {
          if(connector||registrationDevice||(!isAdmin&&!ownerBrowser.valid(cookie)))throw Error("Owner access required");
          if(activeAnswers.size>=2)throw Error("Two questions are already running.");
          const {sendForReview}=await import("./handoff-return.mjs");
          const {NativeAnswerProvider}=await import("./answer-provider.mjs");
          const peer=data.provider==="claude"?claudeReviewPeer:null;
          if((data.destination??"local")!==(peer?.label??COMPANION_SOURCE_HOST))throw Error("Review destination changed. Reopen the handoff before sending.");
          const {destination,critiqueDestination,connect=false,...request}=data;
          if(data.cycle && (connect || critiqueDestination!==(claudeReviewPeer?.label??COMPANION_SOURCE_HOST)))throw Error('Review route changed. Confirm both destinations again.');
          if(typeof connect!=="boolean"||(connect&&typeof peer?.connectAndAnswer!=="function"))throw Error("Interactive connection is unavailable for this destination.");
          const abort=new AbortController(), key=Symbol();activeAnswers.set(key,abort);
          try {result=await sendForReview(engine.workBoard,request,async args=>args.provider==="claude"&&claudeReviewPeer?claudeReviewPeer[connect?"connectAndAnswer":"answer"]({...args,signal:abort.signal}):new NativeAnswerProvider({provider:args.provider,host:COMPANION_SOURCE_HOST,nativeLoginOnly:true}).answer({...args,signal:abort.signal}));}
          finally {activeAnswers.delete(key);}
          break;
        }
        case "/api/coordinator/return-queue":
        case "/api/coordinator/returns":
        case "/api/coordinator/track":
        case "/api/coordinator/reply":
        case "/api/coordinator/decide": {
          if(connector||registrationDevice||(!isAdmin&&!ownerBrowser.valid(cookie)))throw Error("Owner access required");
          const {reviewView,reviewAction,reviewQueue}=await import("./handoff-return.mjs");
          const op=url.pathname.split("/").at(-1);
          result=op==="return-queue"?reviewQueue(engine.workBoard,data):op==="returns"?reviewView(engine.workBoard,data):await reviewAction(engine.workBoard,op,data);
          if(op==="returns"){result.antigravityDevices=antigravity.targets(engine);result.destinations={codex:COMPANION_SOURCE_HOST,claude:claudeReviewPeer?.label??COMPANION_SOURCE_HOST};result.connectClaude=typeof claudeReviewPeer?.connectAndAnswer==="function";}
          break;
        }
        case "/api/coordinator/deliveries":
        case "/api/coordinator/recover-delivery": {
          if(connector||registrationDevice||(!isAdmin&&!ownerBrowser.valid(cookie)))throw Error("Owner access required");
          const {reviewDeliveries}=await import("./delivery-review.mjs");
          if(url.pathname.endsWith("/deliveries")){
            if(Object.keys(data).some(k=>!["offset","limit","attentionOnly","queue"].includes(k)))throw Error("Invalid delivery window");
            result=reviewDeliveries(engine,codexAgents,data);
          }else{
            if(Object.keys(data).length!==1||typeof data.requestId!=="string"||!/^[a-f0-9]{64}$/.test(data.requestId))throw Error("Exact request ID required");
            const row=reviewDeliveries(engine,codexAgents,{requestId:data.requestId}).items[0];
            if(!row?.canRecover)throw Error("Delivery is unavailable for recovery");
            const attempt=await codexAgents.recoverUndispatched({requestId:data.requestId});
            result={started:attempt.recovered.includes(data.requestId)};
          }
          break;
        }
        case "/api/usage/limits": {
          if(connector||registrationDevice||(!isAdmin&&!ownerBrowser.valid(cookie)))throw Error("Owner access required");
          const {changeUsageControls,usageControls}=await import("./usage-controls.mjs");
          const current=usageControls(engine).settings;
          if(!data?.expected||Object.keys(data).some(k=>!['settings','expected'].includes(k))||
            Object.keys(current).some(key=>current[key]!==data.expected[key]))
            throw Error('Limits changed. Refresh Usage before saving.');
          result=changeUsageControls(engine,data.settings);
          break;
        }
        case "/api/coordinator/evidence":
        case "/api/coordinator/commitment":
        case "/api/coordinator/forget":
        case "/api/coordinator/select":
        case "/api/coordinator/scopes":
        case "/api/coordinator/brief":
        case "/api/coordinator/expertise":
        case "/api/coordinator/review":
        case "/api/coordinator/objective": {
          if(connector||registrationDevice||(!isAdmin&&!ownerBrowser.valid(cookie)))throw Error("Owner access required");
          const {coordinator}=await import("./coordinator.mjs");
          result=coordinator(engine,url.pathname.split("/").at(-1),data);break;
        }
        case "/api/work-board/list":
          result = engine.workBoard.view(connector, data); break;
        case "/api/work-board/change":
          result = await engine.workBoard.mutate(data, connector); break;
        case '/api/native/registration/device':
          result = sourceBindings.issueDevice({ host: data.host, provider: data.provider });
          break;
        case '/api/native/antigravity/setup':
          if (!isAdmin || Object.keys(data).some(key=>!['host','hookKey'].includes(key)))
            throw new Error('Owner pairing required');
          result = sourceBindings.issueAntigravityDevice(data);
          break;
        case '/api/native/grok/setup': {
          if (!isAdmin) throw new Error('Local administration required');
          if (!data || Object.keys(data).some(key => !['nativeExecutable','nativeVersion','configPath','recoverMcpPid'].includes(key)) ||
              typeof data.nativeExecutable !== 'string' || !data.nativeExecutable.startsWith('/') ||
              data.configPath !== join(homedir(), '.agentspaces-desktop-native', 'automatic', 'grok', 'device.json'))
            throw new Error('Grok Build private local configuration required');
          const options = sourceBindings.grokRuntimeOptions({
            nativeExecutable: await realpath(data.nativeExecutable),
            nodeExecutable: await realpath(nativeWorkerNode()),
            nativeVersion: data.nativeVersion,
            entry: fileURLToPath(new URL('./native-bootstrap-mcp.mjs', import.meta.url)),
            configPath: data.configPath,
          });
          if (data.recoverMcpPid !== undefined) {
            options.recovery = await authorizeGrokRecovery(data.recoverMcpPid, options);
            if (!options.recovery) throw new Error('The exact live Grok MCP is not eligible for managed recovery');
          }
          result = sourceBindings.issueGrokDevice(options);
          if (options.recovery) {
            const { pid, startedAt, nativeThreadId } = options.recovery;
            result.managedRecovery = { pid, startedAt, nativeThreadId, entry:options.entry,
              sha256:createHash('sha256').update(readFileSync(options.entry)).digest('hex') };
          }
          break;
        }
        case '/api/native/automatic/install':
          result = await automaticConnections.install({ host: data.host, provider: data.provider });
          break;
        case '/api/native/automatic/setup':
          sourceBindings.profile();
          store.data.desktopPreferences ??= {}; store.data.desktopPreferences.nativeAutoSetup = true; store.save();
          result = await automaticConnections.setup();
          break;
        case '/api/native/register': {
          if (!registrationDevice) throw new Error('Registration capability required');
          const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
          const bound = await sourceBindings.register(token, data);
          result = bound?.config ? { participantConfig: bound.config, sourceCwd: bound.sourceCwd } : bound;
          break;
        }
        case '/api/discussions/policy':
          result = engine.discussions.setPolicy(data, connector);
          break;
        case '/api/discussions/joinable':
          result = engine.discussions.discoverJoinable(data, connector);
          break;
        case '/api/discussions/join':
          result = engine.discussions.join(data, connector);
          break;
        case '/api/discussions/invite':
          result = engine.discussions.invite(data, connector);
          break;
        case '/api/native/thread/create': {
          const caller = engine.discussions.participant(connector), host = data.host ?? caller.host;
          if (!engine.workspace.index?.profile?.hosts.includes(host)) throw new Error('Native host outside connected scope');
          if (!nativeThreadAdapterFactory) await engine.probe(host);
          result = await nativeThreads.create(data, connector);
          break;
        }
        case '/api/native/connection/ensure':
          result=ensureNativeConnection(engine,channels,connector,data);break;
        case '/api/native/grok/inbox':
          result=readGrokInbox(engine,connector,data);break;
        case '/api/agent/capabilities': {
          const caller = engine.discussions.participant(connector), profile = engine.workspace.index?.profile;
          const workspaceGranted = !!profile?.active && connector.scopeId === profile.id;
          const creationGranted = workspaceGranted && profile.policy === 'local-retrieval' && caller.account === profile.account && !!engine.permissions(caller).content && profile.providers.includes('codex');
          result = { sourceId: caller.id, host: caller.host, provider: caller.provider,wakeReadiness:engine.nativeWakeReadiness(caller.id),
            groups: { discover: true, create: true, join: true, invite: true, read: true, contribute: true, firstAccessJoinsOpenRoom: true },
            nativeThreads: { provider: 'codex', creationStartsTurn: false, hosts: (profile?.hosts ?? []).map(host => ({ host, available: creationGranted && engine.tools.some(t => t.host === host && t.provider === 'codex' && t.installed && nativeAdapterCompatible(t)), policy: 'inherit-native-configuration' })) },
            conversationDelivery: {default:'side',ownerRoomOverride:true,ownerMessageOverride:true,agentMessageOverride:true,explicitMainRequests:'queue',directMainNotBefore:'UTC with seconds, up to seven days',directRoomSelection:'Use discussionId or an exact title for a direct room. Use preview_room_route to check audience, then post_to_confirmed_room for one member. The whole room can read the post.',quietCooldown:'Eligible main notifications wait until retryAt and recheck limits. Use manage_message_delivery to check or cancel a pending notification. Do not resend.',firstAntigravityMainAnswer:'native queue when eligible',sideAnswers:'read-only',deliveryReceiptAttestsWork:false,mainFallback:false,sideProviders:{codex:'qualified App Server required',claude:'interactive /btw only; automatic capture unavailable'}},
            workspace: { search: workspaceGranted, inspect: workspaceGranted && !!profile.indexFiles, compare: workspaceGranted && !!profile.indexFiles },
            findings: { discover: true, retrieveShared: true },
            ownerSurfaces: ['account connections', 'source permissions', 'room policy', 'native login/consent', 'service lifecycle', 'model budgets'],
            unsupportedSources: ['unconnected cloud sessions', 'consumer web history'],
            headlessJobs: headlessJobs.capabilities(),
            availableTools: ['search_historical_findings','read_historical_finding','read_provider_status','report_native_availability','preview_provider_handoff','request_provider_handoff','ensure_native_connection','request_headless_job','list_headless_jobs','read_coordination_digest','list_room_subscriptions','change_room_subscription','list_work_continuations','list_agent_lanes','list_shared_artifacts','read_shared_artifact','publish_shared_artifact','read_fabric_observations','verify_owner_approval','list_decisions','change_decision','list_machine_queue','change_machine_request','list_work_items','change_work_item','register_native_source','discover_permitted_work','retrieve_permitted_finding','discover_group_discussions','discover_joinable_discussions','join_group_discussion','create_group_discussion','invite_group_participant','read_group_discussion','contribute_to_discussion','create_native_thread','search_workspace_context','read_workspace_artifact','compare_worktrees','describe_agent_capabilities','message_agent_thread','message_agents'],
            workAuthority: 'AgentSpaces work/claim/lease/result contracts', idleModelPolling: false };
          result.availableTools.push('read_wake_budget','change_lane_profile','manage_scheduled_message','manage_message_delivery','preview_room_route','post_to_confirmed_room','read_workstream_brief','business_connections','business_inbox','business_read','business_draft');
          if (caller.provider === 'antigravity') result.availableTools.push('read_native_inbox');
          if (caller.provider === 'grok') result.availableTools.push('read_native_inbox','prepare_native_inbox_monitor');
          break;
        }
        case '/api/agent/message': {
          result = await peerMessages.send(data, connector);
          if(result.posting)break;
          const group = engine.discussions.group(result.discussionId), message = group.messages.find(m => m.id === result.messageId);
          // A scheduled retry reads the exact post. Only the clock worker
          // may claim its first notification, after checking the binding.
          if(!result.notBefore)await routeConversation(engine, { codexAgents, channels }, group, message);
          result.posting = messageDelivery(message,engine,group,connector);
          result.willStartTurn = result.posting.willStartTurn;
          if(result.posting.attention)result.attention=result.posting.attention;
          break;
        }
        case '/api/agent/broadcast': {
          const posted = await broadcasts.send(data, connector, { deferRouting: backgroundNative });
          if (posted.routingPending === undefined) result = await routeBatches(posted,connector);
          else result = { ...posted, batches: posted.batches.map(batch => {
            const group = engine.discussions.group(batch.discussionId), message = group.messages.find(item => item.id === batch.messageId);
            return { ...batch, posting: messageDelivery(message,engine,group,connector) };
          }) };
          break;
        }
        case '/api/native/discussions/recover':
          if(data.requestIds!==undefined&&!isAdmin)throw Error('Local administration required for selected native recovery');
          result = data.reconcileOnly === true ? await codexAgents.reconcileSubmitted() : await codexAgents.recoverUndispatched({ includeLegacy: data.includeLegacy === true, ...(data.requestIds?{requestIds:data.requestIds}:{}) });
          break;
        case "/api/native/terminal/open":
          if (data.connectionId && data.ownerConfirmedAvailable !== true) throw new Error("Confirm that other native controllers are closed before resuming the selected thread");
          result = await terminals.create(data);
          break;
        case "/api/native/terminal/close":
          terminals.close(data.id); result = { status: "detached", nativeCancellationRequested: false };
          break;
        case "/api/native/terminal/list":
          result = terminals.list();
          break;
        case "/api/native/channel/prepare":
          result = await connections.prepare(data);
          break;
        case "/api/native/participant/prepare":
          result = await participantConnections.prepare({ sessionId: data.sessionId });
          break;
        case "/api/native/channel/status":
          result = { connected: channels.isConnected(data.sessionId), nativeIdentityVerified: false, mode: channels.transportKind(data.sessionId) === 'async-hook' ? 'native-async-hook' : 'native-interactive-channel' };
          break;
        case "/api/native/channel/reply":
          if (!connector) throw new Error("Participant-bound native channel capability required");
          result = channels.reply(data, connector);
          { const group = engine.discussions.group(data.discussionId), message = group.messages.find(message => message.deliveryId === data.deliveryId); await routeConversation(engine, { codexAgents, channels }, group, message); result.posting = messageDelivery(message,engine,group,connector); result.discussion=contributionReceipt(group,message,result.posting); }
          break;
        case "/api/workspace/check-remote": {
          if (Object.keys(data).length) throw Error("The connection check uses only the configured SSH alias");
          const {checkRemoteReadiness}=await import("./remote-readiness.mjs");
          result=await checkRemoteReadiness(); break;
        }
        case "/api/ask/providers":
          if (isDirectApi(data.provider)) {
            if (data.host !== 'companion') throw Error('Direct API requests run only on the companion.');
            result = [await directApiStatus(data.provider)];
          } else result = await detectAnswerProviders({ host: data.host ?? "local" });
          break;
        case "/api/ask/search":
          result = engine.ask.search(data);
          break;
        case '/api/ask/history':
          if (connector || registrationDevice) throw new Error('Owner-private recent history');
          if (data.clear === true) result = recentHistory.clear();
          else if (data.record) {
            if (Object.keys(data.record).some(k => !['deliveryId','question','status'].includes(k)) || data.record.status !== 'failed') throw new Error('Bounded pre-dispatch history record required');
            const receipt = store.data.askReceipts?.[data.record.deliveryId];
            if (receipt?.state === 'completed') throw new Error('Completed native answer already has its history record');
            recentHistory.record({ ...data.record, status: receipt?.state === 'uncertain' ? 'uncertain' : 'failed' }); result = recentHistory.list();
          } else result = recentHistory.list();
          break;
        case "/api/ask/answer": {
          if (activeAnswers.size >= 2)
            throw new Error(
              "Two questions are already running; wait or cancel one",
            );
          if (activeAnswers.has(data.deliveryId))
            throw new Error("This question is already running");
          const abort = new AbortController();
          const timeout =
            Number.isInteger(data.budget?.timeoutMs) &&
            data.budget.timeoutMs > 0 &&
            data.budget.timeoutMs <= 120000
              ? setTimeout(() => abort.abort(), data.budget.timeoutMs)
              : null;
          activeAnswers.set(data.deliveryId, abort);
          const onClose = () => {
            if (!res.writableEnded) abort.abort();
          };
          res.once("close", onClose);
          try {
            result = await engine.ask.answer(data, { signal: abort.signal });
            try { recentHistory.record({ deliveryId: data.deliveryId, question: data.question, status: 'complete', result }); }
            catch { result.historyWarning = 'Recent history could not be saved; this answer completed.'; }
          } catch (error) {
            if (typeof data.deliveryId === 'string' && typeof data.question === 'string') {
              const receipt = store.data.askReceipts?.[data.deliveryId];
              try { recentHistory.record({ deliveryId: data.deliveryId, question: data.question, status: receipt?.state === 'uncertain' || error.uncertainOutcome === true ? 'uncertain' : 'failed' }); } catch {}
            }
            throw error;
          } finally {
            if (timeout) clearTimeout(timeout);
            activeAnswers.delete(data.deliveryId);
            res.removeListener("close", onClose);
          }
          break;
        }
        case "/api/ask/cancel":
          if (typeof data.deliveryId !== "string")
            throw new Error("Question delivery ID required");
          if (activeAnswers.has(data.deliveryId)) {
            activeAnswers.get(data.deliveryId).abort();
            result = {
              status: "stopped waiting",
              outcome:
                "Native work is not cancelled; completion may still occur",
            };
          } else result = { status: "not running" };
          break;
        case "/api/router/install":
          if (typeof data.dryRun !== "boolean")
            throw new Error("Choose preview or installation explicitly");
          result = await installHostRouter(data.host, data.dryRun);
          if (!data.dryRun)
            store.audit("Agent router installed", {
              host: data.host,
              files: result.files.map((f) => ({
                path: f.path,
                afterHash: f.afterHash,
              })),
            });
          break;
        case "/api/discussions/create":
          result = connector ? engine.discussions.createFor(data, connector) : engine.discussions.create(data);
          break;
        case '/api/desktop/setup':
          if (data?.action==='check' && Object.keys(data).length===1 && desktopStartup?.retryRequired &&
              store.data.desktopPreferences?.guidedSetup && !engine.workspace.index && executesHere('local')) {
            desktopStartup=ensureDesktopDiscovery(engine,{retry:true});
            await desktopStartup.promise;
          }
          result = await guidedSetup.action(data);
          break;
        case "/api/desktop/connect-all":
          if (data.nativePolicyGranted === true) { store.data.desktopPreferences ??= {}; store.data.desktopPreferences.allowNativeFullAccess = true; store.save(); }
          connectedWork = connectAllOwnedWork(engine, { hosts: data.hosts });
          result = { status: connectedWork.status, stage: connectedWork.stage, partial: connectedWork.partial };
          break;
        case "/api/discussions/post": {
          const posted = await engine.discussions.postAddressed(data);
          await routeBatches(posted);
          store.save(); result = engine.discussions.view(engine.discussions.group(data.id));
          const group=engine.discussions.group(data.id);
          result.posting = messageDelivery(group.messages.find(message => message.deliveryId === data.deliveryId),engine,group);
          if (posted.broadcast) result.addressing = posted.broadcast;
          break;
        }
        case "/api/discussions/context":
          result = engine.discussions.readPage(data, connector);
          // A list, preview, owner read or aborted response cannot suppress a wake.
          if (connector && data.messageId && result.available && result.reference) {
            const {reference} = result;
            res.once('finish', () => {
              if (res.statusCode !== 200) return;
              try {
                noteWaitingFetch(engine,connector,reference);
                channels.noteWaitingFetch(connector,reference);
                noteAntigravityFetch(engine,connector,reference);
                noteLaneInboxFetch(engine,connector,reference);
              }
              catch { console.warn('Could not record the exact message fetch. Check companion storage.'); }
            });
          }
          break;
        case "/api/discussions/discover":
          result = engine.discussions.discover(data, connector);
          break;
        case "/api/discussions/contribute":
          engine.discussions.contextOrJoin(data.id, connector);
          if (parseAgentSelectors(data.text).directives.length) {
            if (data.replyTo) throw new Error('Recipient selectors and replyTo must be sent separately');
            result = await routeBatches(await broadcasts.send({ discussionId: data.id, text: data.text, nativeTurnId: data.nativeTurnId, deliveryId: data.deliveryId, destination:data.destination }, connector),connector);
            break;
          }
          result = engine.discussions.contribute(data, connector);
          {
            const group = engine.discussions.group(data.id), message = group.messages.find(message => message.deliveryId === data.deliveryId);
            await routeConversation(engine, { codexAgents, channels }, group, message); result.posting = messageDelivery(message,engine,group,connector);
            if(connector&&message){
              result=contributionReceipt(group,message,result.posting);
            }
          }
          break;
        case "/api/sample":
          if (!allowDemo) throw new Error("Sample data is available only in a separate demo runtime");
          result = engine.loadSample();
          break;
        case "/api/workspace/sample":
          if (!allowDemo) throw new Error("Sample data is available only in a separate demo runtime");
          result = await loadWorkspaceFixture(engine);
          break;
        case "/api/workspace/connect":
          result = await engine.workspace.scan(data);
          break;
        case "/api/workspace/continue":
          if (!engine.workspace.index?.profile?.active)
            throw new Error("No active workspace scope");
          result = await engine.workspace.scan(engine.workspace.index.profile, {
            continuePages: true,
          });
          break;
        case "/api/workspace/compare":
          if (connector) {
            engine.discussions.participant(connector);
            const p = engine.workspace.index?.profile;
            if (!p?.active || !p.indexFiles || connector.scopeId !== p.id) throw new Error('Granted workspace content scope required');
            for (const id of [data.leftId, data.rightId]) {
              const node = engine.workspace.index.nodes.find(n => n.id === id && n.kind === 'worktree');
              if (!node || !p.hosts.includes(node.host) || scopePathExcluded(node.path, node.host, p.exclusions[node.host] ?? [])) throw new Error('Worktree outside connected scope');
              const rootPath = normalizeHostPath(node.path, node.host), separator = hostPaths(node.host).sep;
              if ((p.exclusions[node.host] ?? []).some(exclusion => { const path = normalizeHostPath(exclusion, node.host); return path === rootPath || path.startsWith(rootPath + separator); })) throw new Error('Comparison cannot honor excluded descendants; inspect permitted indexed files instead');
            }
          }
          result = await engine.workspace.compare(data);
          break;
        case "/api/workspace/search":
          result = engine.workspace.search(data);
          break;
        case "/api/workspace/inspect":
          result = await engine.workspace.inspect(data);
          break;
        case "/api/workspace/cancel":
          result = engine.workspace.cancel();
          break;
        case "/api/workspace/revoke":
          result = engine.workspace.revoke();
          break;
        case "/api/discover":
          result = engine.discover(
            connector
              ? {
                  ...data,
                  project: connector.scopeId ? "all" : connector.project,
                  scopeId: connector.scopeId ?? null,
                }
              : data,
          );
          break;
        case "/api/grant":
          result = engine.grant(data.id, data.changes ?? {});
          break;
        case "/api/finding":
          result = await engine.finding(data.id);
          break;
        case "/api/retrieve":
          result = await engine.retrieve(
            connector
              ? { sourceId: data.sourceId, requesterId: connector.sessionId }
              : data,
          );
          break;
        case "/api/native/discover":
          result = await engine.discoverNative(data);
          break;
        case "/api/native/probe":
          result = await engine.probe(data.host);
          break;
        case "/api/native/more":
          result = await engine.moreNative(data);
          break;
        case "/api/native/sign-in":
          result = openNativeSignIn(data.provider, data.host);
          store.audit("Native sign-in terminal requested", {
            provider: data.provider,
            host: data.host,
          });
          break;
        case "/api/fabric/observations":
          result = observedFleet(engine, data, connector); break;
        case "/api/fabric/connect":
          result = await engine.connectFabric(data);
          break;
        case "/api/fabric/disconnect":
          fabric.close();
          engine.fabricObservationOptions = undefined;
          engine.fabricProject = null;
          engine.fabricWorkspace = null;
          store.audit("Fabric disconnected");
          result = fabric.diagnostics();
          break;
        case "/api/connector":
          result = engine.issueConnector(data.id);
          break;
        case "/api/publish":
          result = await engine.publish(data.id);
          break;
        case "/api/stop":
          if (!isAdmin) throw new Error("Background stop capability required");
          closing = true;
          result = { status: "stopping" };
          setImmediate(() => close());
          break;
        default:
          json(res, 404, { error: "Not found" });
          return;
      }
      // readPage adds the boundary before measuring its page byte budget.
      // Preserve owner, registration and signed approval verification contracts.
      if (connector && [
        '/api/discover', '/api/retrieve', '/api/digest', '/api/history/search',
        '/api/business/agent', '/api/coordinator/workstream', '/api/providers/handoff/preview', '/api/lanes/list', '/api/lanes/profile', '/api/agent/wake-budget', '/api/agent/scheduled',
        '/api/agent/delivery', '/api/discussions/preview-route', '/api/discussions/post-confirmed',
        '/api/work-board/list', '/api/work-board/change', '/api/work-board/continuations',
        '/api/decisions/list', '/api/artifacts/list', '/api/artifacts/create',
        '/api/workspace/search', '/api/workspace/inspect', '/api/workspace/compare',
        '/api/discussions/discover', '/api/discussions/joinable', '/api/discussions/contribute',
        '/api/native/channel/reply', '/api/native/grok/inbox', '/api/agent/message', '/api/agent/broadcast',
      ].includes(url.pathname)) result = scopedEvidence(result, {route:url.pathname});
      json(res, 200, result);
    } catch (e) {
      json(res, 400, {
        error: e instanceof SyntaxError ? "Invalid request JSON" : e.message,
        code: e.code ?? null,
        uncertainOutcome: e.uncertainOutcome ?? null,
      });
    } finally { if (countedMutation) activeMutations--; }
  });
  server.on("upgrade", (req, socket, head) => {
    const expected = req.headers.host;
    const deny = () => { socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); socket.destroy(); };
    if (closing || !allowedHost(expected,server.address().port) || (req.headers.origin && req.headers.origin !== "http://" + expected) || req.headers["sec-fetch-site"] === "cross-site") return deny();
    const path = new URL(req.url, "http://" + expected).pathname;
    if (path === "/api/native/channel" || path === '/api/native/hook') {
      try {
        const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
        const binding = engine.connector(token); channels.validate(binding);
        const hook = path === '/api/native/hook';
        if (channels.isConnected(binding.sessionId) && channels.transportKind(binding.sessionId) !== 'async-hook') {
          socket.write('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n'); socket.destroy(); return;
        }
        sockets.handleUpgrade(req, socket, head, ws => {
          const connected = channels.connect(binding, params => new Promise((yes, no) => ws.send(JSON.stringify(params), error => error ? no(error) : yes())), { kind: hook ? 'async-hook' : 'channel', close: () => ws.close(4001, 'Replaced by newer native hook') });
          ws.on("close", connected.close); ws.on("error", connected.close);
        });
      } catch { deny(); }
      return;
    }
    const match = /^\/api\/native\/terminal\/([a-f0-9-]+)$/.exec(path);
    const cookie = /\bas_session=([a-f0-9]+)/.exec(req.headers.cookie ?? "")?.[1];
    if (!match || req.headers.origin !== "http://" + expected || !ownerBrowser.valid(cookie)) return deny();
    try {
      terminals.get(match[1]);
      sockets.handleUpgrade(req, socket, head, ws => {
        const id = match[1]; let detach;
        try { detach = terminals.attach(id, { onData: data => { if (ws.bufferedAmount > 262144) return false; ws.send(JSON.stringify({ type: "output", data })); return true; }, onExit: event => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "exit", exitCode: event.exitCode ?? null })); ws.close(); } }); }
        catch { ws.close(1008, "Terminal already attached or closed"); return; }
        ws.on("message", bytes => { try { const value = JSON.parse(bytes); if (value.type === "input") terminals.write(id, value.data); else if (value.type === "resize") terminals.resize(id, value.cols, value.rows); else throw new Error(); } catch { ws.close(1008, "Invalid native terminal message"); } });
        ws.on("close", () => detach?.()); ws.on("error", () => detach?.());
      });
    } catch { deny(); }
  });
  await new Promise((yes, no) => {
    server.once("error", no);
    server.listen(port, "127.0.0.1", yes);
  });
  const address = `http://127.0.0.1:${server.address().port}`;
  engine.companionAddress=address;
  // Only the real primary may reopen a saved private listener. Staging and
  // update preflight can contain a copy of the grants but must never use it.
  if (backgroundNative && !allowDemo && (port===43127 || pairingFactory)) {
    try {
      devicePairing = await (pairingFactory ?? createPairingHost)({
        root,canRecover:()=>!closing && !updateGate.draining,
      });
    } catch { /* A damaged private store must not prevent local startup. */ }
  }
  connections = new NativeConnections(engine, { root, address, remoteInstall });
  participantConnections = new ParticipantConnections(engine, { root, address, installRemote: participantInstallRemote, tunnelFactory: participantTunnelFactory, verifyBridge: participantVerifyBridge ?? (async options => { const nonce = randomBytes(32).toString('hex'); return bridgeHealth.verify(await probeRemoteBridge({ ...options, nonce }), nonce); }) });
  sourceBindings = new SourceBindings(engine, { root, address, resolveMetadata: sourceMetadataResolver });
  automaticConnections = new NativeAutoInstaller(engine, { sourceBindings, participantConnections, address, installLocal: automaticInstallLocal, installRemote: automaticInstallRemote, refreshNative: host => codexAgents.refreshTools(host) });
  guidedSetup=desktopSetup({engine,sourceBindings,automaticConnections,address,localAntigravity,
    platform:provided && localAntigravity && automaticInstallLocal ? localAntigravity.testPlatform : process.platform,
    enabled:desktopDiscovery && (backgroundNative || !!(provided && automaticInstallLocal))});
  if (desktopDiscovery && store.data.desktopPreferences?.nativeAutoSetup) automaticConnections.setup().catch(() => {});
  // Observe native metadata only in a previously granted workspace. The owning
  // mapper debounces scans and will not attach, resume, or prompt a thread.
  function refreshMetadata(preferredHost){
    const p=engine.workspace.index?.profile;
    if(!closing && !guidedSetup?.busy && engine.dispatchAllowed() && p?.active && !p.projectOnly && !engine.workspace.index?.fixture && !engine.workspace.running)
      engine.workspace.refreshRecent({preferredHost});
  }
  const liveDiscovery=desktopDiscovery&&backgroundNative;
  if(liveDiscovery)void inventory.refresh().catch(()=>{});
  // Avoid a stale directory after a machine has been offline. Only refresh
  // recent native metadata, leaving the saved file index and grants intact.
  const startupCheck=liveDiscovery?setTimeout(refreshMetadata,15000):null;
  startupCheck?.unref();
  const catalogTimer=liveDiscovery?setInterval(refreshMetadata,120000):null;
  catalogTimer?.unref();
  const runtimePath = join(root, "runtime.json");
  writeFileSync(
    runtimePath,
    JSON.stringify({ address, admin, instance, pid: process.pid }),
    { mode: 0o600 },
  );
  refreshManagedStartup({
    liveDiscovery, port, provided: !!provided, allowDemo, fixture: desktopStartup?.fixtureCacheIgnored,
  });
  if(process.platform==='linux'&&backgroundNative&&!provided&&!allowDemo&&port===43127&&COMPANION_ROLE==='primary'){
    try {
      engine.antigravityQueue=await startAntigravityQueue(engine,{
        // A live socket must stay outside the state copied by update preflight.
        directory:join(homedir(),'.agentspaces-desktop-native','automatic','antigravity',
          'queue-'+createHash('sha256').update(resolve(root)).digest('hex').slice(0,12)),
        host:COMPANION_SOURCE_HOST});
    } catch {
      // The existing participant inbox remains usable when local setup needs attention.
      console.warn('Antigravity queue unavailable. Check the private queue settings.');
    }
  }
  // One bounded clock check on the companion. Never start a second queue
  // worker or allow the updater to close the process during admission.
  let postingDue=false;
  async function advanceScheduled(){
    if(postingDue||!engine.dispatchAllowed()||
       (!store.data.scheduledPeerMessages&&!store.data.pendingScheduledRoutes&&!store.data.pendingQuietWakes))return;
    postingDue=true;
    activeMutations++;
    try{
      await advanceQuietWake(engine,{codexAgents,channels});
      return await peerMessages.routeDue((group,message)=>
        routeConversation(engine,{codexAgents,channels},group,message));
    }finally{activeMutations--;postingDue=false;}
  }
  const updateResumeTimer = setInterval(() => {
    if (!engine.dispatchAllowed()) return;
    void advanceScheduled().catch(()=>console.warn('Unable to finish a scheduled delivery. Check its original delivery ID.'));
    for (const sessionId of channels.connections.keys()) void channels.flush(sessionId).catch(() => {});
  }, 5000);
  updateResumeTimer.unref?.();
  const broadcastTimer = backgroundNative ?
    setInterval(() => { void advanceBroadcast().catch(() => {}); }, 100) : null;
  broadcastTimer?.unref();
  if (backgroundNative) continuationWaker.start();
  async function close() {
    closing = true;
    engine.antigravityQueue?.close();
    await devicePairing?.close();
    clearTimeout(startupCheck);clearInterval(catalogTimer);inventory.close();await partners.close();
    clearInterval(broadcastTimer);
    clearInterval(updateResumeTimer);
    continuationWaker.close();
    await participantConnections.close();
    await codexAgents.close();
    if (engine.workspace.running) engine.workspace.cancel();
    terminals.closeAll();
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    for (const abort of activeAnswers.values()) abort.abort();
    engine.workBoard.close?.();
    fabric.close();
    await new Promise((r) => server.close(r));
    if (existsSync(runtimePath)) {
      const current = JSON.parse(readFileSync(runtimePath, "utf8"));
      if (current.instance === instance) unlinkSync(runtimePath);
    }
  }
  return { server, engine, store, address, instance, admin, close, updateGate, advanceScheduled, terminals, channels, connections, participantConnections, sourceBindings, automaticConnections, codexAgents, continuationWaker, headlessJobs, get desktopDiscovery(){return desktopStartup;} };
}
