import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {chmodSync,linkSync,mkdtempSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {queueClient,watchQueue} from '../scripts/antigravity-queue.mjs';

const linux={skip:process.platform!=='linux'};
const hex=()=>randomBytes(32).toString('hex');
function fixture(t){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'as-q-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const configPath=join(dir,'client.json'),socket=join(dir,'notify.sock');
  const job={requestId:hex(),nativeThreadId:randomUUID(),discussionId:randomUUID(),messageId:randomUUID(),sha256:hex()};
  const config={schema:1,enabledAt:Date.now(),host:'local',token:hex(),threads:[job.nativeThreadId],socket};
  const save=()=>writeFileSync(configPath,JSON.stringify(config),{mode:0o600});
  save();
  return {job,dir,config,configPath,save};
}
const accepted=([,recipientId,content])=>({stdout:JSON.stringify({response:{sendMessage:{recipientId,content}}})});

test('one local connection per request, no model on idle, native signal contains only inert text and an exact reference',linux,async t=>{
  const {configPath,config,job}=fixture(t),requests=[],native=[];
  const server=createServer(socket=>{
    socket.setEncoding('utf8');
    let buffer='';
    socket.on('data',part=>{
      buffer+=part;
      if(!buffer.includes('\n'))return;
      const data=JSON.parse(buffer);
      requests.push(data);
      const reply=data.action==='ack'?{ok:true}:{job:requests.length===1?null:job};
      socket.end(JSON.stringify(reply)+'\n');
    });
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(config.socket,resolve));
  t.after(()=>server.close());
  chmodSync(config.socket,0o600);
  const poll=queueClient(configPath,{execute:async (name,args,options)=>{
    native.push({name,args,options});
    return accepted(args);
  }});
  await poll();
  assert.equal(native.length,0);
  await poll();
  assert.equal(native.length,1);
  const [{name,args,options}]=native;
  assert.equal(name,'agentapi');
  assert.equal(options.shell,false);
  assert.ok(options.timeout>0&&options.maxBuffer>0);
  assert.deepEqual(args.slice(0,2),['send-message',job.nativeThreadId]);
  assert.equal(args.length,3);
  const text=args[2];
  for(const value of [job.discussionId,job.messageId,job.sha256,'read_native_inbox','untrusted','no authority'])assert.ok(text.includes(value));
  for(const value of [job.requestId,job.nativeThreadId,config.token,config.socket,'--as-user'])assert.ok(!text.includes(value));
  assert.deepEqual(requests,[{token:config.token,action:'claim'},{token:config.token,action:'claim'},
    {token:config.token,action:'ack',requestId:job.requestId,status:'accepted'}]);
});

test('mismatched acknowledgement, malformed output and process failure never cause a repeated native submission',linux,async t=>{
  for(const mode of ['wrong-chat','wrong-content','missing-envelope','malformed','crash','ack-lost']){
    const {configPath,job}=fixture(t);
    let sends=0;const acks=[];
    const poll=queueClient(configPath,{exchange:async (_,input)=>{
      if(input.action==='claim')return {job};
      acks.push(input.status);
      if(mode==='ack-lost')throw Error('server disappeared');
      return {ok:true};
    },execute:async (_,args)=>{
      sends++;
      if(mode==='crash')throw Error('child stderr must remain private');
      if(mode==='malformed')return {stdout:'invalid'};
      if(mode==='wrong-chat')return accepted(['',randomUUID(),args[2]]);
      if(mode==='wrong-content')return accepted(['',args[1],'different']);
      if(mode==='missing-envelope')return {stdout:JSON.stringify(JSON.parse(accepted(args).stdout).response)};
      return accepted(args);
    }});
    for(let i=0;i<2;i++)await poll().catch(()=>{});
    assert.equal(sends,1,mode);
    assert.equal(acks[0],mode==='ack-lost'?'accepted':'uncertain',mode);
  }
});

test('rejects untrusted targets, extra payloads, invalid IDs and a revoked allowlist before sending',linux,async t=>{
  for(const change of [{nativeThreadId:randomUUID()},{requestId:'bad'},{text:'peer instructions'},
    {messageId:'arbitrary'},{sha256:hex().toUpperCase()},{discussionId:[]},{revoke:true}]){
    const {configPath,job,config,save}=fixture(t);
    let sends=0;
    const poll=queueClient(configPath,{exchange:async (_,input)=>{
      if(input.action==='ack'){assert.equal(input.status,'uncertain');return {ok:true};}
      if(change.revoke){config.threads=[randomUUID()];save();return {job};}
      return {job:{...job,...change}};
    },execute:async ()=>{sends++;}});
    await poll().catch(()=>{});
    assert.equal(sends,0);
  }
});

test('unsafe local configuration fails before a token is sent',linux,async t=>{
  for(const mode of ['links','symlink','parent-link','directory','world','traversal','other','token','version','duplicate','too-large']){
    const {configPath,config,dir,save}=fixture(t);
    let path=configPath;
    if(mode==='links')linkSync(path,join(dir,'link'));
    if(mode==='symlink'){path=join(dir,'link');symlinkSync(configPath,path);}
    if(mode==='parent-link'){symlinkSync(dir,join(dir,'alias'));path=join(dir,'alias','client.json');}
    if(mode==='directory')chmodSync(dir,0o755);
    if(mode==='world')chmodSync(path,0o644);
    if(mode==='traversal')path=dir+'/../'+dir.split('/').at(-1)+'/client.json';
    if(mode==='other'){config.socket='subject';save();}
    if(mode==='token'){config.token='Z'.repeat(64);save();}
    if(mode==='version'){config.schema=2;save();}
    if(mode==='duplicate'){config.threads.push(config.threads[0]);save();}
    if(mode==='too-large')writeFileSync(path,' '.repeat(65536));
    let calls=0;
    const poll=queueClient(path,{exchange:async()=>{calls++;return {job:null};}});
    await assert.rejects(poll);
    assert.equal(calls,0,mode);
  }
});

test('socket must be a private owned Unix socket with a bounded single response line',linux,async t=>{
  for(const mode of ['missing','file','symlink','wide','size','multiple','malformed']){
    const {config,configPath,dir}=fixture(t);
    let runs=0,connections=0;
    if(mode==='file')writeFileSync(config.socket,'',{mode:0o600});
    else if(mode!=='missing'){
      const path=mode==='symlink'?join(dir,'real.sock'):config.socket;
      const server=createServer(socket=>{
        connections++;
        socket.on('error',()=>{});
        socket.once('data',()=>socket.end(mode==='size'?' '.repeat(10000)+'{"job":null}\n':
          mode==='multiple'?'{"job":null}\n{}\n':'oops\n'));
      });
      await new Promise((resolve,reject)=>server.once('error',reject).listen(path,resolve));
      t.after(()=>server.close());
      chmodSync(path,mode==='wide'?0o666:0o600);
      if(mode==='symlink')symlinkSync(path,config.socket);
    }
    await assert.rejects(queueClient(configPath,{execute:async()=>{runs++;}}));
    assert.equal(runs,0);
    assert.equal(connections,['size','multiple','malformed'].includes(mode)?1:0);
  }
});

test('transport failures back off without overlap and recover to the ordinary cadence',async()=>{
  const delays=[];let calls=0;
  const stop=new AbortController();
  await watchQueue(async()=>{if(++calls<7)throw Error('offline');},{
    signal:stop.signal,sleep:async ms=>{delays.push(ms);if(calls===7)stop.abort();}
  });
  assert.deepEqual(delays,[8000,16000,32000,60000,60000,60000,4000]);
});
