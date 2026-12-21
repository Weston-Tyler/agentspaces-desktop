import {nativePathPrelude} from './native-execution.mjs';
import { REMOTE_HOST, SSH_ALIAS, executesHere, sshAliasForHost } from "./remote-host.mjs";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname, resolve, basename } from "node:path";
import { createHash } from "node:crypto";
import { runningCodexExecutable } from "./codex-running-executable.mjs";
const names = ["ThreadReadParams", "ThreadReadResponse", "ThreadListParams", "ThreadListResponse", "ThreadQueueAddParams", "ThreadQueueAddResponse", "ThreadQueueListParams", "ThreadQueueListResponse", "ThreadQueueDeleteParams", "ThreadQueueDeleteResponse", "ThreadTurnsListParams", "ThreadTurnsListResponse", "ThreadResumeParams", "ThreadResumeResponse"];
const steeringNames=["TurnSteerParams","TurnSteerResponse"];
const sideNames=["ThreadForkParams","ThreadForkResponse","TurnStartParams","TurnStartResponse","ThreadUnsubscribeParams","ListMcpServerStatusParams","ListMcpServerStatusResponse","ConfigReadParams","ConfigReadResponse"];
const optionalNames=[...steeringNames,...sideNames];
function sideContract(schemas){
 try{
  requestFields(schemas.ThreadReadParams,['threadId','includeTurns']);
  checkType(schemas.ThreadReadParams,'threadId','string');
  checkType(schemas.ThreadReadResponse,'thread.id','string');
  checkType(schemas.ThreadReadResponse,'thread.cwd','string');
  const [fork, response, start, started, close, inventory, inventoryResponse, config, configResponse] = sideNames.map(name=>schemas[name]);
  requestFields(fork,['threadId','cwd','ephemeral','excludeTurns','sandbox','approvalPolicy','config','developerInstructions']);
  checkType(fork,'threadId','string');
  for(const field of ['ephemeral','excludeTurns'])checkType(fork,field,'boolean',{required:false,nullable:true});
  checkType(fork,'sandbox','string',{required:false,nullable:true,enums:['read-only']});
  for(const field of ['thread.id','thread.cwd','cwd'])checkType(response,field,'string');
  checkType(response,'thread.ephemeral','boolean',{required:false});
  checkType(response,'thread.forkedFromId','string',{required:false,nullable:true});
  checkType(response,'sandbox.@readOnly.type','string',{enums:['readOnly']});
  requestFields(start,['threadId','input']);
  checkType(start,'threadId','string');checkType(start,'input.[].@text.text','string');
  checkType(started,'turn.id','string');checkType(close,'threadId','string');
  checkType(inventory,'threadId','string',{required:false,nullable:true});
  checkType(inventory,'detail','string',{required:false,nullable:true,enums:['toolsAndAuthOnly']});
  checkType(inventoryResponse,'data','array');
  checkType(config,'cwd','string',{required:false,nullable:true});
  checkType(configResponse,'config','object');
  return {compatible:true};
 }catch{return {compatible:false,reason:'optional_side_chat_contract_unavailable'};}
}
const fail = reason => Object.assign(new Error(reason), { reason });
const cache = new Map(), pending = new Map();
const MAX = 2097152;
function variants(schema, root, depth = 0) {
  if (!schema || typeof schema !== "object" || depth > 24) throw fail("type_changed");
  if (schema.$ref) {
    if (!schema.$ref.startsWith("#/")) throw fail("method_contract_changed");
    const target = schema.$ref.slice(2).split("/").reduce((value, part) => value?.[part.replaceAll("~1", "/").replaceAll("~0", "~")], root);
    return variants(target, root, depth + 1);
  }
  if (schema.oneOf || schema.anyOf) return (schema.oneOf ?? schema.anyOf).flatMap(s => variants(s, root, depth + 1));
  if (schema.allOf) {
    let result = [{ ...schema, allOf: undefined }];
    for (const part of schema.allOf) result = result.flatMap(base => variants(part, root, depth + 1).map(extra => ({ ...base, ...extra, properties: { ...base.properties, ...extra.properties }, required: [...new Set([...(base.required ?? []), ...(extra.required ?? [])])] })));
    return result;
  }
  return [schema];
}
function at(root, path, required = false) {
  let nodes = variants(root, root);
  for (const step of path.split(".").filter(Boolean)) {
    if (step === "[]") {
      const arrays = nodes.filter(n => (Array.isArray(n.type) ? n.type : [n.type]).includes("array"));
      if (!arrays.length || arrays.some(n => !n.items)) throw fail("type_changed");
      nodes = arrays.flatMap(n => variants(n.items, root));
    } else if (step.startsWith("@")) {
      nodes = nodes.filter(n => n.properties?.type && variants(n.properties.type, root).some(t => t.enum?.includes(step.slice(1)) || t.const === step.slice(1)));
      if (!nodes.length) throw fail("method_contract_changed");
    } else {
      const objects = nodes.filter(n => n.properties?.[step]);
      if (!objects.length) throw fail("required_field_changed");
      if (required && objects.some(n => !(n.required ?? []).includes(step))) throw fail("required_field_changed");
      nodes = objects.flatMap(n => variants(n.properties[step], root));
    }
  }
  return nodes;
}
function checkType(root, path, type, { required = true, nullable = false, enums, alternatives = [], closedEnum = false } = {}) {
  const nodes = at(root, path, required), types = new Set(nodes.flatMap(n => n.type ? (Array.isArray(n.type) ? n.type : [n.type]) : n.properties ? ["object"] : []));
  if (!types.has(type) || [...types].some(t => t !== type && !alternatives.includes(t) && !(nullable && t === "null"))) throw fail("type_changed");
  if (enums) {
    const values = new Set(nodes.flatMap(n => n.enum ?? (n.const === undefined ? [] : [n.const])));
    if (enums.some(value => !values.has(value)) || closedEnum && [...values].some(value => !enums.includes(value))) throw fail("method_contract_changed");
  }
}
function requestFields(root, allowed) {
  for (const node of variants(root, root)) if ((node.required ?? []).some(field => !allowed.includes(field))) throw fail("unknown_request_requirement");
}
function verify(schemas, { loadedOnly = false } = {}) {
  if (Buffer.byteLength(JSON.stringify(schemas)) > MAX) throw fail("protocol_probe_unavailable");
  const requiredSchemas = loadedOnly ? names.filter(name=>!/^Thread(?:List|Resume)/.test(name)) : names;
  for (const name of requiredSchemas) if (!schemas[name] || typeof schemas[name] !== "object") throw fail("missing_schema");
  const checks = [];
  const typed = (name, path, type, options) => { checkType(schemas[name], path, type, options); checks.push({ name, path, type, options: options ?? {} }); };
  const optional = { required: false, nullable: true };
  const requests = {
    ThreadReadParams: ["threadId", "includeTurns"], ThreadListParams: ["cwd", "sourceKinds", "archived", "limit", "cursor"],
    ThreadQueueAddParams: ["threadId", "clientUserMessageId", "input"], ThreadQueueListParams: ["threadId", "cursor", "limit"],
    ThreadQueueDeleteParams: ["threadId", "queuedSubmissionId"], ThreadTurnsListParams: ["threadId", "limit", "itemsView"], ThreadResumeParams: ["threadId"],
  };
  for (const [name, fields] of Object.entries(requests)) if(requiredSchemas.includes(name)) requestFields(schemas[name], fields);
  for (const name of ["ThreadReadParams", "ThreadQueueAddParams", "ThreadQueueListParams", "ThreadQueueDeleteParams", "ThreadTurnsListParams", "ThreadResumeParams"]) if(requiredSchemas.includes(name))typed(name, "threadId", "string");
  typed("ThreadReadParams", "includeTurns", "boolean", { required: false });
  if(!loadedOnly){
  for (const [path, type] of [["archived", "boolean"], ["cursor", "string"], ["limit", "integer"], ["sourceKinds", "array"]]) typed("ThreadListParams", path, type, optional);
  typed("ThreadListParams", "cwd", "string", { ...optional, alternatives: ["array"] });
  typed("ThreadListParams", "sourceKinds.[]", "string", { required: false, enums: ["cli", "vscode", "exec", "appServer", "subAgent", "subAgentReview", "subAgentCompact", "subAgentThreadSpawn", "subAgentOther", "unknown"] });
  }
  for (const name of ["ThreadQueueListParams", "ThreadTurnsListParams"]) typed(name, "limit", "integer", optional);
  typed("ThreadQueueListParams", "cursor", "string", optional);
  typed("ThreadTurnsListParams", "itemsView", "string", { ...optional, enums: ["full", "summary"] });
  typed("ThreadQueueAddParams", "clientUserMessageId", "string"); typed("ThreadQueueAddParams", "input", "array");
  typed("ThreadQueueAddParams", "input.[].@text.text", "string"); typed("ThreadQueueAddParams", "input.[].@text.type", "string", { enums: ["text"] });
  typed("ThreadQueueAddParams", "input.[].@text.text_elements", "array", { required: false });
  for (const node of at(schemas.ThreadQueueAddParams, "input.[].@text")) if ((node.required ?? []).some(field => !["type", "text", "text_elements"].includes(field))) throw fail("unknown_request_requirement");
  typed("ThreadQueueDeleteParams", "queuedSubmissionId", "string");
  for (const path of ["queuedSubmission.id", "queuedSubmission.clientUserMessageId"]) typed("ThreadQueueAddResponse", path, "string");
  typed("ThreadQueueListResponse", "data", "array");
  for (const path of ["data.[].id", "data.[].clientUserMessageId"]) typed("ThreadQueueListResponse", path, "string");
  typed("ThreadQueueDeleteResponse", "deleted", "boolean");
  typed("ThreadTurnsListResponse", "data", "array");
  typed("ThreadTurnsListResponse", "data.[].id", "string");
  typed("ThreadTurnsListResponse", "data.[].status", "string", { enums: ["completed", "failed", "interrupted"] });
  typed("ThreadTurnsListResponse", "data.[].items", "array");
  typed("ThreadTurnsListResponse", "data.[].items.[].@userMessage.clientId", "string", optional);
  typed("ThreadTurnsListResponse", "data.[].items.[].@userMessage.content", "array");
  typed("ThreadTurnsListResponse", "data.[].items.[].@userMessage.content.[].@text.text", "string");
  typed("ThreadTurnsListResponse", "data.[].items.[].@agentMessage.text", "string");
  for (const name of (loadedOnly ? ["ThreadReadResponse"] : ["ThreadReadResponse", "ThreadResumeResponse"])) {
    typed(name, "thread", "object"); typed(name, "thread.id", "string"); typed(name, "thread.cwd", "string");
    typed(name, "thread.status", "object");
    typed(name, "thread.status.@idle.type", "string", { enums: ["idle"] }); typed(name, "thread.status.@notLoaded.type", "string", { enums: ["notLoaded"] });
  }
  if(loadedOnly)return true;
  typed("ThreadListResponse", "data", "array"); typed("ThreadListResponse", "data.[].id", "string"); typed("ThreadListResponse", "data.[].cwd", "string");
  typed("ThreadListResponse", "data.[].updatedAt", "integer"); typed("ThreadListResponse", "data.[].cliVersion", "string");
  typed("ThreadResumeResponse", "cwd", "string");
  typed("ThreadResumeResponse", "sandbox", "object");
  for (const tag of ["readOnly", "workspaceWrite", "dangerFullAccess"]) typed("ThreadResumeResponse", "sandbox.@" + tag + ".type", "string", { enums: [tag] });
  typed("ThreadResumeResponse", "sandbox.@readOnly.networkAccess", "boolean", { required: false });
  typed("ThreadResumeResponse", "sandbox.@workspaceWrite.networkAccess", "boolean", { required: false });
  typed("ThreadResumeResponse", "sandbox.@workspaceWrite.writableRoots", "array", { required: false });
  typed("ThreadResumeResponse", "approvalsReviewer", "string", { enums: ["user", "auto_review", "guardian_subagent"], closedEnum: true });
  // Approval supports string policy or the existing structured granular form.
  const approvals = at(schemas.ThreadResumeResponse, "approvalPolicy", true);
  const policy = approvals.find(n => n.type === "string");
  const allowedPolicies = ["untrusted", "on-request", "never"];
  if (!policy || allowedPolicies.some(value => !policy.enum?.includes(value)) || policy.enum.some(value => !allowedPolicies.includes(value))) throw fail("method_contract_changed");
  if (approvals.some(n => !["string", "object"].includes(n.type))) throw fail("type_changed");
  for (const field of ["mcp_elicitations", "rules", "sandbox_approval"]) typed("ThreadResumeResponse", "approvalPolicy.granular." + field, "boolean");
  return createHash("sha256").update(JSON.stringify({ contract: "desktop-codex-read-queue-v1", requests, names, checks, allowedPolicies, textInputFields: ["type", "text", "text_elements"] })).digest("hex");
}
function steeringContract(schemas){
 try{
  const request=schemas.TurnSteerParams,response=schemas.TurnSteerResponse;if(!request||!response)throw Error();
  requestFields(request,['threadId','expectedTurnId','clientUserMessageId','input']);
  for(const name of ['threadId','expectedTurnId'])checkType(request,name,'string');
  checkType(request,'clientUserMessageId','string',{required:false,nullable:true});
  checkType(request,'input','array');checkType(request,'input.[].@text.text','string');
  checkType(request,'input.[].@text.type','string',{enums:['text']});
  for(const node of at(request,'input.[].@text'))if((node.required??[]).some(key=>!['type','text','text_elements'].includes(key)))throw Error();
  checkType(response,'turnId','string');
  checkType(schemas.ThreadTurnsListResponse,'data.[].status','string',{enums:['inProgress']});
  checkType(schemas.ThreadTurnsListParams,'sortDirection','string',{required:false,nullable:true,enums:['desc']});
  return {compatible:true,contractHash:createHash('sha256').update('desktop-codex-steer-v1:threadId,expectedTurnId,clientUserMessageId,input:text;response:turnId;turns:desc,inProgress').digest('hex')};
 }catch{return {compatible:false,reason:'optional_steering_contract_unavailable',contractHash:null};}
}
async function cleanup(folder) {
  const absolute = resolve(folder);
  if (dirname(absolute) !== resolve(tmpdir()) || !/^agentspaces-protocol-[A-Za-z0-9_-]+$/.test(basename(absolute))) throw fail("protocol_probe_unavailable");
  await rm(absolute, { recursive: true, force: true });
}
function run(spawnProcess, command, args, input = "", capture = false) {
  return new Promise((yes, no) => {
    let child, data = "", size = 0, done = false;
    const finish = (error, result) => { if (done) return; done = true; clearTimeout(timer); error ? no(fail("protocol_probe_unavailable")) : yes(result); };
    const timer = setTimeout(() => { child?.kill(); finish(true); }, 20000);
    try {
      child = spawnProcess(command, args, { windowsHide: true, shell: false, stdio: process.platform === "win32" ? ["overlapped", "overlapped", "overlapped"] : ["pipe", "pipe", "pipe"] });
      child.stderr.on("data", () => {});
      child.stdout.on("data", chunk => { size += chunk.length; if (size > MAX) { child.kill(); finish(true); } else if (capture) data += chunk.toString(); });
      child.on("error", () => finish(true)); child.on("close", code => finish(code !== 0, data));
      child.stdin.on("error", () => finish(true)); child.stdin.end(input);
    } catch { finish(true); }
  });
}
async function collectRunning({ host, version, spawnProcess }) {
  const script = nativePathPrelude + `
    import * as fs from 'node:fs';
    import * as path from 'node:path';
    import { execFileSync } from 'node:child_process';
    import { tmpdir } from 'node:os';
    const resolveExecutable = ${runningCodexExecutable.toString()};
    const target = resolveExecutable(${JSON.stringify(version)}, {
      platform:process.platform,uid:process.getuid?.(),fs,path,execFileSync,
    });
    const root=fs.mkdtempSync(path.join(tmpdir(),'agentspaces-protocol-'));
    try {
      execFileSync(target.binary,['app-server','generate-json-schema','--experimental','--out',root],
        {timeout:10000,stdio:'ignore',windowsHide:true});
      target.recheck();
      const schemas={};
      for (const name of ${JSON.stringify([...names,...optionalNames])}) {
        const file=path.join(root,'v2',name+'.json');
        if (!fs.existsSync(file)) continue;
        if (fs.statSync(file).size>${MAX}) throw Error('oversized schema');
        schemas[name]=JSON.parse(fs.readFileSync(file,'utf8'));
      }
      const text=JSON.stringify(schemas);
      if (Buffer.byteLength(text)>${MAX}) throw Error('oversized schemas');
      process.stdout.write(text);
    } finally { fs.rmSync(root,{recursive:true,force:true}); }`;
  const local = executesHere(host);
  return JSON.parse(await run(spawnProcess,local?process.execPath:'ssh',
    local?['--input-type=module','-']:[sshAliasForHost(host),'node --input-type=module -'],script,true));
}
async function collect({ host, spawnProcess }) {
  if (!executesHere(host)) {
    const script = nativePathPrelude + "import{spawn}from'node:child_process';import{mkdtemp,readFile,rm}from'node:fs/promises';import{tmpdir}from'node:os';import{join,resolve,dirname,basename}from'node:path';const root=await mkdtemp(join(tmpdir(),'agentspaces-protocol-'));try{await new Promise((yes,no)=>{const c=spawn('codex',['app-server','generate-json-schema','--experimental','--out',root],{stdio:['ignore','ignore','ignore']});const t=setTimeout(()=>{c.kill();no(new Error())},18000);c.on('error',()=>{clearTimeout(t);no(new Error())});c.on('close',n=>{clearTimeout(t);n===0?yes():no(new Error())})});const names=" + JSON.stringify([...names,...optionalNames]) + ";const schemas={};for(const n of names){try{schemas[n]=JSON.parse(await readFile(join(root,'v2',n+'.json'),'utf8'))}catch{if(!"+JSON.stringify([...optionalNames,...names.filter(n=>/^Thread(?:List|Resume)/.test(n))])+".includes(n))throw new Error()}};const text=JSON.stringify(schemas);if(Buffer.byteLength(text)>2097152)throw new Error();process.stdout.write(text)}finally{if(dirname(resolve(root))!==resolve(tmpdir())||!/^agentspaces-protocol-[A-Za-z0-9_-]+$/.test(basename(root)))throw new Error();await rm(root,{recursive:true,force:true})}";
    try { return JSON.parse(await run(spawnProcess, "ssh", [sshAliasForHost(host), "node --input-type=module -"], script, true)); } catch { throw fail("protocol_probe_unavailable"); }
  }
  const folder = await mkdtemp(join(tmpdir(), "agentspaces-protocol-"));
  try {
    await run(spawnProcess, "codex", ["app-server", "generate-json-schema", "--experimental", "--out", folder]);
    const schemas = {};
    for (const name of [...names,...optionalNames]) { try{const text = await readFile(join(folder, "v2", name + ".json"), "utf8"); if (Buffer.byteLength(text) > MAX) throw fail("protocol_probe_unavailable"); schemas[name] = JSON.parse(text);}catch(error){if(!optionalNames.includes(name)&&!/^Thread(?:List|Resume)/.test(name))throw error;} }
    return schemas;
  } catch { throw fail("protocol_probe_unavailable"); }
  finally { await cleanup(folder); }
}
export async function checkCodexProtocol(host, { version, spawnProcess = spawn, collectSchemas, runningDaemon = false } = {}) {
  const safeVersion = typeof version === "string" && /^[A-Za-z0-9. +_-]{1,100}$/.test(version) ? version : null;
  if (!["local", REMOTE_HOST].includes(host) || !safeVersion) return { compatible: false, status: "protocol-probe-unavailable", version: safeVersion, reason: "protocol_probe_unavailable", contractHash: null, checkedAt: new Date().toISOString() };
  const key = host + "\0" + (runningDaemon?'daemon':'cli') + "\0" + safeVersion, old = cache.get(key);
  if (!runningDaemon && old && old.expiresAt > Date.now()) return { ...old.verdict };
  if (pending.has(key)) return pending.get(key);
  const operation = (async () => {
    let verdict, partial;
    try {
      const schemas = await (collectSchemas ?? (runningDaemon?collectRunning:collect))({ host, version: safeVersion, spawnProcess });
      if(Buffer.byteLength(JSON.stringify(schemas))>MAX)throw fail('protocol_probe_unavailable');
      let loadedQueue=false;
      try{loadedQueue=verify(schemas,{loadedOnly:true});}catch{/* Features can fail independently. */}
      partial={loadedQueue,steering:steeringContract(schemas),sideChat:sideContract(schemas)};
      const contractHash = verify(schemas);
      verdict = { compatible: true, status: "protocol-compatible", version: safeVersion, reason: "contract_subset_verified", contractHash, ...partial, checkedAt: new Date().toISOString() };
    } catch (error) {
      const reason = ["missing_schema", "required_field_changed", "type_changed", "unknown_request_requirement", "method_contract_changed"].includes(error.reason) ? error.reason : "protocol_probe_unavailable";
      verdict = { compatible: false, status: reason === "protocol_probe_unavailable" ? "protocol-probe-unavailable" : "protocol-incompatible", version: safeVersion, reason, contractHash: null, ...partial, checkedAt: new Date().toISOString() };
    }
    if (!runningDaemon) { cache.delete(key); cache.set(key, { verdict, expiresAt: Date.now() + (verdict.compatible ? 600000 : 30000) });
    while (cache.size > 16) cache.delete(cache.keys().next().value); }
    return { ...verdict };
  })();
  pending.set(key, operation);
  try { return await operation; } finally { pending.delete(key); }
}
