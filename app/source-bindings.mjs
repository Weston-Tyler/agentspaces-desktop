import { REMOTE_HOST, COMPANION_SOURCE_HOST, executesHere } from "./remote-host.mjs";
import { isDeepStrictEqual } from "node:util";
import { randomBytes, createHash, randomUUID, createPublicKey, verify } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, lstatSync, existsSync, renameSync } from "node:fs";
import { join, isAbsolute, dirname } from "node:path";
import { assertUnlinkedParents } from "./native-connections.mjs";
import { scopePathExcluded, mapSessions } from "./workspace-map.mjs";
import { hostPaths, normalizeHostPath } from "./platform.mjs";
import { GROK_QUALIFIED_VERSIONS, observeGrokSource } from './grok-source.mjs';

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const hash = value => createHash("sha256").update(value).digest("hex");
const failure = code => Object.assign(new Error(code), { code });
export class SourceBindings {
  #firstAntigravityPairing = false;
  constructor(engine, { root, address, resolveMetadata = async () => null, observeGrok = observeGrokSource } = {}) {
    if (typeof root !== "string" || !isAbsolute(root) || !/^http:\/\/127\.0\.0\.1:\d+$/.test(address ?? "") || !new URL(address).port || typeof resolveMetadata !== "function") throw failure("invalid_registration_configuration");
    Object.assign(this, { engine, root, address, resolveMetadata, observeGrok });
    engine.store.data.nativeRegistrationDevices ??= {};
    engine.store.data.nativeSourceBindings ??= {};
    this.pending = new Map();
  }
  profile() {
    const index = this.engine.workspace.index, profile = index?.profile;
    if (!profile?.active || index.fixture || profile.policy !== "local-retrieval") throw failure("native_registration_scope_unavailable");
    return profile;
  }
  issueDevice({ host, provider }) {
    const profile = this.profile();
    if (!["local", REMOTE_HOST].includes(host) || !["codex", "claude"].includes(provider) || !profile.hosts.includes(host) || !profile.providers.includes(provider)) throw failure("native_registration_device_scope_denied");
    const token = randomBytes(32).toString("hex");
    this.engine.store.data.nativeRegistrationDevices[hash(token)] = { host, provider, scopeId: profile.id, account: profile.account, role: "native-registration-only", at: new Date().toISOString() };
    this.engine.store.save();
    return { token, host, provider };
  }
  // A separate owner pairing, never a promotion of a shared review token.
  #checkAntigravityDevice(host, hookKey) {
    const profile = this.profile();
    if (!["local",REMOTE_HOST].includes(host) || !profile.hosts.includes(host) ||
        typeof hookKey !== 'string' || !/^[A-Za-z0-9+/]{59}=$/.test(hookKey))
      throw failure('antigravity_device_setup_invalid');
    const key = createPublicKey({key:Buffer.from(hookKey,'base64'),type:'spki',format:'der'});
    if (key.asymmetricKeyType !== 'ed25519' || key.export({type:'spki',format:'der'}).toString('base64') !== hookKey)
      throw failure('antigravity_device_setup_invalid');
    return profile;
  }
  #saveAntigravityDevice(profile, {host,hookKey,token}) {
    const provider = 'antigravity';
    if (!profile.providers.includes(provider)) {
      profile.providers = [...profile.providers, provider];
      this.engine.workspace.save();
    }
    const devices = this.engine.store.data.nativeRegistrationDevices;
    for (const [id, prior] of Object.entries(devices)) {
      if (prior.provider === provider && prior.host === host && prior.scopeId === profile.id && prior.account === profile.account)
        delete devices[id];
    }
    devices[hash(token)] = {host,provider,hookKey,scopeId:profile.id,account:profile.account,
      role:'native-registration-only',at:new Date().toISOString()};
    this.engine.store.save();
    return {token,host,provider};
  }
  issueAntigravityDevice({host, hookKey}) {
    if (host === 'local' && this.#firstAntigravityPairing) throw failure('antigravity_setup_busy');
    const profile = this.#checkAntigravityDevice(host, hookKey);
    return this.#saveAntigravityDevice(profile, {host,hookKey,token:randomBytes(32).toString('hex')});
  }
  hasLocalAntigravityDevice(profile) {
    return Object.values(this.engine.store.data.nativeRegistrationDevices)
      .some(d => d.provider === 'antigravity' && d.host === 'local' &&
        (!profile || (d.scopeId === profile.id && d.account === profile.account && d.role === 'native-registration-only')));
  }
  // Keep the registration inactive while the owner-controlled installer runs.
  // The regular admin pairing can rotate keys. First-run must never do that.
  async pairFirstLocalAntigravity(hookKey, install) {
    const host = 'local';
    const approved = structuredClone(this.#checkAntigravityDevice(host, hookKey));
    const check = () => {
      const current = this.profile();
      if (!executesHere(host) || !isDeepStrictEqual(current, approved) ||
          !current.hosts.includes(host) || this.hasLocalAntigravityDevice())
        throw failure('antigravity_first_pairing_unavailable');
      return current;
    };
    check();
    if (this.#firstAntigravityPairing) throw failure('antigravity_setup_busy');
    this.#firstAntigravityPairing = true;
    try {
      const token = randomBytes(32).toString('hex');
      await install({host,provider:'antigravity',token});
      const profile = check();
      const providers = profile.providers;
      try {
        this.#saveAntigravityDevice(profile, {host, hookKey, token});
      } catch (error) {
        delete this.engine.store.data.nativeRegistrationDevices[hash(token)];
        if (profile.providers !== providers) {
          profile.providers = providers;
          this.engine.workspace.save();
        }
        throw error;
      }
    } finally {
      this.#firstAntigravityPairing = false;
    }
  }
  verifyAntigravityCall(device, input, token) {
    const {kind, issuedAt, nonce, signature} = input.sourceProof ?? {};
    const {nativeThreadId, workingCwd} = input;
    const now = Date.now();
    const invalid = () => failure('antigravity_native_session_required');
    const start = kind === 'antigravity-hub-start';
    const {startedAt} = input.sourceProof ?? {};
    if (!nativeThreadId || input.nativeSessionId !== undefined || input.cwd !== undefined ||
        !workingCwd || (!start && kind !== 'antigravity-hook') || !Number.isSafeInteger(issuedAt) ||
        (start && (input.existingOnly || !Number.isSafeInteger(startedAt) || startedAt>issuedAt ||
          now-startedAt>86400000 || !this.engine.antigravityQueue?.acceptsNewChat?.(hash(token),startedAt))) ||
        issuedAt < now-90000 || issuedAt > now+10000 ||
        typeof nonce !== 'string' || !/^[a-f0-9]{64}$/.test(nonce) ||
        typeof signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) throw invalid();
    const payload = JSON.stringify([kind, device.host, nativeThreadId, workingCwd, issuedAt, nonce, ...(start ? [startedAt] : [])]);
    const publicKey = createPublicKey({key:Buffer.from(device.hookKey,'base64'),type:'spki',format:'der'});
    if (!verify(null, Buffer.from(payload), publicKey, Buffer.from(signature,'base64'))) throw invalid();
    // Only an existing participant may record a boundary, authenticated
    // separately so older inbox hooks retain their original proof format.
    const {turn,turnSignature}=input.sourceProof;
    if (turn !== undefined || turnSignature !== undefined) {
      const bytes = JSON.stringify(['antigravity-turn-v1',device.host,nativeThreadId,workingCwd,issuedAt,nonce,turn]);
      if (start || input.existingOnly !== true || !['started','ended','idle'].includes(turn) ||
          typeof turnSignature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(turnSignature) ||
          !verify(null,Buffer.from(bytes),publicKey,Buffer.from(turnSignature,'base64'))) throw invalid();
    }
    // Keep the replay window across companion restarts. Never evict an unexpired call.
    const dir = join(this.root,'native-connections');
    assertUnlinkedParents(dir);
    mkdirSync(dir,{recursive:true,mode:0o700});
    const ledger = join(dir,'hook-replays-'+hash(token)+'.json');
    const info = lstatSync(ledger,{throwIfNoEntry:false});
    if (info && (!info.isFile() || info.nlink !== 1 || info.size > 160000)) throw invalid();
    const previous = info ? JSON.parse(readFileSync(ledger,'utf8')) : [];
    const recent = previous.filter(call=>call.expires >= now);
    if (recent.length >= 1024 || recent.some(call=>call.nonce === nonce)) throw invalid();
    const temp = ledger+'.'+randomUUID()+'.tmp';
    writeFileSync(temp,JSON.stringify([...recent,{nonce,expires:issuedAt+90000}]),{flag:'wx',mode:0o600});
    renameSync(temp,ledger);
  }
  issueGrokDevice({ nativeExecutable, nodeExecutable, nativeVersion, entry, configPath, recovery }) {
    const profile = this.profile(), host = COMPANION_SOURCE_HOST;
    if (process.platform !== 'linux' || !executesHere(host) || !profile.hosts.includes(host) ||
        !GROK_QUALIFIED_VERSIONS.includes(nativeVersion) || ![nativeExecutable, nodeExecutable, entry, configPath].every(isAbsolute))
      throw failure('grok_device_setup_unavailable');
    const provider = 'grok', devices = this.engine.store.data.nativeRegistrationDevices;
    assertUnlinkedParents(dirname(configPath));
    let previousConfig;
    if (existsSync(configPath)) {
      const stat = lstatSync(configPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384 || (stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid())
        throw failure('native_registration_private_config_unavailable');
      previousConfig = JSON.parse(readFileSync(configPath,'utf8'));
    }
    const old = previousConfig?.provider === provider && previousConfig.host === host && /^[a-f0-9]{64}$/.test(previousConfig.token ?? '')
      ? devices[hash(previousConfig.token)] : null;
    const reusable = old?.role === 'native-registration-only' && old.provider === provider && old.host === host &&
      old.scopeId === profile.id && old.account === profile.account && old.nodeExecutable === nodeExecutable;
    const token = reusable ? previousConfig.token : randomBytes(32).toString('hex');
    const entries = [...new Set([entry, ...(reusable ? [old.entry, ...(old.entries ?? [])] : [])])].filter(Boolean);
    const runtimes = new Map((reusable ? [
      {executable:old.nativeExecutable,version:old.nativeVersion}, ...(old.nativeRuntimes ?? []),
    ] : []).map(runtime => [runtime.executable,runtime]));
    runtimes.set(nativeExecutable,{executable:nativeExecutable,version:nativeVersion});
    const retainedRecovery = recovery ?? (reusable ? old.recovery : undefined);
    if (entries.length > 16 || runtimes.size > 16) throw failure('grok_runtime_maintenance_required');
    // Grok joins the existing scope only through explicit local administration.
    // The general native installer remains restricted to its supported clients.
    if (!profile.providers.includes(provider)) {
      profile.providers = [...profile.providers, provider];
      this.engine.workspace.save();
    }
    for (const [key, device] of Object.entries(devices)) {
      if (key !== hash(token) && device.provider === provider && device.host === host && device.scopeId === profile.id) delete devices[key];
    }
    devices[hash(token)] = { host, provider, scopeId: profile.id, account: profile.account,
      role: 'native-registration-only', at: new Date().toISOString(), nativeExecutable, nodeExecutable, nativeVersion, entry, configPath,
      entries, nativeRuntimes:[...runtimes.values()],
      ...(retainedRecovery ? { recovery: retainedRecovery } : {}) };
    this.engine.store.save();
    return { schemaVersion: 1, token, host, provider, address: this.address, authority: new URL(this.address).host, entry, nodeExecutable };
  }
  grokRuntimeOptions(options) {
    const profile = this.profile();
    const prior = Object.values(this.engine.store.data.nativeRegistrationDevices).find(device =>
      device.provider === 'grok' && device.host === COMPANION_SOURCE_HOST && device.scopeId === profile.id && device.account === profile.account);
    return {
      ...options,
      nativeRuntimes:prior ? [{executable:prior.nativeExecutable,version:prior.nativeVersion}, ...(prior.nativeRuntimes ?? [])] : [],
    };
  }
  device(token) {
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) throw failure("native_registration_device_denied");
    const device = this.engine.store.data.nativeRegistrationDevices[hash(token)], profile = this.profile();
    if (!device || device.role !== "native-registration-only" || device.scopeId !== profile.id || device.account !== profile.account || !profile.hosts.includes(device.host) || !profile.providers.includes(device.provider)) throw failure("native_registration_device_revoked");
    return { ...device };
  }
  register(token, input = {}) {
    const device = this.device(token);
    if (input.host !== undefined && input.host !== device.host || input.provider !== undefined && input.provider !== device.provider) return Promise.reject(failure("native_registration_device_identity_mismatch"));
    if (input.nativeThreadId !== undefined && !UUID.test(input.nativeThreadId) || input.nativeSessionId !== undefined && !UUID.test(input.nativeSessionId) || !input.nativeThreadId && !input.nativeSessionId) return Promise.reject(failure("source_pending"));
    // Older managed hooks/MCP clients called their mutable working folder cwd.
    // This protocol marker is not identity evidence: the server still selects
    // the exact native source from its own host/provider catalog or read API.
    const lifecycle = input.sourceProof?.kind === device.provider + '-lifecycle';
    const cwd = lifecycle ? undefined : input.cwd;
    const workingCwd = input.workingCwd !== undefined ? input.workingCwd : lifecycle ? input.cwd : undefined;
    try { this.validateWorkingCwd(workingCwd, device, this.profile()); } catch (error) { return Promise.reject(error); }
    if (device.provider === 'antigravity') {
      if (input.existingOnly === true) {
        const key = hash(JSON.stringify([device.host,device.provider,input.nativeThreadId]));
        const prior = this.engine.store.data.nativeSourceBindings[key];
        if (!prior || !this.engine.store.data.connectors[prior.connectorKey] ||
            !this.engine.catalog.some(source=>source.id===prior.identity.sessionId && source.scopeId===device.scopeId))
          return Promise.reject(failure('antigravity_native_session_required'));
      }
      try { this.verifyAntigravityCall(device,input,token); }
      catch (error) { return Promise.reject(error); }
    }
    const grokPid = device.provider === 'grok' ? input.sourceProof?.mcpPid : undefined;
    if (device.provider === 'grok' && (input.sourceProof?.kind !== 'grok-stdio' || !Number.isSafeInteger(grokPid) ||
        !input.nativeThreadId || input.nativeSessionId || cwd !== undefined || workingCwd !== undefined))
      return Promise.reject(failure('grok_native_session_required'));
    const hubStart = device.provider==='antigravity' && input.sourceProof?.kind==='antigravity-hub-start'
      ? input.sourceProof.startedAt : null;
    const observation = device.provider==='antigravity' && input.sourceProof?.turn
      ? {turn:input.sourceProof.turn,at:input.sourceProof.issuedAt} : null;
    const key = hash(JSON.stringify([hash(token), hubStart, observation, input.nativeThreadId ?? null, input.nativeSessionId ?? null, cwd ?? null, workingCwd ?? null, grokPid ?? null, input.existingOnly === true]));
    if (this.pending.has(key)) return this.pending.get(key);
    const operation = this.bind(token, { nativeThreadId: input.nativeThreadId, nativeSessionId: input.nativeSessionId, cwd, workingCwd, grokPid, hubStart, observation, existingOnly:input.existingOnly===true });
    this.pending.set(key, operation);
    return operation.finally(() => { if (this.pending.get(key) === operation) this.pending.delete(key); });
  }
  async bind(token, input) {
    const device = this.device(token), profile = this.profile();
    const grok = device.provider === 'grok' ? await this.observeGrok({ device, pid: input.grokPid, nativeThreadId: input.nativeThreadId }) : null;
    if (device.provider === 'grok') {
      this.device(token);
      if (!grok?.nativeObserved || grok.nativeThreadId !== input.nativeThreadId) throw failure('grok_native_session_required');
      this.validateWorkingCwd(grok.cwd, device, this.profile());
    }
    let source = input.nativeThreadId ? this.engine.catalog.find(source => !source.fixture && source.host === device.host && source.provider === device.provider && source.nativeThreadId === input.nativeThreadId) : null;
    if (device.provider === 'antigravity' && input.existingOnly && !source)
      throw failure('antigravity_native_session_required');
    const incompleteClaudeSource = device.provider === 'claude' && source &&
      (typeof source.cwd !== 'string' || !hostPaths(device.host).isAbsolute(source.cwd));
    if (incompleteClaudeSource && (source.scopeId !== profile.id || source.account !== profile.account))
      throw failure("native_registration_source_scope_denied");
    if (!source || incompleteClaudeSource || input.nativeSessionId && source.nativeSessionId !== input.nativeSessionId) {
      let observed;
      const antigravity = device.provider === 'antigravity' ? {
        host: device.host, provider:device.provider, nativeThreadId:input.nativeThreadId,
        cwd:input.workingCwd, nativeObserved:true, surface:'Antigravity',
        title:'Antigravity · ' + input.nativeThreadId.slice(0,8), status:'current', sourceVersion:'native-hook-v1',
      } : null;
      try { observed = antigravity ?? grok ?? await this.resolveMetadata({ host: device.host, provider: device.provider, nativeThreadId: input.nativeThreadId, nativeSessionId: input.nativeSessionId }); } catch { throw failure("source_pending"); }
      this.device(token); // The owner may revoke/change scope while observation runs.
      if (!observed || observed.nativeObserved !== true || !UUID.test(observed.nativeThreadId ?? "") || observed.host !== device.host || observed.provider !== device.provider || observed.fixture || input.nativeThreadId && observed.nativeThreadId !== input.nativeThreadId || input.nativeSessionId && observed.nativeSessionId !== input.nativeSessionId) throw failure("source_pending");
      if (observed.account !== undefined && observed.account !== profile.account) throw failure("native_registration_account_mismatch");
      source = { id: device.provider + "@" + device.host + ":" + observed.nativeThreadId, nativeThreadId: observed.nativeThreadId, nativeSessionId: observed.nativeSessionId ?? null,
        host: device.host, provider: device.provider, cwd: observed.cwd, account: profile.account, scopeId: profile.id, fixture: false,
        ...(device.provider === 'antigravity' ? {updatedAt:new Date().toISOString()} : {}),
        ...(device.provider === 'grok' ? { surface:'Grok Build' } : observed.surface ? { surface:observed.surface } : {}),
        title: typeof observed.title === "string" ? observed.title.slice(0, 200) : source?.title ?? "Native session", sourceVersion: String(observed.sourceVersion ?? "unknown").slice(0, 200), status: ["current", "dormant", "archived", "unknown"].includes(observed.status) ? observed.status : "unknown", topics: [],
        registrationProvenance: { nativeClientSupplied: true, metadataObserved: true, attribution: "locally bound; native caller not cryptographically verified" } };
      this.validateSource(source, device, this.profile(), input.cwd, false, input.workingCwd);
      const overrides = this.engine.store.data.grants[source.id] ?? {};
      if (["enrolled", "content", "share", "retrieve"].some(key => overrides[key] === false)) throw failure("native_registration_source_revoked");
      this.engine.workspace.restore([source]);
      const index = this.engine.workspace.index;
      const sessions = [...index.sessions.filter(item => item.id !== source.id), source], sessionNodes = new Set(index.nodes.filter(node => node.kind === "session").map(node => node.id));
      const rebuilt = mapSessions({ ...index, nodes: index.nodes.filter(node => node.kind !== "session"), edges: index.edges.filter(edge => !sessionNodes.has(edge.from) && !sessionNodes.has(edge.to)) }, sessions);
      rebuilt.edges = [...new Map(rebuilt.edges.map(edge => [JSON.stringify(edge), edge])).values()];
      rebuilt.nativeRegistrationObservedAt = new Date().toISOString();
      this.engine.workspace.index = rebuilt; this.engine.workspace.save(); this.engine.store.save();
    }
    this.validateSource(source, device, this.profile(), input.cwd, true, input.workingCwd);
    if (device.provider === 'antigravity' && !input.existingOnly &&
        (!source.updatedAt || Date.now()-Date.parse(source.updatedAt) >= 60_000)) {
      source.updatedAt = new Date().toISOString();
      const row = this.engine.workspace.index.sessions.find(item=>item.id===source.id);
      if (row) { row.updatedAt=source.updatedAt; this.engine.workspace.save(); }
    }
    const identity = { sessionId: source.id, nativeThreadId: source.nativeThreadId, host: source.host, provider: source.provider, cwd: normalizeHostPath(source.cwd, source.host), account: source.account, project: source.project, scopeId: source.scopeId };
    const key = hash(JSON.stringify([source.host, source.provider, source.nativeThreadId]));
    const folder = join(this.root, "native-connections", "auto-" + key), configPath = join(folder, "participant.json"), fingerprint = hash(JSON.stringify([identity, this.address]));
    assertUnlinkedParents(folder);
    const records = this.engine.store.data.nativeSourceBindings, old = records[key];
    if (old?.connectorKey && !this.engine.store.data.connectors[old.connectorKey]) throw failure("source_connector_revoked");
    if (device.provider === 'antigravity' && input.existingOnly && old?.fingerprint !== fingerprint)
      throw failure('antigravity_native_session_required');
    if (input.hubStart && old && (old.fingerprint !== fingerprint ||
        old.firstHubBinding?.deviceKey !== hash(token))) throw failure('antigravity_native_session_required');
    if (old?.fingerprint === fingerprint) {
      if (!existsSync(configPath) || lstatSync(configPath).isSymbolicLink() || !lstatSync(configPath).isFile()) throw failure("native_registration_private_config_unavailable");
      let config; try { config = JSON.parse(readFileSync(configPath, "utf8")); } catch { throw failure("native_registration_private_config_changed"); }
      if (config.schema !== 1 || config.address !== this.address || config.authority !== new URL(this.address).host || typeof config.token !== "string" || config.nativeThreadId !== source.nativeThreadId || config.sessionId !== source.id || config.host !== source.host || config.provider !== source.provider || hash(config.token) !== old.connectorKey) throw failure("native_registration_private_config_changed");
      this.engine.connector(config.token);
      if (input.observation && input.existingOnly && device.provider==='antigravity') {
        const {turn,at}=input.observation;
        const key=turn==='started'?'startedAt':'endedAt';
        const previous=old.turnObservation;
        if(at>(previous?.[key]??0)){
          old.turnObservation={...previous,[key]:at,...(turn==='started'?{}:{fullyIdle:turn==='idle'})};
          try { this.engine.store.save(); }
          catch(error){ old.turnObservation=previous; throw error; }
        }
      }
      if(input.hubStart && !old.hubEnrollment) {
        // A signed startup can race the first ordinary tool registration.
        // A prior session's activity or re-pairing cannot promote a binding.
        if (old.firstHubBinding.at < input.hubStart) throw failure('antigravity_native_session_required');
        old.hubEnrollment = {deviceKey: hash(token), at: Date.now()};
        this.engine.store.save();
      }
      return this.result(config, configPath, true);
    }
    if (existsSync(configPath) && (lstatSync(configPath).isSymbolicLink() || !lstatSync(configPath).isFile())) throw failure("native_registration_private_config_linked");
    mkdirSync(folder, { recursive: true, mode: 0o700 }); assertUnlinkedParents(folder);
    const connector = this.engine.issueConnector(source.id);
    try {
      this.device(token); this.validateSource(this.engine.session(source.id), device, this.profile(), input.cwd, true, input.workingCwd);
      const config = { schema: 1, address: this.address, authority: new URL(this.address).host, token: connector.token, sessionId: source.id, nativeThreadId: source.nativeThreadId, host: source.host, provider: source.provider };
      const temp = join(folder, "participant-" + randomUUID() + ".tmp"); writeFileSync(temp, JSON.stringify(config), { flag: "wx", mode: 0o600 }); renameSync(temp, configPath);
      if (old?.connectorKey) delete this.engine.store.data.connectors[old.connectorKey];
      records[key] = { fingerprint, connectorKey: hash(connector.token), configPath, identity, provenance: { nativeClientSupplied: true, attribution: "locally bound; native caller not cryptographically verified" } };
      if(device.provider==='antigravity' && !old && this.engine.antigravityQueue?.acceptsNewChat?.(hash(token),Date.now())){
        records[key].firstHubBinding = {deviceKey:hash(token),at:Date.now()};
        if(input.hubStart)records[key].hubEnrollment = {...records[key].firstHubBinding};
      }
      this.engine.store.save(); return this.result(config, configPath, false);
    } catch { delete this.engine.store.data.connectors[hash(connector.token)]; this.engine.store.save(); throw failure("native_registration_binding_failed"); }
  }
  validateWorkingCwd(cwd, device, profile) {
    if (cwd === undefined) return;
    if (typeof cwd !== 'string' || !cwd || cwd.length > 2000 || cwd.includes('\0') || !hostPaths(device.host).isAbsolute(cwd)) throw failure('native_registration_working_cwd_invalid');
    if (scopePathExcluded(cwd, device.host, profile.exclusions[device.host] ?? [])) throw failure('native_registration_source_excluded');
  }
  validateSource(source, device, profile, suppliedCwd, requireGrants, workingCwd) {
    if (!source?.cwd || typeof source.cwd !== "string" || !hostPaths(device.host).isAbsolute(source.cwd)) throw failure("source_pending");
    if (source.host !== device.host || source.provider !== device.provider || source.account !== profile.account || source.scopeId !== profile.id || !profile.hosts.includes(source.host) || !profile.providers.includes(source.provider)) throw failure("native_registration_source_scope_denied");
    if (scopePathExcluded(source.cwd, source.host, profile.exclusions[device.host] ?? [])) throw failure("native_registration_source_excluded");
    this.validateWorkingCwd(workingCwd, device, profile);
    if (suppliedCwd !== undefined && (typeof suppliedCwd !== "string" || normalizeHostPath(suppliedCwd, device.host) !== normalizeHostPath(source.cwd, device.host))) throw failure("native_registration_source_cwd_mismatch");
    if (requireGrants) { const grant = this.engine.permissions(this.engine.session(source.id)); if (!grant.enrolled || !grant.content || !grant.share || !grant.retrieve) throw failure("native_registration_source_revoked"); }
  }
  result(config, configPath, cached) { return { configPath, config, token: config.token, sessionId: config.sessionId, nativeThreadId: config.nativeThreadId, host: config.host, provider: config.provider, sourceCwd: this.engine.session(config.sessionId).cwd, cached, attribution: "locally bound; native caller not cryptographically verified" }; }
}
