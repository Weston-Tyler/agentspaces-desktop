import { lstat, readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import http from "node:http";
import { pathToFileURL } from "node:url";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const fail = (code, details) => Object.assign(new Error(code), { code, ...(details ? { details } : {}) });
const publicMachineErrors=new Set(['machine_configuration_required','machine_unavailable','machine_host_mismatch','machine_request_conflict','machine_request_unavailable','machine_waiting','machine_busy','machine_reconciliation_required']);
const publicWorkErrors=new Set(['work_board_busy', 'work_item_unavailable', 'work_item_completed', 'work_item_expired', 'work_paths_conflict', 'work_claim_expired', 'work_claim_not_holder', 'work_claim_conflict']);
const directRoomHints = {
  peer_discussion_ambiguous: 'Several rooms match. Use discover, then message --discussion UUID.',
  peer_discussion_requires_contribution: 'Check the shared group audience, then use contribute --discussion UUID.',
  peer_discussion_no_longer_eligible: 'Use discover to check the room id, exact title, peer and access.',
};
const publicPageErrors = new Set(["discussion_page_invalid", "discussion_cursor_invalid", "discussion_cursor_stale", "discussion_page_record_too_large", "discussion_message_unavailable", "discussion_message_changed"]);
// The CLI is installed as one portable file, without the MCP runtime.
const previewErrors=['room_route_invalid','room_route_unavailable','room_route_recipient_invalid'];
const roomCommands={
  'preview-room':{path:'/api/discussions/preview-route',errors:previewErrors},
  'post-room':{path:'/api/discussions/post-confirmed',errors:[...previewErrors,'room_route_audience_changed',
    'room_route_initiation_disabled','room_route_mentions_not_allowed','room_route_reply_unavailable','room_route_delivery_conflict','room_route_full']},
  delivery:{path:'/api/agent/delivery',errors:['delivery_lookup_invalid','delivery_unavailable','delivery_not_cancellable']},
};
const COMMAND_OPTIONS = {
  "preview-room":[], "post-room":[], delivery:[],
  "wake-budget":["source-id"], "scheduled-message":[], "lane-profile":[],
  "workstream-brief":["entry-id"], "fabric-observations": ["query", "limit"], "provider-status": [], "availability-report": [], "handoff-preview": [], "handoff-request": [], "ensure-connection": [], "job-request": [], jobs: [], subscriptions: ["discussion"], subscribe: [], digest: [], continuations: [], lanes: ["query","provider","host","limit","cursor"], artifacts: [], "artifact-read": [], "artifact-drop": [], decisions: [], "decision-change": [], "verify-approval": [], machines: [], "machine-change": [], board: ["entry-id"], "board-change": [], info: [], capabilities: [], discover: ["query"], joinable: ["query"], join: ["discussion"], invite: ["discussion", "source-id"], create: [], "new-thread": [], message: ["discussion"], broadcast: [], read: ["discussion", "message", "sha256", "limit", "cursor"], work: ["query"], finding: ["source-id"], contribute: ["discussion", "turn", "delivery", "reply-to", "destination"] };
const COMMANDS = Object.keys(COMMAND_OPTIONS);
const OPTION_KEYS = new Set(["config","source",...Object.values(COMMAND_OPTIONS).flat()]);
const string = (maxLength, extra = {}) => ({ type: "string", minLength: 1, maxLength, ...extra });
const uuid = { type: "string", pattern: UUID.source.replaceAll("a-f", "a-fA-F") };
const delivery = string(100, { minLength: 8, pattern: "^[a-zA-Z0-9-]{8,100}$" });
const objectSchema = (properties, required, extra = {}) => ({ type: "object", properties, required, additionalProperties: false, ...extra });
const MESSAGE_PROPERTIES = { destination:{type:'string',enum:['side','main']}, text: string(8000, { pattern: "\\S" }), nativeTurnId: string(200), deliveryId: delivery };
const profileText = max=>string(max,{pattern:/^(?=.*\S)[^\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]+$/.source});
const nullable = schema=>({...schema,type:[schema.type,"null"]});
const notBefore = string(24,{format:"date-time",pattern:/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.source});
const handoffFields = {workEntryId:string(100),workHash:string(64,{minLength:64,pattern:"^[a-f0-9]{64}$"}),worktreeId:string(100),targetSessionId:string(300)};
const recipientSessionId=string(300,{pattern:/^\S(?:[\s\S]*\S)?$/.source});
const offset={type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER};
const STDIN_SCHEMAS = {
  'preview-room':objectSchema({id:uuid,title:string(80,{pattern:'\\S'}),recipientSessionId,
    offset,limit:{type:'integer',minimum:1,maximum:20}},[],{anyOf:[{required:['id']},{required:['title']}]}),
  'post-room':objectSchema({...MESSAGE_PROPERTIES,id:uuid,recipientSessionId,
    audienceKey:string(64,{minLength:64,pattern:'^[a-f0-9]{64}$'}),nativeTurnId:string(200,{pattern:'\\S'}),
    text:string(8000,{pattern:'\\S',not:{pattern:/(^|[^\w])@[\w-]/.source}}),replyTo:uuid},
    ['id','audienceKey','recipientSessionId','text','destination','nativeTurnId','deliveryId']),
  delivery:objectSchema({discussionId:uuid,messageId:uuid,offset,limit:{type:'integer',minimum:1,maximum:50},cancel:{type:'boolean'}},[],{
    dependentRequired:{messageId:['discussionId']},if:{required:['cancel'],properties:{cancel:{const:true}}},then:{required:['discussionId','messageId'],properties:{offset:{const:0}}},
  }),
  "lane-profile": objectSchema({
    title:nullable(profileText(160)),
    topics:{type:"array",minItems:0,maxItems:12,items:profileText(80)},
    branch:nullable(profileText(200)),
    head:nullable(string(64,{minLength:7,pattern:"^[0-9a-fA-F]{7,64}$"})),
  },[],{minProperties:1}),
  "scheduled-message": objectSchema({deliveryId:delivery,cancel:{type:"boolean"}},["deliveryId"]),
  "job-request": objectSchema({deliveryId:delivery,provider:{enum:['codex','claude']},host:{enum:['local']},cwd:string(4096),workEntryId:string(100),discussionId:uuid,messageId:uuid,briefText:string(8000),budget:objectSchema({observationMs:{type:'integer',minimum:1000,maximum:900000},maxTurns:{type:'integer',minimum:1,maximum:100},maxCostUsd:{type:'number',exclusiveMinimum:0,maximum:50}},['observationMs','maxTurns','maxCostUsd'])},['deliveryId','provider','cwd','workEntryId','briefText','budget']),
  "artifact-read": objectSchema({entryId:string(100)},['entryId']),
  "artifact-drop": objectSchema({deliveryId:delivery,name:string(120),text:string(16384),mediaType:{enum:['text/plain','text/markdown','application/json']},workEntryId:string(100),discussionId:uuid,messageId:uuid,previousEntryId:string(100)},['deliveryId','name','text']),
  artifacts: objectSchema({workEntryId:string(100),discussionId:uuid,limit:{type:'integer',minimum:1,maximum:200}},[]),
  "availability-report": objectSchema({nativeRequestId:string(100),minutes:{type:"integer",minimum:1,maximum:1440}},["nativeRequestId"]),
  "handoff-preview": objectSchema(handoffFields,Object.keys(handoffFields)),
  "handoff-request": objectSchema({...handoffFields,proposalHash:string(64,{minLength:64,pattern:"^[a-f0-9]{64}$"}),deliveryId:delivery},[...Object.keys(handoffFields),"proposalHash","deliveryId"]),
  subscribe: objectSchema({id:uuid,mode:{enum:["wake","digest","off"]},topics:{type:"array",minItems:0,maxItems:12,items:string(80)},workEntryId:string(100)},["id","mode","topics"]),
  digest: objectSchema({since:string(40),query:string(200,{minLength:0}),limit:{type:"integer",minimum:1,maximum:200},discussionId:uuid},[]),
  message: objectSchema({ ...MESSAGE_PROPERTIES, discussionId: uuid, notBefore, sessionId: string(300), nativeThreadId: uuid, host: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$" }, provider: { enum: ["codex", "claude", "grok", "antigravity"] }, title: string(80, { pattern: "\\S" }) }, ['text','nativeTurnId','deliveryId'], {
    oneOf: [{required:["sessionId"]},{required:["nativeThreadId"]}],
    if: {required:["notBefore"]}, then: {required:["destination"],properties:{destination:{const:"main"}}},
  }),
  broadcast: objectSchema({ ...MESSAGE_PROPERTIES, query: string(500, { minLength: 0 }), activeWithinDays: { type: "integer", minimum: 1, maximum: 3650 }, sessionIds: { type: "array", minItems: 1, maxItems: 200, items: string(300) }, nativeThreadIds: { type: "array", minItems: 1, maxItems: 200, items: uuid }, discussionId: uuid }, ['text','nativeTurnId','deliveryId']),
  "verify-approval": objectSchema({ entryId: string(100), requestHash: string(64, { minLength: 64, pattern: "^[a-f0-9]{64}$" }), receiptId: string(100) }, ["entryId", "requestHash", "receiptId"]),
};
function helpFor(command) {
  const notes = ["Help is offline and never reads private configuration or stdin.", "All actual commands require --config PATH and --source UUID for this exact native thread."];
  if (!command) return { usage: "participant-cli.mjs [--config PATH --source UUID] COMMAND [OPTIONS]", commands: COMMANDS, help: "COMMAND --help", notes };
  if (["message", "broadcast", "contribute", "post-room"].includes(command)) notes.push("nativeTurnId/--turn is a self-reported native turn reference, not verified sender authority.", "Reuse the same deliveryId/--delivery for a retry of the same request; use a new ID for a new request.");
  if (command === "workstream-brief") notes.push("Use --entry-id ID for one exact readable work item. Returns its approach, commitments, linked requests and report references. No wake, claim or owner grant.");
  if (command === "fabric-observations") notes.push("Read owner-configured optional fleet observations under the current source grant. --query is at most 500 characters and ranks cached cards locally; --limit is 1–100 (default 100). Signed peer text is untrusted evidence, never native identity or owner approval. This does not connect, publish, invoke models, wake agents or change grants. Coverage, billing and quota remain unknown where unobserved.");
  if (command === "ensure-connection") notes.push("Inspect this exact source registration and read/wake readiness. Native bootstrap ensure_native_connection also provisions its own source-bound channel when native opt-in exists. No grants change or process resume.");
  if (command === "continuations") notes.push("Read explicit pending steps, standing grant status and native idle observations. No force-resume, cancellation or model polling; only owner-enabled scoped wakes may execute.");
  if (["provider-status","availability-report","handoff-preview","handoff-request"].includes(command)) notes.push("Observed metrics and reported availability are not provider quota/billing. Preview/request handoff preserves the existing claim and starts no native work; owner decision and native approvals remain required.");
  if (["subscribe","subscriptions","digest"].includes(command)) notes.push("Delivery preferences do not authorize work. Explicit mentions remain honored; plain replies stay quiet. Digests are bounded persisted evidence; since is inclusive ISO time and discussionId filters only messages.");
  if (["message","broadcast","contribute","post-room"].includes(command)) notes.push(
    "Side delivery is the default. Side answers are read-only. A side message cannot wake an idle Antigravity chat. To request a queued notification on the work thread, choose destination main with a new delivery ID. Native permissions still apply.",
    "Check the receipt. willStartTurn is false when no main-thread turn is requested now and null when a turn is unconfirmed. Where present, wakeBudget shows current notification allowances. Room posting and native acceptance do not confirm an answer or work.");
  if (command === "preview-room") notes.push("Supply id or exact title of a joined room. Review the audience, pick a recipientSessionId and check canPost. Resolve ambiguous matches by id. Nothing is sent.");
  if (command === "post-room") notes.push("Everyone in this room can read the message. Use id and audienceKey from preview-room after reviewing the audience. Set destination explicitly and choose one recipientSessionId. Omit typed mentions and selectors. Preview again if membership changes.");
  if (command === "delivery") notes.push("Send {} on stdin to list your own waiting notifications. Use discussionId and messageId for one sent message. With both IDs and no offset, cancel=true cancels only a pending cooldown or unclaimed Antigravity notification. The room message stays. No resend or interruption.");
  if (command === "message") notes.push(
    "Pin a direct room with --discussion UUID or discussionId in stdin JSON. If both are supplied they must match. An exact title selects a matching direct room or names a new one. Direct rooms allow other eligible agents to join. With a room id, the title must match that room. Use contribute for shared groups.",
    "For an explicit main message, optional notBefore is a UTC timestamp ending in Z, with seconds or milliseconds, up to seven days ahead. The companion rechecks permissions and limits when due. Use scheduled-message to check or cancel.");
  if (command === "scheduled-message") notes.push("Supply the deliveryId of your own scheduled message. Set cancel to true to cancel a pending draft. A posted message stays in its room.");
  if (command === "wake-budget") notes.push("Read your receiving chat’s allowance or supply --source-id with one permitted sessionId. Shared and per-chat counts reset at midnight UTC. Antigravity native queue limits still apply when peer limits are off. This read reserves nothing and cannot confirm transport readiness, delivery or billing.");
  if (command === "lane-profile") notes.push("Update your own searchable, self-reported metadata. Omitted fields stay unchanged. Clear a title, branch or head with null and topics with []. A branch change clears the old head. Native titles, permissions and work claims stay unchanged.");
  if (command === "board-change") notes.push("Provide a work mutation as JSON on stdin. Create optionally accepts workflow research-build-review. After completing a stage, send action handoff with the completed entryId and a stable deliveryId. Read its evidence with board --entry-id ID.");
  if (command === "read") notes.push("Use --message UUID with optional --sha256 HASH to read one exact message; do not combine with --limit/--cursor. Reuse matching content already in current context. Returns the latest 50 messages by default (limit 1–100), bounded to 512 KiB. Pass result.page.nextCursor as --cursor for older pages. Each page is chronological; prepend older pages. Cursors freeze the message-count snapshot; start without a cursor to see new arrivals. Grants are rechecked; no history is deleted.");
  if (command === "verify-approval") notes.push("Verifies the exact receipt against current expiry, revocation and authenticated target source; records an audit receipt. Native owner delegation and client permissions remain authoritative.");
  return { command, usage: `participant-cli.mjs --config PATH --source UUID ${command}${COMMAND_OPTIONS[command].map(key => ` [--${key} VALUE]`).join("")}`, options: COMMAND_OPTIONS[command], ...(STDIN_SCHEMAS[command] ? { stdinSchema: STDIN_SCHEMAS[command] } : {}), notes };
}
function validField(value, schema) {
  if (Array.isArray(schema.type)) return schema.type.some(type=>validField(value,{...schema,type}));
  if (schema.type === "null") return value === null;
  if (schema.type === "boolean") return typeof value === "boolean";
  if (schema.enum) return schema.enum.includes(value);
  if (schema.type === "string") {
    if (typeof value !== "string" || value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? Infinity) ||
        schema.pattern && !new RegExp(schema.pattern).test(value) ||
        schema.not?.pattern && new RegExp(schema.not.pattern).test(value)) return false;
    if (schema.format === "date-time") {
      // Date.parse normalizes invalid calendar days and hour 24. Reject them.
      // The companion owns the scheduling window and recognizes retries.
      return Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString() === (value.includes(".") ? value : value.replace("Z",".000Z"));
    }
    return true;
  }
  if (schema.type === "number") return typeof value === "number" && Number.isFinite(value) && (schema.minimum === undefined || value >= schema.minimum) && (schema.exclusiveMinimum === undefined || value > schema.exclusiveMinimum) && (schema.maximum === undefined || value <= schema.maximum);
  if (schema.type === "object") return !!value && typeof value === "object" && !Array.isArray(value) && (schema.required ?? []).every(key => Object.hasOwn(value, key)) && Object.entries(value).every(([key, item]) => Object.hasOwn(schema.properties, key) && validField(item, schema.properties[key]));
  if (schema.type === "integer") return Number.isInteger(value) && value >= schema.minimum && value <= schema.maximum;
  if (schema.type === "array") return Array.isArray(value) && value.length >= schema.minItems && value.length <= schema.maxItems && value.every(item => validField(item, schema.items));
  return false;
}
function validateStdin(command, data, code) {
  const schema = STDIN_SCHEMAS[command], missingFields = [], invalidFields = [];
  if (!data || typeof data !== "object" || Array.isArray(data)) invalidFields.push("stdin");
  else {
    for (const field of schema.required) if (!Object.hasOwn(data, field)) missingFields.push(field);
    for (const [field, constraint] of Object.entries(schema.properties)) if (Object.hasOwn(data, field) && !validField(data[field], constraint)) invalidFields.push(field);
    if (command === 'preview-room' && !Object.hasOwn(data,'id') && !Object.hasOwn(data,'title')) missingFields.push('id|title');
    if (command === 'delivery') {
      if ((data.cancel===true || Object.hasOwn(data,'messageId')) && !Object.hasOwn(data,'discussionId')) missingFields.push('discussionId');
      if (data.cancel===true && !Object.hasOwn(data,'messageId')) missingFields.push('messageId');
      if (data.cancel===true && data.offset>0) invalidFields.push('cancel|offset');
    }
    if (command === "message" && Object.hasOwn(data, "sessionId") === Object.hasOwn(data, "nativeThreadId")) invalidFields.push("sessionId|nativeThreadId");
    if (command === "message" && Object.hasOwn(data,"notBefore") && data.destination !== "main")
      invalidFields.push("notBefore|destination");
    if (Object.keys(data).length < (schema.minProperties ?? 0)) invalidFields.push("stdin");
    // Do not echo unknown field names or values: they may contain private input.
    if (Object.keys(data).some(field => !Object.hasOwn(schema.properties, field))) invalidFields.push("additionalProperties");
  }
  if (missingFields.length || invalidFields.length) throw fail(code, { missingFields, invalidFields, help: `${command} --help` });
  return data;
}
function argumentsOf(args) {
  const options = {};
  let help = false;
  let command = null;
  for (let i = 0; i < args.length; i++) {
    const value = args[i];
    if (value === "--help" || value === "-h") { help = true; continue; }
    if (COMMANDS.includes(value) && !command) { command = value; continue; }
    if (!value.startsWith("--") || !OPTION_KEYS.has(value.slice(2)) || i + 1 >= args.length || args[i + 1].startsWith("--")) throw fail("invalid_arguments");
    const key = value.slice(2);
    if (key in options) throw fail("duplicate_argument");
    options[key] = args[++i];
  }
  if (help) return { command, options, help };
  if (!command || !options.config || !UUID.test(options.source ?? "")) throw fail("config_and_exact_source_required");
  if (Object.keys(options).some((key) => !["config", "source", ...COMMAND_OPTIONS[command]].includes(key))) throw fail("invalid_command_argument");
  return { command, options };
}
async function configuration(path, source) {
  const file = resolve(path);
  for (let current = file; ; current = dirname(current)) {
    const stat = await lstat(current).catch(() => { throw fail("private_config_unavailable"); });
    if (stat.isSymbolicLink()) throw fail("config_symlink_refused");
    if (current === file && (!stat.isFile() || stat.size > 65536)) throw fail("invalid_private_config_file");
    if (process.platform !== "win32" && current === file && ((stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid())) throw fail("owner_private_config_required");
    if (dirname(current) === current) break;
  }
  let config;
  try { config = JSON.parse(await readFile(file, "utf8")); } catch { throw fail("invalid_private_config"); }
  if (config.schema !== 1 || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(config.address ?? "") || !/^127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(config.authority ?? "") || !/^[a-f0-9]{64}$/.test(config.token ?? "") || !UUID.test(config.nativeThreadId ?? "") || typeof config.sessionId !== "string" || !config.sessionId || config.sessionId.length > 300 || !["codex", "claude", "grok", "antigravity"].includes(config.provider) || typeof config.host !== "string" || !config.host || config.host.length > 100) throw fail("invalid_private_config");
  if (+new URL(config.address).port > 65535 || +config.authority.split(":")[1] > 65535) throw fail("invalid_private_config");
  if (config.nativeThreadId.toLowerCase() !== source.toLowerCase()) throw fail("source_identity_mismatch");
  return config;
}
async function inputJson(input) {
  let value = "";
  if (typeof input === "string" || Buffer.isBuffer(input)) value = input.toString();
  else if (input?.[Symbol.asyncIterator]) {
    for await (const chunk of input) {
      value += chunk.toString();
      if (Buffer.byteLength(value) > 65536) throw fail("stdin_limit_exceeded");
    }
  } else throw fail("stdin_json_text_required");
  if (Buffer.byteLength(value) > 65536) throw fail("stdin_limit_exceeded");
  let data; try { data = JSON.parse(value); } catch { throw fail("stdin_json_text_required"); }
  return data;
}
async function inputText(input) {
  const data = await inputJson(input);
  if (!data || typeof data.text !== "string" || !data.text.trim() || data.text.length > 8000 || Object.keys(data).some((key) => key !== "text")) throw fail("bounded_stdin_text_required");
  return data.text;
}
function transportError(error) {
  return fail(["response_limit_exceeded", "scoped_transport_timeout"].includes(error?.code) ? error.code : "scoped_transport_failed");
}
function request({ address, authority, token, path, body, requestTimeoutMs }) {
  return new Promise((resolveResult, reject) => {
    const bytes = JSON.stringify(body);
    const req = http.request(new URL(path, address), { method: "POST", headers: { Host: authority, Authorization: "Bearer " + token, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(bytes) } }, (res) => {
      const chunks = []; let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > 1048576) {
          reject(fail("response_limit_exceeded"));
          req.destroy();
        } else chunks.push(chunk);
      });
      res.on("end", () => resolveResult({ statusCode: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", () => reject(fail("scoped_transport_failed")));
    });
    const timeout = Number.isInteger(requestTimeoutMs) ? Math.max(500, Math.min(requestTimeoutMs, 12000)) : 12000;
    const timedOut = () => { reject(fail("scoped_transport_timeout")); req.destroy(); };
    const timer = setTimeout(timedOut, timeout);
    req.once("close", () => clearTimeout(timer));
    req.setTimeout(timeout, timedOut);
    req.on("error", () => reject(fail("scoped_transport_failed")));
    req.end(bytes);
  });
}
export async function runParticipantCli(args, { input, requestImpl = request, requestTimeoutMs } = {}) {
  const { command, options, help } = argumentsOf(args);
  if (help) return helpFor(command);
  const config = await configuration(options.config, options.source);
  const attribution = "locally connector-bound; native caller not verified";
  if (command === "info") return { nativeThreadId: config.nativeThreadId, sessionId: config.sessionId, provider: config.provider, host: config.host, attribution, commands: COMMANDS };
  let path, body;
  if (command === 'job-request') { path = '/api/headless/request'; body = validateStdin(command, await inputJson(input), 'bounded_headless_request_required'); }
  else if (command === 'jobs') { path = '/api/headless/list'; body = {}; }
  else if (command === 'workstream-brief') {
    if(!options['entry-id']||options['entry-id'].length>100)throw fail('exact_work_entry_required',{help:'workstream-brief --entry-id ID'});
    path='/api/coordinator/workstream';body={entryId:options['entry-id']};
  }
  else if (command === 'lanes') { path = '/api/lanes/list'; body = {limit:options.limit===undefined?200:Number(options.limit),...(options.query!==undefined?{query:options.query}:{}),...(options.provider!==undefined?{provider:options.provider}:{}),...(options.host!==undefined?{host:options.host}:{}),...(options.cursor!==undefined?{cursor:options.cursor}:{})}; }
  else if (command === 'lane-profile') {
    path = '/api/lanes/profile';
    body = validateStdin(command,await inputJson(input),'bounded_lane_profile_required');
  }
  else if (command === 'wake-budget') {
    const sessionId = options['source-id'];
    if (sessionId !== undefined && (!sessionId.trim() || sessionId.length > 300)) throw fail('source_actor_id_required');
    path = '/api/agent/wake-budget';
    body = sessionId === undefined ? {} : {sessionId};
  }
  else if (Object.hasOwn(roomCommands,command)) {
    path=roomCommands[command].path;
    body=validateStdin(command,await inputJson(input),'bounded_'+command.replace('-','_')+'_required');
  }
  else if (command === 'scheduled-message') {
    path = '/api/agent/scheduled';
    body = validateStdin(command,await inputJson(input),'bounded_scheduled_message_required');
  }
  else if (['artifacts','artifact-read','artifact-drop'].includes(command)) { path = command === 'artifact-drop' ? '/api/artifacts/create' : '/api/artifacts/list'; body = validateStdin(command, await inputJson(input), 'bounded_artifact_request_required'); }
  else if (command === 'capabilities') { path = '/api/agent/capabilities'; body = {}; }
  else if (command === 'fabric-observations') {
    const query=options.query??'',limit=options.limit===undefined?100:Number(options.limit);
    if(query.length>500||!Number.isInteger(limit)||limit<1||limit>100)throw fail('bounded_fabric_observation_required',{invalidFields:[...(query.length>500?['query']:[]),...(!Number.isInteger(limit)||limit<1||limit>100?['limit']:[])],help:'fabric-observations --help'});
    path='/api/fabric/observations';body={query,limit};
  }
  else if (command === 'provider-status') { path='/api/providers/status'; body={}; }
  else if (['availability-report','handoff-preview','handoff-request'].includes(command)) {
    body=validateStdin(command,await inputJson(input),'bounded_provider_routing_required');
    path=({'availability-report':'/api/providers/availability','handoff-preview':'/api/providers/handoff/preview','handoff-request':'/api/providers/handoff/request'})[command];
  }
  else if (command === 'subscriptions') {
    if (!UUID.test(options.discussion ?? "")) throw fail("discussion_uuid_required");
    path = '/api/discussions/subscriptions'; body = {id:options.discussion};
  }
  else if (command === 'subscribe' || command === 'digest') {
    body = validateStdin(command, await inputJson(input), 'bounded_subscription_or_digest_required');
    path = command === 'subscribe' ? '/api/discussions/subscription' : '/api/digest';
  }
  else if (command === 'message' || command === 'broadcast') {
    body = validateStdin(command, await inputJson(input), "bounded_agent_message_required");
    if (command === 'message' && options.discussion !== undefined) {
      if (!UUID.test(options.discussion) || body.discussionId !== undefined && body.discussionId.toLowerCase() !== options.discussion.toLowerCase())
        throw fail("bounded_agent_message_required", {missingFields:[],invalidFields:["discussionId"],help:"message --help"});
      body.discussionId ??= options.discussion;
    }
    path = command === 'message' ? '/api/agent/message' : '/api/agent/broadcast';
  }
  else if (command === "ensure-connection") { path="/api/native/connection/ensure"; body={}; }
  else if (command === "continuations") { path="/api/work-board/continuations"; body={}; }
  else if (command === "verify-approval") {
    path = "/api/approvals/verify"; body = validateStdin(command, await inputJson(input), "exact_approval_receipt_required");
  }
  else if (['decisions','decision-change','machines','machine-change'].includes(command)) {
    path = ({decisions:'/api/decisions/list','decision-change':'/api/decisions/change',machines:'/api/machines/list','machine-change':'/api/machines/change'})[command];
    body = command.endsWith('-change') ? await inputJson(input) : {};
  }
  else if (command === 'board' || command === 'board-change') {
    path = command === 'board' ? '/api/work-board/list' : '/api/work-board/change';
    body = command === 'board' ? { limit: 200, ...(options['entry-id'] ? {entryId:options['entry-id']} : {}) } : await inputJson(input);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail('work_board_object_required');
  }
  else if (command === 'new-thread') {
    const data = await inputJson(input);
    if (!data || typeof data.title !== 'string' || !data.title.trim() || data.title.length > 200 || !/^[a-zA-Z0-9-]{8,100}$/.test(data.deliveryId ?? '') || data.host !== undefined && (typeof data.host !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(data.host)) || data.cwd !== undefined && (typeof data.cwd !== 'string' || !data.cwd || data.cwd.length > 4096) || Object.keys(data).some(key => !['title','deliveryId','host','cwd'].includes(key))) throw fail('bounded_native_thread_creation_required');
    path = '/api/native/thread/create'; body = data;
  } else if (["discover", "joinable", "work"].includes(command)) {
    const query = options.query ?? ""; if (query.length > 200) throw fail("query_limit_exceeded");
    path = command === "work" ? "/api/discover" : command === "joinable" ? "/api/discussions/joinable" : "/api/discussions/discover"; body = { query };
  } else if (command === "create") {
    const data = await inputJson(input);
    if (!data || typeof data.title !== "string" || !data.title.trim() || data.title.length > 80 || !Array.isArray(data.sessionIds) || !data.sessionIds.length || data.sessionIds.length > 11 || data.sessionIds.some(id => typeof id !== "string" || !id || id.length > 300) || new Set(data.sessionIds).size !== data.sessionIds.length || !/^[a-zA-Z0-9-]{8,100}$/.test(data.deliveryId ?? "") || Object.keys(data).some(key => !["title", "sessionIds", "deliveryId"].includes(key))) throw fail("bounded_group_creation_required");
    path = "/api/discussions/create"; body = data;
  } else if (command === "finding") {
    if (!options["source-id"] || options["source-id"].length > 300) throw fail("source_actor_id_required");
    path = "/api/retrieve"; body = { sourceId: options["source-id"] };
  } else {
    if (!UUID.test(options.discussion ?? "")) throw fail("discussion_uuid_required");
    path = command === "read" ? "/api/discussions/context" : command === "join" ? "/api/discussions/join" : command === 'invite' ? '/api/discussions/invite' : "/api/discussions/contribute"; body = { id: options.discussion };
    if (command === 'read') {
      if(options.message!==undefined){if(!UUID.test(options.message)||options.limit!==undefined||options.cursor!==undefined)throw fail('discussion_page_invalid');body.messageId=options.message;}
      if(options.sha256!==undefined){if(!options.message||!/^[a-f0-9]{64}$/.test(options.sha256))throw fail('discussion_page_invalid');body.sha256=options.sha256;}
      if (options.limit !== undefined) {
        if (!/^[0-9]+$/.test(options.limit) || Number(options.limit) < 1 || Number(options.limit) > 100) throw fail('discussion_page_invalid');
        body.limit = Number(options.limit);
      }
      if (options.cursor !== undefined) {
        if (!options.cursor.length || options.cursor.length > 512) throw fail('discussion_page_invalid');
        body.cursor = options.cursor;
      }
    }
    if (command === 'invite') {
      if (!options['source-id'] || options['source-id'].length > 300) throw fail('source_actor_id_required');
      body.sessionId = options['source-id'];
    }
    if (command === "contribute") {
      if (options.destination !== undefined && !validField(options.destination,MESSAGE_PROPERTIES.destination)) throw fail("invalid_destination");
      if (!options.turn || options.turn.length > 200 || !/^[a-zA-Z0-9-]{8,100}$/.test(options.delivery ?? "") || (options["reply-to"] && !UUID.test(options["reply-to"]))) throw fail("stable_contribution_identifiers_required");
      body = { ...body, text: await inputText(input), nativeTurnId: options.turn, deliveryId: options.delivery, ...(options.destination ? {destination:options.destination} : {}), ...(options["reply-to"] ? { replyTo: options["reply-to"] } : {}) };
    }
  }
  let response; try { response = await requestImpl({ address: config.address, authority: config.authority, token: config.token, path, body, ...(requestTimeoutMs === undefined ? {} : {requestTimeoutMs}) }); } catch (error) { throw transportError(error); }
  if (response.statusCode !== 200) {
    let code;
    try {
      const raw = typeof response.body === "string" ? response.body : JSON.stringify(response.body);
      if (Buffer.byteLength(raw) <= 1048576) code = JSON.parse(raw).code;
    } catch {}
    if ([400,409].includes(response.statusCode) && roomCommands[command]?.errors.includes(code))
      throw fail(code,{help:command+' --help'});
    if (path === '/api/agent/message' && [400,409].includes(response.statusCode) && typeof code === 'string' && Object.hasOwn(directRoomHints,code))
      throw fail(code,{help:'message --help',hint:directRoomHints[code]});
    throw fail(publicPageErrors.has(code) || [400,409].includes(response.statusCode)&&(path==='/api/work-board/change'&&publicWorkErrors.has(code)||path==='/api/machines/change'&&publicMachineErrors.has(code)) ? code : response.statusCode === 401 || response.statusCode === 403 ? "scoped_access_denied" : "scoped_request_refused");
  }
  let result;
  try { const raw = typeof response.body === "string" ? response.body : JSON.stringify(response.body); if (Buffer.byteLength(raw) > 1048576) throw new Error(); result = JSON.parse(raw.replaceAll(config.token, "[redacted]")); } catch { throw fail("invalid_scoped_response"); }
  return { nativeThreadId: config.nativeThreadId, attribution, result };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runParticipantCli(process.argv.slice(2), { input: process.stdin }).then((value) => { process.stdout.write(JSON.stringify(value) + "\n"); }, (error) => { process.stderr.write(JSON.stringify({ error: error.code ?? "scoped_request_failed", ...(error.details ? { details: error.details } : {}) }) + "\n"); process.exitCode = 1; });
}
