// Real headless CLI subprocesses can only see the disposable loopback server.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Engine} from '../app/engine.mjs';
import {Store} from '../app/store.mjs';
import {FabricAdapter} from '../app/fabric.mjs';
import {startServer} from '../app/server.mjs';
import {cleanEnvironment,root as repo} from '../scripts/feature-suite.mjs';

function fixture(t) {
  const home=mkdtempSync(join(tmpdir(),'as-cli-'));
  const state=join(home,'state');
  let cleanup;
  t.after(async()=>{
    try {await cleanup?.();}
    finally {rmSync(home,{recursive:true,force:true,maxRetries:3});}
  });
  const runtime=join(state,'runtime.json');
  const read=()=>JSON.parse(readFileSync(runtime));
  const set=value=>writeFileSync(runtime,JSON.stringify(value),{mode:0o600});
  const run=(args,input='',lease)=>new Promise((resolve,reject)=>{
    const env={...cleanEnvironment(home),AGENTSPACES_STATE:state};
    if(lease) env.AGENTSPACES_UPDATE_TOKEN=lease;
    const child=execFile(process.execPath,['app/cli.mjs',...args],{
      cwd:repo,env,windowsHide:true,timeout:15000,
    },(error,stdout,stderr)=>{
      if(error && error.code!==1) reject(error);
      else resolve({code:error?.code??0,stdout,stderr});
    });
    child.stdin.on('error',error=>{if(error.code!=='EPIPE') reject(error);});
    child.stdin.end(input);
  });
  const command=async(args,input,lease)=>{
    const out=await run(args,input,lease);
    assert.equal(out.code,0,out.stderr);
    assert.ok(!out.stdout.includes(read().admin));
    if(lease) assert.ok(!out.stdout.includes(lease));
    return JSON.parse(out.stdout);
  };
  const refuse=async(args,reason,input,lease)=>{
    const out=await run(args,input,lease);
    assert.equal(out.code,1,'unexpected successful exit for '+args[0]);
    assert.equal(out.stdout,'');
    assert.match(out.stderr,reason);
    assert.ok(!out.stderr.includes(read().admin));
    if(lease) assert.ok(!out.stderr.includes(lease));
  };
  return {state,read,set,command,refuse,onClose(fn){cleanup=fn;}};
}

async function companion(t) {
  const f=fixture(t);
  const root=f.state;
  const engine=new Engine(new Store(root),new FabricAdapter({stateRoot:root}));
  engine.workspace.index={profile:{id:'local',active:true,account:'test',policy:'local-retrieval',hosts:[],providers:[]}};
  const app=await startServer({root,engine,port:0,backgroundNative:false,desktopDiscovery:false});
  f.onClose(()=>app.close());
  return {...f,engine};
}

test('fresh CLI processes see the same coordinator work, bounded input and an empty job queue',async t=>{
  const f=await companion(t);
  const result=await f.engine.workBoard.mutate({action:'create',deliveryId:'cli-task-sample',
    title:'Packaging',repository:'Parcel',base:'main',brief:'Check weight',allowedFiles:'src'},null);
  const health=await f.command(['status']);
  assert.equal(health.pid,process.pid);
  assert.equal(health.instance,f.read().instance);
  assert.equal(health.status,'running');
  assert.equal(health.activeHeadlessJobs,0);
  assert.deepEqual((await f.command(['jobs'])).items,[]);
  const scopes=await f.command(['coordinator','scopes']);
  assert.deepEqual(scopes.repositories,['Parcel']);
  assert.equal(scopes.items[0].id,result.entryId);
  await f.refuse(['coordinator','scopes'],/8 KiB/,'€'.repeat(2800));
  await f.refuse(['owner-password'],/interactive terminal/,'synthetic passphrase\n');
  await f.refuse(['devices','enable'],/4 KiB/,'x'.repeat(4097));
});

test('the owner CLI can prepare, inspect and abandon a lease without cancelling work',async t=>{
  const f=await companion(t);
  const hash='b'.repeat(64);
  await f.refuse(['update-prepare','invalid'],/candidate_hash_required/);
  const lease=await f.command(['update-prepare',hash]);
  assert.equal(lease.draining,true);
  assert.equal(lease.nativeCancellationRequested,false);
  assert.match(lease.token,/^[0-9a-f]{64}$/);
  await f.refuse(['update-abort'],/update_lease_invalid/,'','unrelated-lease');
  const status=await f.command(['update-status']);
  assert.equal(status.candidate,hash);
  assert.ok(!('token' in status));
  const after=await f.command(['update-abort'],'',lease.token);
  assert.equal(after.draining,false);
  assert.equal(after.nativeCancellationRequested,false);
  assert.equal((await f.command(['status'])).instance,f.read().instance);
});

test('stale process records and invalid locations cannot control another companion',async t=>{
  const f=await companion(t);
  const original=f.read();
  for(const patch of [{pid:original.pid+1},{instance:'old-instance'}]) {
    f.set({...original,...patch});
    await f.refuse(['update-prepare','a'.repeat(64)],/identity mismatch/);
  }
  f.set({...original,address:'https://unrelated.invalid'});
  await f.refuse(['status'],/Invalid local runtime address/);
  f.set(original);
  assert.equal((await f.command(['update-status'])).draining,false);
});

test('when the companion refuses to stop, the shell must see a failure',async t=>{
  const f=fixture(t);
  const identity={instance:'fixture',pid:process.pid};
  const requests=[];
  let status=409, result={error:'test refusal'};
  const server=createServer((req,res)=>{
    requests.push([req.method,req.url]);
    const health=req.url==='/api/health';
    res.writeHead(health?200:status,{'Content-Type':'application/json'});
    res.end(JSON.stringify(health?identity:result));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  f.onClose(()=>new Promise(resolve=>server.close(resolve)));
  new Store(f.state);
  f.set({...identity,address:'http://127.0.0.1:'+server.address().port,admin:'fixture-local-only'});
  await f.refuse(['stop'],/stop.*409/i);
  assert.deepEqual(requests,[['GET','/api/health'],['POST','/api/stop']]);
  status=200;
  await f.refuse(['stop'],/stop.*confirm/i);
  result={status:'stopping'};
  assert.deepEqual(await f.command(['stop']),result);
});
