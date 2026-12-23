import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomUUID,randomBytes} from 'node:crypto';
import {mkdirSync,writeFileSync,readFileSync,chmodSync,rmSync,statSync,symlinkSync,
  mkdtempSync,realpathSync,renameSync,linkSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {runAntigravityHook,consumeAntigravityCall,runAntigravityInbox,
  recordAntigravityEnrollment} from '../app/antigravity-hook.mjs';
import {antigravityBinaries} from '../app/antigravity-local-setup.mjs';

const linux={skip:process.platform!=='linux'||!['arm64','x64'].includes(process.arch)};
function setup(t){
  const home=mkdtempSync(join(realpathSync(tmpdir()),'as-hub-test-'));
  const oldHome=process.env.HOME;
  process.env.HOME=home;
  t.after(()=>{if(oldHome===undefined)delete process.env.HOME;else process.env.HOME=oldHome;
    rmSync(home,{recursive:true,force:true});});
  const base=join(home,'.antigravity-hub-server','bin');
  function binary(v){
    const path=join(base,v+'-'+process.arch,'language_server');
    mkdirSync(dirname(path),{mode:0o700,recursive:true});
    writeFileSync(path,'inert sample',{mode:0o755});
    return path;
  }
  const old=binary('2.9.9'),current=binary('2.10.0');
  const launcher=join(home,'.gemini','antigravity','bin','agentapi');
  mkdirSync(dirname(launcher),{mode:0o700,recursive:true});
  const select=path=>writeFileSync(launcher,'#!/bin/sh\nexec "'+path+'" agentapi "$@"\n',{mode:0o755});
  select(current);
  const configPath=join(home,'device.json');
  const device={schemaVersion:1,provider:'antigravity',host:'fixture',address:'http://127.0.0.1:1',authority:'127.0.0.1:1',nativeExecutable:join(home,'agy'),
    nativeExecutables:[old],token:randomBytes(32).toString('hex')};
  const configure=pins=>writeFileSync(configPath,JSON.stringify({...device,nativeExecutables:pins}),{mode:0o600});
  configure([old]);
  const key=generateKeyPairSync('ed25519').privateKey;
  writeFileSync(join(home,'hook-key.pem'),key.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  const event={hookEventName:'PreToolUse',cwd:home,conversationId:randomUUID(),toolCall:{
    name:'mcp_agentspaces-participant_read_native_inbox',args:{limit:4},id:randomUUID()}};
  const observe=path=>{const {ino,dev}=statSync(path,{bigint:true});return {path,dev,ino};};
  const live=observe(current);
  const run=(parent=live)=>runAntigravityHook(event,{configPath,ancestors:()=>['/usr/bin/dash',parent]});
  return {base,home,old,current,launcher,binary,select,configure,observe,live,run,configPath,event};
}

test('paired Hub follows the active upgrade across old-version cleanup without editing grants or replaying a proof',linux,t=>{
  const f=setup(t);
  rmSync(f.old);
  const before=readFileSync(f.configPath);
  const response=f.run();
  assert.ok(response.overwrite);
  const args={limit:4,...response.overwrite};
  const proof=consumeAntigravityCall(f.configPath,'read_native_inbox',args);
  assert.equal(proof.nativeThreadId,f.event.conversationId);
  assert.deepEqual(proof.args,{limit:4});
  assert.throws(()=>consumeAntigravityCall(f.configPath,'read_native_inbox',args));
  const next=f.binary('3.0.1');
  assert.deepEqual(f.run(f.observe(next)),{});
  f.select(next);
  assert.ok(f.run(f.observe(next)).overwrite);
  assert.deepEqual(readFileSync(f.configPath),before);
});

test('upgraded Hub can check its own enrolled inbox with the same per-invocation proof',linux,async t=>{
  const f=setup(t);
  assert.equal(recordAntigravityEnrollment(f.configPath,f.event.conversationId),true);
  const calls=[];
  const requestImpl=async(_,path,body)=>{
    calls.push({path,body});
    if(calls.length===1)return {participantConfig:{provider:'antigravity',host:'fixture',nativeThreadId:f.event.conversationId,token:randomBytes(32).toString('hex')}};
    return {items:[]};
  };
  await runAntigravityInbox({...f.event,hookEventName:'PreInvocation'},
    {configPath:f.configPath,ancestors:()=>[f.live],requestImpl});
  assert.deepEqual(calls.map(c=>c.path),['/api/native/register','/api/native/grok/inbox']);
  assert.equal(calls[0].body.existingOnly,true);
  assert.equal(calls[0].body.nativeThreadId,f.event.conversationId);
});

test('no fallback for a CLI-only device, unverified process, alternate tree, downgrade or unrelated server',linux,t=>{
  const f=setup(t);
  f.configure([]);assert.deepEqual(f.run(),{});
  f.configure([join(f.home,'other','language_server')]);assert.deepEqual(f.run(),{});
  f.configure([f.old]);
  assert.deepEqual(f.run(f.current),{});
  assert.deepEqual(f.run({...f.live,ino:f.live.ino+1n}),{});
  assert.deepEqual(f.run({...f.live,dev:f.live.dev+1n}),{});
  const rollback=f.binary('2.8.0');
  f.select(rollback);assert.deepEqual(f.run(f.observe(rollback)),{});
  const wrong=f.binary('3.0.0-other');
  f.select(wrong);assert.deepEqual(f.run(f.observe(wrong)),{});
  const alternate=join(f.home,'language_server');
  writeFileSync(alternate,'other',{mode:0o700});
  f.select(alternate);assert.deepEqual(f.run(f.observe(alternate)),{});
});

test('setup detects the exact Linux Hub launcher and rejects unsafe installation layouts without executing anything',linux,t=>{
  const f=setup(t);
  const pins=()=>antigravityBinaries().pins.map(p=>p.path);
  assert.deepEqual(pins(),[f.current]);
  assert.ok(antigravityBinaries().surfaces.includes('app'));
  for(const path of [f.current,dirname(f.current),f.base,f.launcher,dirname(f.launcher)]){
    chmodSync(path,0o777);assert.deepEqual(f.run(),{});assert.deepEqual(pins(),[]);chmodSync(path,0o700);
  }
  writeFileSync(f.launcher,'#!/bin/sh\necho unexpected\nexec "'+f.current+'" agentapi "$@"\n');
  assert.deepEqual(f.run(),{});assert.deepEqual(pins(),[]);
  f.select(f.current);
  linkSync(f.current,f.current+'.link');assert.deepEqual(f.run(),{});
  rmSync(f.current+'.link');
  renameSync(f.current,f.current+'.real');symlinkSync(f.current+'.real',f.current);
  assert.deepEqual(f.run(),{});assert.deepEqual(pins(),[]);
  rmSync(f.current);renameSync(f.current+'.real',f.current);
  renameSync(f.launcher,f.launcher+'.real');symlinkSync(f.launcher+'.real',f.launcher);
  assert.deepEqual(f.run(),{});assert.deepEqual(pins(),[]);
});

test('a new top-level App session enrolls on startup with no prompts or tools and retries only its own lost response',linux,async t=>{
  const f=setup(t), {conversationId:id,cwd}=f.event;
  const start={hookEventName:'SessionStart',conversationId:id,rootConversationId:id,cwd,lastUserInput:'never forward user content'};
  const req=[], cursor=join(f.home,'inbox-'+id+'.json');
  const invoke=(event,live=f.live,now=Date.now())=>runAntigravityInbox(event,{configPath:f.configPath,now,
    ancestors:()=>['/usr/bin/dash',live],requestImpl:async (_config,route,payload)=>{
      req.push({route,payload});
      if(req.length===1)throw Error('transport unavailable');
      return {participantConfig:{host:'fixture',provider:'antigravity',nativeThreadId:id,
        sessionId:'antigravity@fixture:'+id,token:randomBytes(32).toString('hex')}};
    }});
  const retry={...start,hookEventName:'PreInvocation'};
  await invoke(retry);
  await invoke({...start,rootConversationId:randomUUID()});
  await invoke({...start,cwd:'relative'});
  await invoke(start,join(f.home,'agy'));
  await invoke(start,{...f.live,ino:f.live.ino+1n});
  assert.equal(req.length,0);
  assert.deepEqual(await invoke(start),{});
  assert.equal(req.length,1);
  assert.throws(()=>readFileSync(cursor));
  assert.equal(req[0].route,'/api/native/register');
  assert.equal(req[0].payload.nativeThreadId,id);
  assert.equal(req[0].payload.sourceProof.kind,'antigravity-hub-start');
  assert.ok(!JSON.stringify(req).includes(start.lastUserInput));
  await invoke({...retry,conversationId:randomUUID()});
  await invoke({...retry,cwd:'/elsewhere'});
  assert.equal(req.length,1);
  const later=Date.now()+65000;
  await Promise.all([invoke(retry,f.live,later),invoke(retry,f.live,later)]);
  assert.equal(req.length,2);
  assert.equal(req[0].payload.sourceProof.startedAt,req[1].payload.sourceProof.startedAt);
  assert.notEqual(req[0].payload.sourceProof.nonce,req[1].payload.sourceProof.nonce);
  assert.deepEqual(JSON.parse(readFileSync(cursor)).seen,[]);
  await invoke(start);
  assert.equal(req.length,2);
});
