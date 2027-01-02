import test from "node:test";
import { realpathSync } from "node:fs";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, writeFile, chmod, symlink, copyFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runParticipantCli } from "../app/participant-cli.mjs";
const SOURCE = "00000000-0000-4000-8000-000000000001", GROUP = "00000000-0000-4000-8000-000000000002", TOKEN = "a".repeat(64);
async function setup(t, handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = ""; for await (const chunk of req) body += chunk;
    const item = { path: req.url, host: req.headers.host, auth: req.headers.authorization, body: JSON.parse(body) }; requests.push(item);
    const response = handler?.(item) ?? { status: 200, body: { fixture: true, text: "Synthetic scoped participant response" } };
    res.writeHead(response.status, { "Content-Type": "application/json" }); res.end(typeof response.body === "string" ? response.body : JSON.stringify(response.body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const root = await mkdtemp(join(realpathSync(tmpdir()), "as-participant-cli-")), path = join(root, "participant.json"), address = "http://127.0.0.1:" + server.address().port;
  const config = { schema: 1, address, authority: "127.0.0.1:43127", token: TOKEN, sessionId: "claude@remote:" + SOURCE, nativeThreadId: SOURCE, host: "remote", provider: "claude" };
  await writeFile(path, JSON.stringify(config), { mode: 0o600 });
  return { requests, path, root, config, args: (...args) => ["--config", path, "--source", SOURCE, ...args] };
}
test('offline delivery help explains wake limits, scheduling and the self-reported lane', async () => {
  const offline = {input:{[Symbol.asyncIterator](){assert.fail('unexpected stdin');}},requestImpl:()=>assert.fail('unexpected network')};
  const help = command=>runParticipantCli([command,'--help'],offline);
  const message = await help('message');
  assert.equal(message.stdinSchema.properties.notBefore.format,'date-time');
  assert.equal(message.stdinSchema.then.properties.destination.const,'main');
  assert.match(message.notes.join(' '),/notBefore.*UTC/);
  for (const command of ['message','broadcast','contribute']) {
    const notes = (await help(command)).notes.join(' ');
    assert.match(notes,/side.*idle Antigravity/i);
    assert.match(notes,/willStartTurn.*false.*null/);
    assert.match(notes,/wakeBudget/);
  }
  assert.equal((await help('broadcast')).stdinSchema.properties.notBefore,undefined);
  assert.deepEqual((await help('wake-budget')).options,['source-id']);
  assert.deepEqual((await help('scheduled-message')).stdinSchema.required,['deliveryId']);
  assert.equal((await help('lane-profile')).stdinSchema.minProperties,1);
});

test('participant CLI forwards only bounded wake budget queries and self-reported profile changes',async t=>{
  const {args,requests}=await setup(t);
  const sessionId='codex@local:'+GROUP;
  await runParticipantCli(args('wake-budget'));
  await runParticipantCli(args('wake-budget','--source-id',sessionId));
  for (const invalid of ['','  ','x'.repeat(301)])
    await assert.rejects(runParticipantCli(args('wake-budget','--source-id',invalid)), /source_actor_id_required/);
  const save = profile=>runParticipantCli(args('lane-profile'),{input:JSON.stringify(profile)});
  const profile={title:'Receiver',topics:['timing'],branch:'feature/quiet',head:'abCde12'};
  const clear={title:null,topics:[],branch:null,head:null};
  await save(profile);
  await save(clear);
  for (const invalid of [{},{sessionId,title:'Peer'},{title:'x'.repeat(161)},{title:'  '},{title:'x\ny'},
    {topics:['']},{topics:null},{topics:['x'.repeat(81)]},{topics:Array(13).fill('x')},
    {branch:'a'.repeat(201)},{head:'abcd123x'},{head:'12abcd'},{head:'b'.repeat(65)}])
    await assert.rejects(save(invalid),/bounded_lane_profile_required/);
  assert.deepEqual(requests.map(({path,body})=>[path,body]),[
    ['/api/agent/wake-budget',{}],['/api/agent/wake-budget',{sessionId}],
    ['/api/lanes/profile',profile],['/api/lanes/profile',clear],
  ]);
});

test('only explicit main messages accept UTC scheduling and only the original delivery ID can be checked or cancelled',async t=>{
  const {args,requests}=await setup(t);
  const json = (command,data)=>runParticipantCli(args(command),{input:JSON.stringify(data)});
  const deliveryId='schedule-001', payload={nativeThreadId:GROUP,deliveryId,nativeTurnId:'unreported',
    text:'Synthetic question',destination:'main',notBefore:'2030-02-01T13:00:00Z'};
  await json('message',payload);
  await json('message',{...payload,notBefore:'2030-02-01T13:00:00.100Z'});
  for(const invalid of [{destination:'side'},{destination:undefined},{notBefore:null},{notBefore:'2030-02-01'},
    {notBefore:'2030-02-31T00:00:00Z'},{notBefore:'2030-02-01T13:00:00'},{notBefore:'2030-02-01T24:00:00Z'}])
    await assert.rejects(json('message',{...payload,...invalid}),/bounded_agent_message_required/);
  await assert.rejects(json('broadcast',{...payload,nativeThreadId:undefined,query:'synthetic'}),/bounded_agent_message_required/);
  for(const invalid of [{},{deliveryId:'short'},{deliveryId,cancel:1},{deliveryId,sessionId:'another'}])
    await assert.rejects(json('scheduled-message',invalid),/bounded_scheduled_message_required/);
  await json('scheduled-message',{deliveryId});
  await json('scheduled-message',{deliveryId,cancel:true});
  assert.deepEqual(requests.map(({path,body})=>[path,body]),[
    ['/api/agent/message',payload],['/api/agent/message',{...payload,notBefore:'2030-02-01T13:00:00.100Z'}],
    ['/api/agent/scheduled',{deliveryId}],['/api/agent/scheduled',{deliveryId,cancel:true}],
  ]);
});

test('contribute accepts the advertised destination option only for side or main',async t=>{
  const {args,requests}=await setup(t);
  const contribute = destination=>runParticipantCli(args('contribute','--discussion',GROUP,'--turn','unreported',
    '--delivery','fixture-delivery-001','--destination',destination),{input:'{"text":"Fixture reply"}'});
  await contribute('main');
  await contribute('side');
  await assert.rejects(contribute('other'),/invalid_destination/);
  assert.deepEqual(requests.map(row=>row.body.destination),['main','side']);
});

test('fleet observations CLI documents bounds offline and forwards only bounded read arguments',async t=>{
 const help=await runParticipantCli(['fabric-observations','--help'],{input:{[Symbol.asyncIterator](){throw Error('Help must not read stdin');}}});
 assert.deepEqual(help.options,['query','limit']);assert.match(help.notes.join(' '),/1–100/);assert.match(help.notes.join(' '),/untrusted/);
 const {args,requests}=await setup(t);
 await runParticipantCli(args('fabric-observations'));
 await runParticipantCli(args('fabric-observations','--query','synthetic recipe','--limit','5'));
 assert.deepEqual(requests.map(row=>({path:row.path,body:row.body})),[
  {path:'/api/fabric/observations',body:{query:'',limit:100}},
  {path:'/api/fabric/observations',body:{query:'synthetic recipe',limit:5}}
 ]);
 for(const invalid of [['--limit','0'],['--limit','101'],['--limit','1.5'],['--query','x'.repeat(501)],['--discussion',GROUP]])await assert.rejects(runParticipantCli(args('fabric-observations',...invalid)));
 assert.equal(requests.length,2);
});
test("Participant CLI exact source check precedes all network access and local info omits secrets", async (t) => {
  const { args, requests } = await setup(t);
  const wrong = args("discover"); wrong[3] = GROUP;
  await assert.rejects(runParticipantCli(wrong), /source_identity_mismatch/);
  const info = await runParticipantCli(args("info"));
  assert.equal(info.nativeThreadId, SOURCE);
  assert.equal(info.attribution, "locally connector-bound; native caller not verified");
  assert(!JSON.stringify(info).includes(TOKEN)); assert.equal(requests.length, 0);
});
test("Participant CLI uses original Host over different-port alias and maps readonly commands", async (t) => {
  const { args, requests } = await setup(t);
  for (const command of [["discover", "--query", "Atlas"], ["read", "--discussion", GROUP], ["work", "--query", "retry"], ["finding", "--source-id", "codex@local:fixture-source"]]) {
    const result = await runParticipantCli(args(...command)); assert.equal(result.nativeThreadId, SOURCE); assert.equal(result.result.fixture, true);
  }
  assert.deepEqual(requests.map((r) => r.path), ["/api/discussions/discover", "/api/discussions/context", "/api/discover", "/api/retrieve"]);
  assert(requests.every((r) => r.host === "127.0.0.1:43127" && r.auth === "Bearer " + TOKEN));
  assert.deepEqual(requests[2].body, { query: "retry" });
  assert.deepEqual(requests[3].body, { sourceId: "codex@local:fixture-source" });
});
test('CLI exact message references preserve hashes and reject mixed pagination before network access',async t=>{
 const {args,requests}=await setup(t),hash='b'.repeat(64);
 await runParticipantCli(args('read','--discussion',GROUP,'--message',SOURCE,'--sha256',hash));assert.deepEqual(requests[0].body,{id:GROUP,messageId:SOURCE,sha256:hash});
 for(const options of [['--message',SOURCE,'--limit','1'],['--sha256',hash],['--message',SOURCE,'--sha256','invalid']])await assert.rejects(runParticipantCli(args('read','--discussion',GROUP,...options)),/discussion_page_invalid/);
 assert.equal(requests.length,1);
});
test("Contribution text arrives only through bounded stdin JSON and retains exact identifiers", async (t) => {
  const { args, requests } = await setup(t);
  const options = args("contribute", "--discussion", GROUP, "--turn", "self-reported-fixture-turn", "--delivery", "fixture-delivery-0001", "--reply-to", GROUP);
  const stream = (async function* () { yield '{"text":"Synthetic '; yield 'multiline\\nreply"}'; })();
  await runParticipantCli(options, { input: stream });
  assert.deepEqual(requests[0].body, { id: GROUP, text: "Synthetic multiline\nreply", nativeTurnId: "self-reported-fixture-turn", deliveryId: "fixture-delivery-0001", replyTo: GROUP });
  assert.equal(requests[0].path, "/api/discussions/contribute");
  await assert.rejects(runParticipantCli(options, { input: JSON.stringify({ text: "x".repeat(8001) }) }), /bounded_stdin_text_required/);
  await assert.rejects(runParticipantCli(options, { input: "x".repeat(65537) }), /stdin_limit_exceeded/);
  await assert.rejects(runParticipantCli([...options, "--text", "not-allowed"]), /invalid_arguments/);
  assert.equal(requests.length, 1);
});
test("Participant CLI discovers joinable rooms, joins itself and creates groups with bounded stdin", async t => {
  const { args, requests } = await setup(t);
  await runParticipantCli(args("joinable", "--query", "Atlas"));
  await runParticipantCli(args("join", "--discussion", GROUP));
  const body = { title: "Atlas peers", sessionIds: ["codex@local:" + GROUP], deliveryId: "fixture-create-room-0001" };
  await runParticipantCli(args("create"), { input: JSON.stringify(body) });
  assert.deepEqual(requests.map(r => r.path), ["/api/discussions/joinable", "/api/discussions/join", "/api/discussions/create"]);
  assert.deepEqual(requests[2].body, body);
  await assert.rejects(runParticipantCli(args("create"), { input: JSON.stringify({ ...body, selfRegistration: true }) }), /bounded_group_creation_required/);
  assert.equal(requests.length, 3);
});
test('Participant CLI exposes capabilities, source-bound invitations and empty native thread creation', async t => {
  const { args, requests } = await setup(t);
  await runParticipantCli(args('capabilities'));
  await runParticipantCli(args('invite', '--discussion', GROUP, '--source-id', 'codex@local:' + GROUP));
  const body = { title: 'New native work chat', deliveryId: 'cli-native-create-0001', host: 'remote', cwd: '/fictional/work' };
  await runParticipantCli(args('new-thread'), { input: JSON.stringify(body) });
  assert.deepEqual(requests.map(r => r.path), ['/api/agent/capabilities','/api/discussions/invite','/api/native/thread/create']);
  assert.deepEqual(requests[1].body, { id: GROUP, sessionId: 'codex@local:' + GROUP });
  assert.deepEqual(requests[2].body, body);
  await assert.rejects(runParticipantCli(args('new-thread'), { input: JSON.stringify({ ...body, approvalPolicy: 'never' }) }), /bounded_native_thread_creation_required/);
  assert.equal(requests.length, 3);
});
test('Participant CLI accepts an issued Antigravity connector and explicit target provider', async t => {
  const { args, requests, path, config } = await setup(t);
  const body = {provider:"antigravity", nativeThreadId:GROUP, nativeTurnId:"unreported",
    deliveryId:"fixture-send-antigravity", text:"Please review."};
  await runParticipantCli(args("message"), {input:JSON.stringify(body)});
  assert.deepEqual(requests[0].body, body);
  await writeFile(path, JSON.stringify({...config,provider:"antigravity",sessionId:"antigravity@remote:"+SOURCE}));
  await runParticipantCli(args("lanes","--provider","antigravity"));
  assert.equal(requests[1].body.provider, "antigravity");
});

test('Participant CLI sends exact peer messages and bounded topic/date broadcasts', async t => {
  const { args, requests } = await setup(t);
  const common = { text: 'Please share your findings.', nativeTurnId: 'synthetic-turn', deliveryId: 'cli-message-0001' };
  await runParticipantCli(args('message'), { input: JSON.stringify({ ...common, nativeThreadId: GROUP }) });
  await runParticipantCli(args('broadcast'), { input: JSON.stringify({ ...common, deliveryId: 'cli-broadcast-0001', query: 'chillit recipe', activeWithinDays: 30 }) });
  assert.deepEqual(requests.map(r => r.path), ['/api/agent/message', '/api/agent/broadcast']);
  assert.equal(requests[1].body.activeWithinDays, 30);
  await assert.rejects(runParticipantCli(args('message'), { input: JSON.stringify({ ...common, nativeThreadId: GROUP, sessionId: 'other' }) }), /bounded_agent_message_required/);
  await assert.rejects(runParticipantCli(args('broadcast'), { input: JSON.stringify({ ...common, activeWithinDays: 0 }) }), /bounded_agent_message_required/);
  await assert.rejects(runParticipantCli(args('broadcast'), { input: JSON.stringify({ ...common, model: 'override' }) }), /bounded_agent_message_required/);
  assert.equal(requests.length, 2);
});
test("Revocation and server diagnostics never expose credentials; successful echo redacts capability", async (t) => {
  let status = 401;
  const { args } = await setup(t, () => ({ status, body: { secret: TOKEN, privateDiagnostic: "Should never appear in CLI error" } }));
  for (status of [401, 403]) await assert.rejects(runParticipantCli(args("discover")), (error) => error.code === "scoped_access_denied" && !error.message.includes(TOKEN) && !error.message.includes("Diagnostic"));
  status = 200;
  assert.equal((await runParticipantCli(args("discover"))).result.secret, "[redacted]");
});
test("Private configuration validation refuses external authority and symbolic-link file", async (t) => {
  const { args, path, root, config, requests } = await setup(t);
  await writeFile(path, JSON.stringify({ ...config, authority: "example.invalid:43127" }));
  await assert.rejects(runParticipantCli(args("info")), /invalid_private_config/);
  await writeFile(path, JSON.stringify(config));
  if (process.platform !== "win32") {
    await chmod(path, 0o644);
    await assert.rejects(runParticipantCli(args("info")), /owner_private_config_required/);
    await chmod(path, 0o600);
    const linked = join(root, "linked.json"); await symlink(path, linked);
    const linkedArgs = args("info"); linkedArgs[1] = linked;
    await assert.rejects(runParticipantCli(linkedArgs), /config_symlink_refused/);
  }
  assert.equal(requests.length, 0);
});
test("Oversized response and malformed command reject without printing raw contents", async (t) => {
  const { args } = await setup(t);
  await assert.rejects(runParticipantCli(args("discover"), { requestImpl: async () => ({ statusCode: 200, body: "x".repeat(1048577) }) }), /invalid_scoped_response/);
  await assert.rejects(runParticipantCli(args("read", "--discussion", "not-a-uuid")), /discussion_uuid_required/);
  await assert.rejects(runParticipantCli(args("discover", "--query", "x".repeat(201))), /query_limit_exceeded/);
});
test("Self-contained CLI executes from a copied hash filename without repo dependencies", async (t) => {
  const { args, root, requests } = await setup(t);
  const script = join(root, "participant-cli-abcdef123456.mjs");
  await copyFile(new URL("../app/participant-cli.mjs", import.meta.url), script);
  const result = await promisify(execFile)(process.execPath, [script, ...args("info")]);
  assert.equal(JSON.parse(result.stdout).nativeThreadId, SOURCE);
  assert.equal(result.stderr, ""); assert(!result.stdout.includes(TOKEN));
  assert.equal(requests.length, 0);
});
test("Real HTTP response over byte bound is rejected", async (t) => {
  const { args } = await setup(t, () => ({ status: 200, body: JSON.stringify({ text: "x".repeat(1048577) }) }));
  await assert.rejects(runParticipantCli(args("discover")), /response_limit_exceeded/);
});

test('decision and machine CLI commands keep source binding and route bounded JSON',async t=>{
 const f=await setup(t);
 for(const command of ['decisions','machines','continuations'])await runParticipantCli(f.args(command));
 for(const command of ['decision-change','machine-change'])await runParticipantCli(f.args(command),{input:JSON.stringify({action:command==='decision-change'?'decision_withdraw':'machine_cancel',entryId:'synthetic',deliveryId:'synthetic-operation-001',rationale:'Reason',summary:'Reason'})});
 assert.deepEqual(f.requests.map(r=>r.path),['/api/decisions/list','/api/machines/list','/api/work-board/continuations','/api/decisions/change','/api/machines/change']);
 assert(f.requests.every(r=>r.auth==='Bearer '+TOKEN&&r.host==='127.0.0.1:43127'));
});

test('Linux machine runner uses exact participant identity and SSH bridge authority end to end',{skip:process.platform!=='linux'},async t=>{
 let admission;
 const f=await setup(t,r=>({status:200,body:r.body.action==='machine_request'?{entryId:'synthetic-request'}:r.body.action==='machine_acquire'?admission:r.body.action==='machine_release'?{status:'released'}:{requests:[{entryId:'synthetic-request',state:'reserved',admission}]}}));
 admission={entryId:'synthetic-request',actor:SOURCE,slotIds:['slot'],status:'reserved',host:'remote',lockPaths:[join(f.root,'machine.lock')],gateCommand:[],minutes:1,deadline:Date.now()+5000};
 await promisify(execFile)('python3',[resolveRunner(),'--config',f.path,'--source',SOURCE,'--machine','synthetic-machine','--title','Synthetic smoke','--minutes','1','--','python3','-c','pass'],{timeout:12000,env:{...process.env,HOME:f.root}});
 assert.deepEqual(f.requests.map(r=>r.body.action),['machine_request','machine_acquire',undefined,'machine_release']);
 assert.equal(f.requests[2].path,'/api/machines/list');
 assert.deepEqual(f.requests[2].body,{entryId:'synthetic-request'});
 assert(f.requests.every(r=>r.host==='127.0.0.1:43127'&&r.auth==='Bearer '+TOKEN));
});
function resolveRunner(){return new URL('../scripts/machine-run.py',import.meta.url).pathname;}

test('CLI help is available offline without configuration, source, stdin or network', async () => {
  const noNetwork = async () => { throw new Error('Help must never access network'); };
  const index = await runParticipantCli(['--help'], { requestImpl: noNetwork });
  assert(index.commands.includes('message')); assert(index.commands.includes('board'));
  for (const args of [['message', '--help'], ['--help', 'message'], ['--config', '/not/read', '--source', 'invalid', 'message', '--help']]) {
    const help = await runParticipantCli(args, { requestImpl: noNetwork });
    assert.equal(help.command, 'message');
    assert.deepEqual(help.stdinSchema.required, ['text', 'nativeTurnId', 'deliveryId']);
    assert.equal(help.stdinSchema.properties.deliveryId.pattern, '^[a-zA-Z0-9-]{8,100}$');
    assert.equal(help.stdinSchema.additionalProperties, false);
    assert.equal(help.stdinSchema.oneOf.length, 2);
    assert.match(help.notes.join(' '), /self-reported/);
  }
  const broadcast = await runParticipantCli(['broadcast', '--help']);
  assert.equal(broadcast.stdinSchema.properties.activeWithinDays.maximum, 3650);
  await assert.rejects(runParticipantCli(['message', '--unknown', '--help']), /invalid_arguments/);
});

test('Message validation identifies missing and invalid fields without echoing input or sending requests', async t => {
  const f = await setup(t);
  await assert.rejects(runParticipantCli(f.args('message'), { input: JSON.stringify({ text: 'Private content', nativeThreadId: GROUP }) }), error => {
    assert.equal(error.code, 'bounded_agent_message_required');
    assert.deepEqual(error.details.missingFields, ['nativeTurnId', 'deliveryId']);
    assert.equal(error.details.help, 'message --help');
    assert(!JSON.stringify(error).includes('Private content')); return true;
  });
  await assert.rejects(runParticipantCli(f.args('broadcast'), { input: JSON.stringify({ text: 'Private content', nativeTurnId: 'turn', deliveryId: 'x', activeWithinDays: 0, 'Private-key-name': true }) }), error => {
    assert.deepEqual(error.details.invalidFields, ['deliveryId', 'activeWithinDays', 'additionalProperties']);
    assert(!JSON.stringify(error).includes('Private')); return true;
  });
  await assert.rejects(runParticipantCli(f.args('message'), { input: JSON.stringify({ text: 'Hi', nativeTurnId: 'turn', deliveryId: 'valid-message-001' }) }), error => {
    assert.deepEqual(error.details.invalidFields, ['sessionId|nativeThreadId']); return true;
  });
  assert.equal(f.requests.length, 0);
});

test('Executable copied CLI prints command schema and safe structured errors', async t => {
  const f = await setup(t), script = join(f.root, 'copied-participant-cli.mjs');
  await copyFile(new URL('../app/participant-cli.mjs', import.meta.url), script);
  const help = await promisify(execFile)(process.execPath, [script, 'message', '--help']);
  assert.equal(JSON.parse(help.stdout).stdinSchema.properties.text.maxLength, 8000);
  const result = await new Promise(resolve => {
    const child = execFile(process.execPath, [script, ...f.args('message')], (error, stdout, stderr) => resolve({ error, stdout, stderr }));
    child.stdin.end(JSON.stringify({ text: 'Private message', nativeThreadId: GROUP }));
  });
  assert.equal(result.error.code, 1);
  const diagnostic = JSON.parse(result.stderr);
  assert.deepEqual(diagnostic.details.missingFields, ['nativeTurnId', 'deliveryId']);
  assert(!result.stderr.includes('Private message')); assert.equal(result.stdout, '');
});

test('CLI verifies exact owner approval receipts without widening participant authority', async t => {
  const f = await setup(t), body = { entryId: 'decision-1', requestHash: 'b'.repeat(64), receiptId: 'receipt-1' };
  await runParticipantCli(f.args('verify-approval'), { input: JSON.stringify(body) });
  assert.equal(f.requests[0].path, '/api/approvals/verify'); assert.deepEqual(f.requests[0].body, body);
  for (const invalid of [{ ...body, receiptId: '' }, { ...body, requestHash: 'wrong' }, { ...body, owner: true }]) {
    await assert.rejects(runParticipantCli(f.args('verify-approval'), { input: JSON.stringify(invalid) }), /exact_approval_receipt_required/);
  }
  assert.equal(f.requests.length, 1);
  const help = await runParticipantCli(['verify-approval', '--help']);
  assert.deepEqual(help.stdinSchema.required, ['entryId', 'requestHash', 'receiptId']);
});

test('artifact CLI schemas and scoped routes carry report text without filesystem paths',async t=>{
 const f=await setup(t);
 const help=await runParticipantCli(['artifact-drop','--help']);assert.ok(help.stdinSchema.properties.previousEntryId);assert.equal(f.requests.length,0);
 const input={deliveryId:'artifact-cli-upload',workEntryId:'work-entry',name:'report.md',text:'Synthetic report'};
 await runParticipantCli(f.args('artifact-drop'),{input:JSON.stringify(input)});
 await runParticipantCli(f.args('artifact-read'),{input:JSON.stringify({entryId:'artifact-entry'})});
 await runParticipantCli(f.args('artifacts'),{input:'{}'});await runParticipantCli(f.args('lanes'));
 assert.deepEqual(f.requests.map(row=>row.path),['/api/artifacts/create','/api/artifacts/list','/api/artifacts/list','/api/lanes/list']);assert.deepEqual(f.requests[0].body,input);
 await assert.rejects(runParticipantCli(f.args('artifact-drop'),{input:JSON.stringify({...input,path:'/tmp/not-allowed'})}),/bounded_artifact_request_required/);
});
test('Topic subscriptions and digest expose offline schemas and preserve scoped route arguments',async t=>{
  const {args,requests}=await setup(t);
  const subscription={id:GROUP,mode:'wake',topics:['chillit recipe']};
  assert.equal((await runParticipantCli(['subscribe','--help'])).stdinSchema.properties.mode.enum[0],'wake');
  await runParticipantCli(args('subscribe'),{input:JSON.stringify(subscription)});
  await runParticipantCli(args('subscriptions','--discussion',GROUP));
  await runParticipantCli(args('digest'),{input:JSON.stringify({query:'recipe',limit:20,since:'2026-10-10T00:00:00Z'})});
  assert.deepEqual(requests.map(row=>row.path),['/api/discussions/subscription','/api/discussions/subscriptions','/api/digest']);
  assert.deepEqual(requests[0].body,subscription);
  await assert.rejects(runParticipantCli(args('subscribe'),{input:JSON.stringify({...subscription,sessionId:'a-peer'})}),/bounded_subscription/);
  await assert.rejects(runParticipantCli(args('digest'),{input:JSON.stringify({limit:201})}),/bounded_subscription/);
  assert.equal(requests.length,3);
});

test('Provider status and exact handoff CLI requests preserve scope and reject owner impersonation',async t=>{
 const {args,requests}=await setup(t),input={workEntryId:'synthetic-work',workHash:'a'.repeat(64),worktreeId:'worktree:synthetic',targetSessionId:'claude@local:'+GROUP};
 await runParticipantCli(args('provider-status'));
 await runParticipantCli(args('availability-report'),{input:JSON.stringify({nativeRequestId:'synthetic-receipt',minutes:5})});
 await runParticipantCli(args('handoff-preview'),{input:JSON.stringify(input)});
 await runParticipantCli(args('handoff-request'),{input:JSON.stringify({...input,proposalHash:'b'.repeat(64),deliveryId:'handoff-cli-001'})});
 assert.deepEqual(requests.map(row=>row.path),['/api/providers/status','/api/providers/availability','/api/providers/handoff/preview','/api/providers/handoff/request']);
 await assert.rejects(runParticipantCli(args('availability-report'),{input:JSON.stringify({provider:'claude',state:'available'})}),/bounded_provider/);
 assert.equal((await runParticipantCli(['handoff-request','--help'])).stdinSchema.required.includes('proposalHash'),true);
 assert.equal(requests.length,4);
});

test('Headless CLI validates nested budget numbers and rejects nested extra fields before dispatch',async t=>{
  const {args,requests}=await setup(t);
  const body={deliveryId:'headless-cli-valid-001',provider:'codex',host:'local',cwd:'/fictional/project',workEntryId:'synthetic-work',briefText:'Run a fixture only',budget:{observationMs:1000,maxTurns:1,maxCostUsd:0.5}};
  await runParticipantCli(args('job-request'),{input:JSON.stringify(body)});
  assert.equal(requests[0].path,'/api/headless/request');assert.deepEqual(requests[0].body,body);
  for(const budget of [{...body.budget,maxCostUsd:0},{...body.budget,maxCostUsd:51},{...body.budget,maxCostUsd:'1'},{...body.budget,maxCostUsd:null},{...body.budget,observationMs:999},{...body.budget,maxTurns:1.5},{...body.budget,permissionOverride:true},{maxTurns:1,maxCostUsd:1},null,[]]){
    await assert.rejects(runParticipantCli(args('job-request'),{input:JSON.stringify({...body,budget})}),error=>error.code==='bounded_headless_request_required'&&error.details.invalidFields.includes('budget'));
  }
  assert.equal(requests.length,1);
});

test('Room read forwards bounded pagination without fetching extra pages automatically',async t=>{
  const {args,requests}=await setup(t);
  await runParticipantCli(args('read','--discussion',GROUP,'--limit','12','--cursor','opaque-fixture-cursor'));
  assert.deepEqual(requests[0].body,{id:GROUP,limit:12,cursor:'opaque-fixture-cursor'});
  for(const limit of ['0','101','1.5','NaN','-1']) await assert.rejects(runParticipantCli(args('read','--discussion',GROUP,'--limit',limit)),/discussion_page_invalid/);
  assert.equal(requests.length,1);
  const help=await runParticipantCli(['read','--help']);
  assert(help.options.includes('cursor'));assert(help.options.includes('limit'));
  assert.match(help.notes.join(' '),/nextCursor/);
});
test('lane CLI forwards search and cursor without reading the entire catalog',async t=>{
 const f=await setup(t);await runParticipantCli(f.args('lanes','--query','sensor trust','--provider','codex','--host','remote','--limit','20','--cursor','opaque-next-page'));
 assert.equal(f.requests[0].path,'/api/lanes/list');assert.deepEqual(f.requests[0].body,{query:'sensor trust',provider:'codex',host:'remote',limit:20,cursor:'opaque-next-page'});
});

test('work-board CLI returns typed ownership failures and still masks unknown diagnostics',async t=>{
 let code='work_paths_conflict',status=400;const f=await setup(t,()=>({status,body:{code,error:'private internal detail'}}));
 const body=JSON.stringify({action:'claim',entryId:GROUP,deliveryId:'work-error-cli-0001'});
 await assert.rejects(runParticipantCli(f.args('board-change'),{input:body}),{code:'work_paths_conflict'});
 code='work_claim_expired';await assert.rejects(runParticipantCli(f.args('board-change'),{input:body}),{code:'work_claim_expired'});
 status=401;await assert.rejects(runParticipantCli(f.args('board-change'),{input:body}),{code:'scoped_access_denied'});status=400;
 code='private_secret';await assert.rejects(runParticipantCli(f.args('board-change'),{input:body}),{code:'scoped_request_refused'});
});

test('machine CLI distinguishes missing setup from access denial',async t=>{
 let status=400,code='machine_configuration_required';const f=await setup(t,()=>({status,body:{code,error:'private host details'}}));
 const input=JSON.stringify({action:'machine_request',machineId:'example-host',title:'Check',deliveryId:'machine-cli-0001'});
 await assert.rejects(runParticipantCli(f.args('machine-change'),{input}),{code});
 status=403;await assert.rejects(runParticipantCli(f.args('machine-change'),{input}),{code:'scoped_access_denied'});status=400;
 code='private_unknown';await assert.rejects(runParticipantCli(f.args('machine-change'),{input}),{code:'scoped_request_refused'});
});

test('workstream brief uses the issued source, exact entry and a read-only route',async t=>{
  const {args,requests}=await setup(t);
  const help=await runParticipantCli(['workstream-brief','--help']);assert.deepEqual(help.options,['entry-id']);
  await runParticipantCli(args('workstream-brief','--entry-id','fixture-item'));
  assert.equal(requests.at(-1).path,'/api/coordinator/workstream');assert.deepEqual(requests.at(-1).body,{entryId:'fixture-item'});
  assert.equal(requests.at(-1).auth,'Bearer '+TOKEN);
});

test('message CLI pins a direct room from --discussion or stdin and rejects conflicting or invalid selectors before sending',async t=>{
  const help=await runParticipantCli(['message','--help']);
  assert.ok(help.options.includes('discussion'));
  assert.match(help.notes.join(' '),/exact title/i);
  assert.ok(help.stdinSchema.properties.discussionId.pattern);
  const {args,requests}=await setup(t);
  const post=(fields,...flags)=>runParticipantCli(args('message',...flags),{input:JSON.stringify(fields)});
  const base={sessionId:'codex@local:'+SOURCE,nativeTurnId:'turn',deliveryId:'fixture-message-024',text:'Request',title:'Earlier design'};
  const scheduled={...base,discussionId:GROUP,notBefore:'2030-02-01T13:00:00Z',destination:'main'};
  await post(base,'--discussion',GROUP);
  await post(scheduled);
  await post(scheduled,'--discussion',GROUP);
  assert.deepEqual(requests.map(r=>r.body),[{...base,discussionId:GROUP},scheduled,scheduled]);
  for (const [fields,...flags] of [
    [base,'--discussion','bad'],[base,'--discussion',''],[{...base,discussionId:'bad'},'--discussion',GROUP],
    [{...base,discussionId:null}], [scheduled,'--discussion',SOURCE], [{...base,id:GROUP}],
  ]) await assert.rejects(post(fields,...flags),/bounded_agent_message_required/);
  assert.equal(requests.length,3);
});
test('participant CLI keeps room hints scoped to direct sends and never forwards private diagnostics',async t=>{
  let code,status=400;
  const {args}=await setup(t,()=>({status,body:{code,error:'private diagnostic'}}));
  const send=()=>runParticipantCli(args('message'),{input:JSON.stringify({nativeThreadId:GROUP,nativeTurnId:'turn',deliveryId:'fixture-message-025',text:'Request'})});
  for (code of ['peer_discussion_ambiguous','peer_discussion_requires_contribution','peer_discussion_no_longer_eligible']) {
    await assert.rejects(send(),error=>{
      assert.equal(error.code,code);
      assert.equal(error.details.help,'message --help');
      assert.doesNotMatch(JSON.stringify(error),/private diagnostic/);
      return true;
    });
  }
  await assert.rejects(runParticipantCli(args('discover')),{code:'scoped_request_refused'});
  status=403;
  await assert.rejects(send(),{code:'scoped_access_denied'});
});

test('preview-room, post-room and delivery require explicit selections, check their bounds and forward exact requests',async t=>{
  const {args,requests}=await setup(t);
  const run=(command,data)=>runParticipantCli(args(command),{input:JSON.stringify(data)});
  const recipientSessionId='codex@local:'+SOURCE,preview={title:'Fixture room',recipientSessionId,limit:20,offset:0};
  const post={id:GROUP,audienceKey:'f'.repeat(64),recipientSessionId,destination:'main',text:'Ask demo@example.org',nativeTurnId:'unreported',deliveryId:'fixture-room-111'};
  const exact={discussionId:GROUP,messageId:SOURCE};
  for (const [name,path,body] of [
    ['preview-room','/api/discussions/preview-route',preview],
    ['preview-room','/api/discussions/preview-route',{id:GROUP}],
    ['post-room','/api/discussions/post-confirmed',post],
    ['post-room','/api/discussions/post-confirmed',{...post,replyTo:SOURCE,destination:'side'}],
    ['delivery','/api/agent/delivery',{}],
    ['delivery','/api/agent/delivery',{discussionId:GROUP,limit:50,offset:1}],
    ['delivery','/api/agent/delivery',{...exact,cancel:true}],
  ]) {
    const help=await runParticipantCli([name,'--help']);
    assert.equal(help.stdinSchema.additionalProperties,false);
    await run(name,body);
    const observed=requests.pop();
    assert.equal(observed.path,path);
    assert.deepEqual(observed.body,body);
  }
  for(const [name,invalid] of [
    ['preview-room',[{}, {title:' '},{title:'x'.repeat(81)},{id:'bad'},{...preview,limit:21},{...preview,offset:-1},{...preview,recipientSessionId:' bad'}]],
    ['post-room',[{destination:undefined},{audienceKey:'F'.repeat(64)},{text:'Notify @all'},{text:'@topic(abc)'},{nativeTurnId:' '},{recipientSessionId:'bad '},{sessionId:'foo'},{replyTo:null}].map(v=>({...post,...v}))],
    ['delivery',[{cancel:true},{discussionId:GROUP,cancel:true},{...exact,cancel:true,offset:1},{messageId:SOURCE},{limit:51},{offset:-1},{...exact,cancel:'true'},{all:true}]],
  ]) for(const body of invalid)await assert.rejects(run(name,body),e=>e.details.help===name+' --help');
  assert.deepEqual(requests,[]);
});

test('room CLI filters server errors and points to safe next steps',async t=>{
  let status=400,code;
  const {args}=await setup(t,()=>({status,body:{code,error:'private diagnostic'}}));
  const call=(name,fields)=>runParticipantCli(args(name),{input:JSON.stringify(fields)});
  for (const [name,fields,refusal] of [
    ['preview-room',{id:GROUP},'room_route_unavailable'],
    ['post-room',{id:GROUP,recipientSessionId:'peer',audienceKey:'f'.repeat(64),text:'Ask',destination:'main',deliveryId:'fixture-room-222',nativeTurnId:'turn'},'room_route_audience_changed'],
    ['delivery',{discussionId:GROUP,messageId:SOURCE,cancel:true},'delivery_not_cancellable'],
  ]) {
    code=refusal;
    await assert.rejects(call(name,fields),e=>e.code===refusal&&e.details.help===name+' --help'&&!JSON.stringify(e).includes('private diagnostic'));
    status=403;
    await assert.rejects(call(name,fields),{code:'scoped_access_denied'});
    status=400;
  }
});
