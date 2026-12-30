import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync, existsSync,
  chmodSync, lstatSync, readdirSync, symlinkSync, utimesSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomUUID, randomBytes, generateKeyPairSync, verify } from 'node:crypto';
import { protectStateDirectory } from '../app/state-security.mjs';
import { runAntigravityHook, consumeAntigravityCall, recordAntigravityEnrollment, runAntigravityInbox } from '../app/antigravity-hook.mjs';

const hook = fileURLToPath(new URL('../app/antigravity-hook.mjs', import.meta.url));
const name = 'message_agent_thread';
const args = { text:'private test message', nested:{ z:2, a:[1,true,null] } };
const lazy = (Arguments=args) => ({ ServerName:'agentspaces-participant', ToolName:name, Arguments });
function setup(t) {
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'as-agy-hook-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  protectStateDirectory(dir);
  const configPath=join(dir,'device.json'), calls=join(dir,'calls');
  const exe=join(dir,process.platform==='win32'?'language_server.exe':'language_server');
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  writeFileSync(join(dir,'hook-key.pem'),privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  const device={provider:'antigravity', host:'fixture',schemaVersion:1,address:'http://127.0.0.1:1',authority:'127.0.0.1:1', token:randomBytes(32).toString('hex'), nativeExecutable:exe};
  writeFileSync(configPath,JSON.stringify(device),{mode:0o600});
  const event={hookEventName:'PreToolUse', cwd:dir, conversationId:randomUUID(), lastUserInput:'do not store',
    toolCall:{id:'call-fixture',name:'call_mcp_tool',args:lazy()}};
  const run=(e=event,options={})=>runAntigravityHook(e,{configPath,ancestors:()=>[exe],...options});
  const consume=(payload,tool=name)=>consumeAntigravityCall(configPath,tool,payload);
  return {dir,calls,configPath,device,exe,event,run,consume,publicKey};
}

test('lazy call binds one conversation and canonical arguments without saving content or changing permissions',t=>{
  const f=setup(t), reply=f.run();
  const { _agentSpacesCall:id }=reply.overwrite.Arguments;
  assert.match(id,/^[a-f0-9]{64}$/);
  assert.deepEqual(reply,{overwrite:{Arguments:{...args,_agentSpacesCall:id}}});
  const path=join(f.calls,id+'.json');
  const receipt=readFileSync(path,'utf8');
  assert.ok(!receipt.includes(args.text)&&!receipt.includes(f.device.token)&&!receipt.includes(f.event.lastUserInput));
  assert.ok(receipt.includes(f.event.toolCall.id));
  if(process.platform!=='win32') {
    assert.equal(lstatSync(path).mode&0o777,0o600);
    assert.equal(lstatSync(f.calls).mode&0o777,0o700);
  }
  const alteredOrder={nested:{a:[1,true,null],z:2},text:args.text,_agentSpacesCall:id};
  const {sourceProof:p,...bound}=f.consume(alteredOrder);
  assert.deepEqual(bound,{nativeThreadId:f.event.conversationId,cwd:f.dir,args});
  assert.equal(p.kind,'antigravity-hook');
  assert.match(p.nonce,/^[a-f0-9]{64}$/);
  const proofBytes=Buffer.from(JSON.stringify([p.kind,f.device.host,bound.nativeThreadId,bound.cwd,p.issuedAt,p.nonce]));
  assert.equal(verify(null,proofBytes,f.publicKey,Buffer.from(p.signature,'base64')),true);
  assert.throws(()=>f.consume(reply.overwrite.Arguments));
  assert.deepEqual(readdirSync(f.calls),[]);
});

test('eager and string argument forms work with either native spelling and no owner instruction',t=>{
  const f=setup(t);
  for(const server of ['agentspaces-participant','agentspaces_participant']){
    const reply=f.run({...f.event,toolCall:{name:'mcp_'+server+'_'+name,args,id:randomUUID()}});
    const id=reply.overwrite._agentSpacesCall;
    assert.deepEqual(reply,{overwrite:{_agentSpacesCall:id}});
    assert.deepEqual(f.consume({...args,_agentSpacesCall:id}).args,args);
  }
  const reply=f.run({...f.event,toolCall:{...f.event.toolCall,args:lazy(JSON.stringify(args))}});
  assert.deepEqual(f.consume(JSON.parse(reply.overwrite.Arguments)).args,args);
});

test('reject wrong tool, arguments, expired, tampered, malformed and replayed proofs',t=>{
  const f=setup(t);
  const mint=opts=>f.run(f.event,opts).overwrite.Arguments;
  const p=mint();
  assert.throws(()=>f.consume(p,'list_agent_lanes'));
  assert.throws(()=>f.consume(p));
  assert.throws(()=>f.consume({...mint(),nested:{z:2,a:[true,1,null]}}));
  assert.throws(()=>f.consume(mint({now:Date.now()-120000})));
  assert.throws(()=>f.consume(mint({now:Date.now()+120000})));
  const a=mint(),file=join(f.calls,a._agentSpacesCall+'.json');
  writeFileSync(file,readFileSync(file,'utf8').replace(f.event.conversationId,randomUUID()));
  assert.throws(()=>f.consume(a));
  assert.throws(()=>f.consume({...args,_agentSpacesCall:'../device'}));
  assert.equal(JSON.parse(readFileSync(f.configPath)).token,f.device.token);
});

test('unrelated calls and malformed, oversized or wrong-ancestry events fail quietly',t=>{
  const f=setup(t),e=f.event;
  for(const changes of [
    {hookEventName:'Stop'},{cwd:'relative'},{conversationId:'invalid'},
    {toolCall:{...e.toolCall,id:''}},{toolCall:{...e.toolCall,name:'run_command'}},
    {toolCall:{...e.toolCall,args:{...lazy(),ServerName:'agentspaces-desktop'}}},
    {toolCall:{...e.toolCall,args:lazy({_agentSpacesCall:'injected'})}},
    {toolCall:{...e.toolCall,args:lazy('[]')}}
  ]) assert.deepEqual(f.run({...e,...changes}),{});
  assert.deepEqual(f.run(e,{ancestors:()=>[join(f.dir,'other','language_server')]}),{});
  // Older clients deny a valid hook result without the explicit default.
  // Passing control onward must never mint a proof or auto-approve any call.
  const normal = ['linux','win32'].includes(process.platform) ? {decision:'allow'} : {};
  const other = {...e,toolCall:{...e.toolCall,args:{ServerName:'other'}}};
  for(const [input,expected] of [
    [JSON.stringify(e),normal], [JSON.stringify(other),normal],
    ['{{',{}], [JSON.stringify({...e,lastUserInput:'a'.repeat(600000)}),{}],
  ]){
    const result=execFileSync(process.execPath,[hook,'--config',f.configPath],{input,encoding:'utf8',timeout:15000});
    assert.deepEqual(JSON.parse(result),expected);
  }
  assert.equal(existsSync(f.calls),false);
});

test('private storage refuses links and broad access, cleans up only expired matching files',t=>{
  const f=setup(t), target=join(f.dir,'other');
  mkdirSync(target);
  symlinkSync(target,f.calls,process.platform==='win32'?'junction':'dir');
  assert.deepEqual(f.run(),{}); assert.deepEqual(readdirSync(target),[]);
  rmSync(f.calls);
  if(process.platform!=='win32'){
    chmodSync(f.configPath,0o644);
    assert.deepEqual(f.run(),{}); chmodSync(f.configPath,0o600);
  }
  const first=f.run().overwrite.Arguments, old=join(f.calls,first._agentSpacesCall+'.json');
  const other=join(f.calls,'unused.txt');
  writeFileSync(other,'preserve');
  utimesSync(old,1,1);utimesSync(other,1,1);
  const fresh=f.run().overwrite.Arguments;
  assert.equal(existsSync(old),false);
  assert.equal(readFileSync(other,'utf8'),'preserve');
  assert.equal(f.consume(fresh).nativeThreadId,f.event.conversationId);
});

test('concurrent consumers cannot claim the same proof twice',async t=>{
  const f=setup(t),payload=f.run().overwrite.Arguments;
  const code=`import {consumeAntigravityCall} from ${JSON.stringify(new URL('../app/antigravity-hook.mjs',import.meta.url).href)};
    try { consumeAntigravityCall(process.argv[1],process.argv[2],JSON.parse(process.argv[3]));console.log('claimed') }
    catch { console.log('refused') }`;
  const attempt=async()=>(await promisify(execFile)(process.execPath,['--input-type=module','-e',code,f.configPath,name,JSON.stringify(payload)],{timeout:20000})).stdout.trim();
  assert.deepEqual((await Promise.all([attempt(),attempt()])).sort(),['claimed','refused']);
});

test('optional inbox checks only an enrolled chat, once per minute, with scoped grants and deduplicated references',async t=>{
  const f=setup(t), now=Date.now();
  const event={hookEventName:'PreInvocation',conversationId:f.event.conversationId,cwd:f.dir};
  const participant={provider:'antigravity',host:'fixture',nativeThreadId:event.conversationId,token:randomBytes(32).toString('hex')};
  const ref={id:randomUUID(),messageId:randomUUID(),sha256:'b'.repeat(64)};
  const item={...ref,at:new Date(now+30000).toISOString(),preview:'private peer message',author:'do not disclose',addressed:true};
  const calls=[];
  const requestImpl=async (credentials,path,body)=>{
    calls.push({credentials,path,body});
    if(path==='/api/native/register')return {participantConfig:participant};
    return {items:[{...item,messageId:randomUUID(),exactFetch:true},item,item,{...item,messageId:'bad'}, {...item,messageId:randomUUID(),addressed:false}]};
  };
  const options={configPath:f.configPath,ancestors:()=>[f.exe],requestImpl};
  const run=(offset=4000)=>runAntigravityInbox(event,{...options,now:now+offset});
  assert.deepEqual(await run(),{}); assert.equal(calls.length,0);
  assert.equal(recordAntigravityEnrollment(f.configPath,event.conversationId),true);
  assert.deepEqual(await runAntigravityInbox({...event,conversationId:randomUUID()},options),{});
  assert.deepEqual(await runAntigravityInbox(event,{...options,ancestors:()=>['unrelated']}),{});
  assert.equal(calls.length,0);
  const results=await Promise.all([run(),run()]);
  assert.equal(results.filter(v=>v.injectSteps).length,1);
  const out=JSON.stringify(results);
  assert.equal(out.split(ref.messageId).length,2);
  assert(![participant.token,f.device.token,item.preview,item.author].some(s=>out.includes(s)));
  assert.equal(calls.length,2); assert.equal(calls[0].body.existingOnly,true);
  assert.equal(calls[0].body.nativeThreadId,event.conversationId);
  assert.equal(calls[0].credentials.requestTimeoutMs,1500);
  assert.equal(calls[1].credentials.token,participant.token);
  assert.equal(calls[1].path,'/api/native/grok/inbox');
  assert.equal(recordAntigravityEnrollment(f.configPath,event.conversationId),true);
  assert.deepEqual(await run(45000),{}); assert.equal(calls.length,2);
  assert.deepEqual(await run(68000),{}); assert.equal(calls.length,4);
  const state=readdirSync(f.dir).filter(name=>name.startsWith('inbox-')).map(name=>readFileSync(join(f.dir,name),'utf8')).join('');
  assert.ok(state.includes(ref.messageId));
  assert(![participant.token,f.device.token,item.preview,item.author].some(s=>state.includes(s)));
  participant.nativeThreadId=randomUUID();
  assert.deepEqual(await run(130000),{}); assert.equal(calls.length,5);
  assert.deepEqual(await run(131000),{}); assert.equal(calls.length,5);
});


test('hook pins exact executable ancestry, resists other tool arguments and refuses a rotated authority',t=>{
  const f=setup(t), e=f.event;
  const second=join(f.dir,process.platform==='win32'?'Antigravity.exe':'agy');
  const shell=process.platform==='win32'?'C:\\Windows\\System32\\cmd.exe':'/usr/bin/bash';
  writeFileSync(f.configPath,JSON.stringify({...f.device,nativeExecutables:[second]}));
  assert.deepEqual(f.run(e,{ancestors:()=>[process.execPath,f.exe]}),{});
  const other=f.run(e,{ancestors:()=>[shell,second]});
  assert.equal(f.consume(other.overwrite.Arguments).nativeThreadId,e.conversationId);
  const rotated=f.run(e).overwrite.Arguments;
  writeFileSync(f.configPath,JSON.stringify({...f.device,token:randomBytes(32).toString('hex')}));
  assert.throws(()=>f.consume(rotated));
  if(process.platform!=='win32'){
    chmodSync(join(f.dir,'hook-key.pem'),0o644);
    assert.deepEqual(f.run(e),{});
  }
});

test('Windows private files under normal or elevated creation refuse extra readers',
  {skip:process.platform!=='win32'}, t=>{
    const f=setup(t);
    // A fresh file can be owned by Administrators under an elevated runner.
    assert.ok(f.run().overwrite);
    const acl=(...args)=>execFileSync('icacls.exe',[f.configPath,...args],{stdio:'pipe'});
    acl('/grant','*S-1-1-0:R');
    assert.deepEqual(f.run(),{});
    acl('/remove:g','*S-1-1-0');
    assert.ok(f.run().overwrite);
  });

test('Antigravity eager calls tolerate a client-only summary without losing the actual request', t => {
  const f=setup(t);
  const run=()=>f.run({...f.event,toolCall:{
    name:'mcp_agentspaces-participant_'+name,id:randomUUID(),
    args:{...args,toolSummary:'Shown in the client only'},
  }}).overwrite;
  assert.deepEqual(f.consume({...args,...run()}).args,args);
  assert.deepEqual(f.consume({...args,toolSummary:'Shown in the client only',...run()}).args,args);
  assert.throws(()=>f.consume({...args,text:'changed',...run()}));
  assert.throws(()=>f.consume({...args,toolSummary:{text:'invalid'},...run()}));
});
