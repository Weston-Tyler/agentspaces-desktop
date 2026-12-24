// The packaged helper runs outside of Node's test coverage process. Exercise
// the parent's private IPC protocol here, without launching a worker or installer.
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {registerHooks} from 'node:module';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Intercept only this module during import. No globally modified builtins.
const targetModule=new URL('../app/update-apply.mjs',import.meta.url).href;
const feed=new URL('../app/update-feed.mjs',import.meta.url).href;
const fixture='data:text/javascript,'+encodeURIComponent(`
  export {artifactSuffix,compareVersion,sha256File} from ${JSON.stringify(feed)};
  export function verifyRelease(policy,manifest){return manifest;}
  export const worker={};
  export function spawn(...args){return worker.record(...args);}
  export const commands=[],system={};
  export function execFile(file,args,options,done){
    commands.push({file,args});
    if(system.handler)return system.handler(file,args,done);
    done(Error('Simulated platform rejection'));
  }
`);
const replacements=new Set();
const hooks=registerHooks({resolve(id,context,next){
  if(context.parentURL===targetModule&&['node:child_process','./update-feed.mjs'].includes(id)){
    replacements.add(id);
    return {url:fixture,shortCircuit:true};
  }
  return next(id,context);
}});
let armInstaller,applyPackage;
try{({armInstaller,applyPackage}=await import(targetModule));}finally{hooks.deregister();}
assert.deepEqual(replacements,new Set(['node:child_process','./update-feed.mjs']));
const {artifactSuffix,commands,worker,system}=await import(fixture);

function arm(t){
  const root=mkdtempSync(join(tmpdir(),'as-update-ipc-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const application=join(root,'AgentSpaces Desktop.app');
  const resources=join(application,'Contents','Resources');
  const file=process.platform==='win32'?'node.exe':'node';
  mkdirSync(join(resources,'runtime'),{recursive:true});
  writeFileSync(join(resources,'runtime',file),'Not an executable.',{mode:0o600});
  const input={directory:root,target:join(root,'inert marker'),currentVersion:'1.0.0'};
  const messages=[],channel={unref:t.mock.fn()};
  let sent;
  const child=Object.assign(new EventEmitter(),{
    connected:true,channel,unref:t.mock.fn(),
    disconnect(){this.connected=false;this.emit('disconnect');},
    send(message,callback){messages.push(message);sent=callback;}
  });
  const fake=worker.record=t.mock.fn(()=>child);
  t.after(()=>{delete worker.record;});
  const result=armInstaller(input,resources);
  assert.equal(fake.mock.callCount(),1);
  const [workerPath,args,options]=fake.mock.calls[0].arguments;
  assert.equal(workerPath,join(options.cwd,file));
  assert.equal(readFileSync(workerPath,'utf8'),'Not an executable.');
  assert.deepEqual(args,[join(options.cwd,'update-apply.mjs'),'--apply-staged-release']);
  assert.equal(options.detached,true);
  assert.deepEqual(options.stdio,['ignore','ignore','ignore','ipc']);
  assert.ok(!options.shell);
  assert.notEqual(options.env,process.env);
  assert.equal(options.env.NODE_OPTIONS,undefined);
  assert.deepEqual(messages,[{...input,pid:process.pid,application}]);
  return {result,child,messages,sent};
}

test('installer readiness requires a separate explicit commit on the original private channel',async t=>{
  const {result,child,messages,sent}=arm(t);
  sent(null);
  child.emit('message','ready');
  const gate=await result;
  assert.equal(messages.length,1,'Readiness does not authorize installation');
  assert.equal(child.unref.mock.callCount(),0);
  gate.commit();
  assert.deepEqual(messages.slice(1),['commit']);
  assert.equal(child.channel.unref.mock.callCount(),1);
  assert.equal(child.unref.mock.callCount(),1);
});

test('cancel at the final idle check leaves a ready helper with no commit',async t=>{
  const {result,child,messages}=arm(t);
  child.emit('message','ready');
  const gate=await result;
  gate.cancel();
  assert.equal(child.connected,false);
  assert.equal(child.unref.mock.callCount(),1);
  gate.commit(); // A late callback cannot send after cancellation.
  assert.equal(messages.length,1);
});

for(const [reason,notify,expected] of [
  ['premature commit',({child})=>child.emit('message','commit'),/Invalid update confirmation/],
  ['malformed confirmation',({child})=>child.emit('message',{status:'ready'}),/Invalid update confirmation/],
  ['exit before readiness',({child})=>child.emit('exit',0),/Update helper exited/],
  ['spawn error',({child})=>child.emit('error',Error('fixture start failure')),/fixture start failure/],
  ['IPC write error',({sent})=>sent(Error('fixture send failure')),/fixture send failure/],
  ['readiness timeout',(_,t)=>t.mock.timers.tick(90_000),/Update helper unavailable/],
]){
  test('installer denies '+reason+' and retires its worker without committing',async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const fixture=arm(t);
    const {result,child,messages}=fixture;
    notify(fixture,t);
    await assert.rejects(result,expected);
    assert.equal(child.connected,false);
    assert.equal(child.unref.mock.callCount(),1);
    child.emit('message','ready');
    assert.equal(messages.length,1,'Late readiness must never commit');
  });
}

// The feed suite covers authenticity. Here the feed returns a fixed, already
// accepted manifest and every OS command ends at a recording stub. The real
// version, artifact name, file size, digest and staging checks still run.
test('recheck staged bytes and platform checks before any installation command',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'as-update-stage-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true,maxRetries:3}));
  const bytes=Buffer.from('Inert package');
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const target=join(directory,sha256+artifactSuffix(process.platform));
  const application=join(directory,'AgentSpaces Desktop.app');
  mkdirSync(application);
  const input={directory,application,target,currentVersion:'1.0.0',policy:{publisher:'fixture'},
    envelope:{version:'2.0.0',sha256,size:bytes.length}};
  writeFileSync(target,bytes);
  for(const currentVersion of ['2.0.0','2.0.1']){
    await assert.rejects(applyPackage({...input,currentVersion}),/Update changed or expired/);
  }
  await assert.rejects(applyPackage({...input,target:target+'.other'}),/Update changed or expired/);
  writeFileSync(target,bytes.subarray(1));
  await assert.rejects(applyPackage(input),/Invalid installer size or type/);
  writeFileSync(target,Buffer.alloc(bytes.length));
  await assert.rejects(applyPackage(input),/Update changed or expired/);
  assert.deepEqual(commands,[],'Untrusted artifacts must not reach any OS command');
  writeFileSync(target,bytes);
  const before=readdirSync(directory).sort();
  await assert.rejects(applyPackage(input),/Simulated platform rejection/);
  assert.equal(commands.length,1,'A platform failure must stop the install sequence');
  const [{file,args}]=commands;
  if(process.platform==='linux'){
    assert.equal(file,'/usr/bin/tar');
    assert.deepEqual(args.slice(0,-1),['--extract','--gzip','--no-same-owner','--no-same-permissions','--file',target,'--directory']);
  }else if(process.platform==='win32'){
    assert.equal(file,join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'));
    assert.deepEqual(args.slice(0,3),['-NoProfile','-NonInteractive','-Command']);
  }else{
    assert.equal(file,'/usr/bin/codesign');
    assert.deepEqual(args,['--verify','--strict',target]);
  }
  assert.deepEqual(readdirSync(directory).sort(),before,'A failed preflight cannot leave an unpack directory or replace the app');
  assert.deepEqual(readFileSync(target),bytes);
  if(process.platform==='linux'){
    // Model a successful extraction that produced the wrong application build.
    system.handler=(command,args,done)=>{
      assert.equal(command,'/usr/bin/tar');
      const runtime=join(args.at(-1),'package','resources','runtime');
      mkdirSync(runtime,{recursive:true});
      writeFileSync(join(runtime,'build-manifest.json'),JSON.stringify({
        schema:1,platform:'linux',architecture:process.arch,version:'1.0.0'
      }));
      done(null,'','');
    };
    t.after(()=>{delete system.handler;});
    await assert.rejects(applyPackage(input),/Installer version or platform differs/);
    assert.equal(commands.length,2,'No install command may run after a build mismatch');
    assert.deepEqual(readdirSync(directory).sort(),before);
  }
});
