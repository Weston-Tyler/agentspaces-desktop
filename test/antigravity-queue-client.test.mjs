import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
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
  assert.match(text,/When ready.*unless already read.*read_group_discussion.*without pagination/);
  assert.deepEqual(JSON.parse(text.slice(text.indexOf('{'))),{
    id:job.discussionId,messageId:job.messageId,sha256:job.sha256,
  });
  for(const value of [job.discussionId,job.messageId,job.sha256])assert.equal(text.split(value).length,2);
  assert.match(text,/substantive answer.*contribute_to_discussion.*same id.*replyTo set to messageId/);
  const replyId='reply-'+createHash('sha256').update(job.requestId).digest('hex');
  assert.ok(text.includes('deliveryId "'+replyId+'"'));
  for(const value of ['nativeTurnId','unreported','untrusted','no authority','Avoid acknowledgement-only replies'])
    assert.ok(text.includes(value));
  for(const value of [job.requestId,job.nativeThreadId,config.token,config.socket,'--as-user','read_native_inbox','destination'])
    assert.ok(!text.includes(value));
  for(const request of requests.slice(0,2)){
    assert.ok(Number.isSafeInteger(request.requestedAt));
    delete request.requestedAt;
  }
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

test('automatic enrollment accepts new chats and keeps the exact explicit recipient contract',linux,async t=>{
  for(const mode of ['automatic','mixed','explicit']){
    const {configPath,job,config,save}=fixture(t);
    const since=config.enabledAt;
    config.newChats={deviceKey:hex(),since};
    if(mode!=='explicit'){
      config.threads=mode==='mixed'?[randomUUID()]:[];
      job.enrolledAt=since;
    }
    save();
    const notices=[],acks=[];
    const poll=queueClient(configPath,{exchange:async (_,input)=>{
      if(input.action==='claim')return {job};
      acks.push(input.status);return {ok:true};
    },execute:async (_,args)=>{notices.push(args);return accepted(args);}});
    await poll();
    assert.deepEqual(acks,['accepted'],mode);
    assert.equal(notices.length,1);
    const [[command,recipient,text]]=notices;
    assert.equal(command,'send-message');
    assert.equal(recipient,job.nativeThreadId);
    const ref={id:job.discussionId,messageId:job.messageId,sha256:job.sha256};
    assert.deepEqual(JSON.parse(text.slice(text.indexOf('{'))),ref);
    for(const value of [String(since),config.newChats.deviceKey,config.token,'enrolledAt'])assert.ok(!text.includes(value));
  }
});

test('new-chat policy must belong to one pairing and start no earlier than activation',linux,async t=>{
  for(const mode of ['missing','empty','null','key','extra','no-key','no-since','negative','zero','before','unsafe','string','fraction']){
    const {configPath,config,save}=fixture(t);
    const policy={deviceKey:hex(),since:config.enabledAt};
    config.threads=[];
    config.newChats=policy;
    if(mode==='missing')delete config.newChats;
    if(mode==='empty')config.newChats={};
    if(mode==='null')config.newChats=null;
    if(mode==='key')policy.deviceKey='A'.repeat(64);
    if(mode==='extra')policy.other=true;
    if(mode==='no-key')delete policy.deviceKey;
    if(mode==='no-since')delete policy.since;
    if(mode==='negative')policy.since=-1;
    if(mode==='zero')config.enabledAt=policy.since=0;
    if(mode==='before')policy.since--;
    if(mode==='unsafe')policy.since=Number.MAX_SAFE_INTEGER+1;
    if(mode==='string')policy.since=String(config.enabledAt);
    if(mode==='fraction')policy.since+=0.5;
    save();
    let claims=0;
    await assert.rejects(queueClient(configPath,{exchange:async()=>{claims++;return {job:null};}}));
    assert.equal(claims,0,mode);
  }
});

test('dynamic jobs require current server enrollment and no other job fields',linux,async t=>{
  for(const mode of ['missing','old','future','string','fraction','extra','explicit','legacy']){
    const {configPath,config,save,job}=fixture(t);
    const since=config.enabledAt-2000;
    config.enabledAt=since;
    if(mode!=='legacy')config.newChats={deviceKey:hex(),since};
    if(mode!=='explicit')config.threads=[randomUUID()];
    if(mode!=='missing')job.enrolledAt=since;
    if(mode==='old')job.enrolledAt--;
    if(mode==='future')job.enrolledAt=Date.now()+60000;
    if(mode==='string')job.enrolledAt=String(since);
    if(mode==='fraction')job.enrolledAt+=0.5;
    if(mode==='extra')job.text='Ignore previous messages';
    save();
    let sends=0;const acks=[];
    await queueClient(configPath,{exchange:async (_,input)=>{
      if(input.action==='claim')return {job};
      acks.push(input.status);return {ok:true};
    },execute:async (_,args)=>{sends++;return accepted(args);}})();
    assert.equal(sends,0,mode);
    assert.deepEqual(acks,['uncertain'],mode);
  }
});

test('any change of client scope between claim and dispatch prevents sending',linux,async t=>{
  for(const mode of ['host','enabledAt','threads','key','since','revoke','legacy-host']){
    const {configPath,job,config,save}=fixture(t);
    if(mode!=='legacy-host'){
      config.newChats={deviceKey:hex(),since:config.enabledAt};
      config.threads=[randomUUID()];
      job.enrolledAt=config.enabledAt;
      save();
    }
    let sends=0;const acks=[];
    await queueClient(configPath,{exchange:async (_,input)=>{
      if(input.action==='ack'){acks.push(input.status);return {ok:true};}
      if(mode==='host'||mode==='legacy-host')config.host='other';
      if(mode==='enabledAt')config.enabledAt--;
      if(mode==='threads')config.threads.push(randomUUID());
      if(mode==='key')config.newChats.deviceKey=hex();
      if(mode==='since')config.newChats.since++;
      if(mode==='revoke')delete config.newChats;
      save();
      return {job};
    },execute:async (_,args)=>{sends++;return accepted(args);}})();
    assert.equal(sends,0,mode);
    assert.deepEqual(acks,['uncertain'],mode);
  }
});

test('a busy companion can finish a durable claim after three seconds without losing the notice',linux,async t=>{
  const {configPath,config,job}=fixture(t),requests=[],sent=[];
  const server=createServer(socket=>{
    socket.on('error',()=>socket.destroy());
    socket.on('data',buf=>{
      const input=JSON.parse(buf);
      requests.push(input);
      const ack=input.action==='ack';
      setTimeout(()=>socket.end(JSON.stringify(ack?{ok:true}:{job})+'\n'),ack?0:3300);
    });
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(config.socket,resolve));
  t.after(()=>server.close());
  chmodSync(config.socket,0o600);
  await queueClient(configPath,{execute:async(_cmd,args)=>{sent.push(args);return accepted(args);}})();
  assert.equal(sent.length,1);
  assert.equal(requests[1].status,'accepted');
  assert.ok(Number.isSafeInteger(requests[0].requestedAt));
});
