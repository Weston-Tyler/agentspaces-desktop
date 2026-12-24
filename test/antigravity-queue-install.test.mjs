import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, chmodSync,
  statSync, existsSync} from 'node:fs';
import {randomBytes, randomUUID, createHash} from 'node:crypto';
import {dirname,join} from 'node:path';
import {spawnSync} from 'node:child_process';

const linux={skip:process.platform!=='linux'};
const hash=s=>createHash('sha256').update(s).digest('hex');
const token=()=>randomBytes(32).toString('hex');
const read=p=>JSON.parse(readFileSync(p));
const write=(p,v)=>writeFileSync(p,JSON.stringify(v),{mode:0o600});
function fixture(t, longPath=false){
  // The Linux queue binds a Unix socket. A nested TMPDIR can exceed its byte limit.
  const home=mkdtempSync(longPath?'/tmp/as-i-'+'x'.repeat(48):'/tmp/as-i-');
  t.after(()=>rmSync(home,{force:true,recursive:true}));
  const state=join(home,'state'),config=join(home,'.gemini/config/config.json');
  const base=join(home,'.agentspaces-desktop-native/automatic/antigravity');
  const device=join(base,'device.json'),q=join(base,'queue-'+hash(state).slice(0,12));
  const client=join(q,'client.json'),id='agentspaces-quiet-queue';
  const desc=join(dirname(config),'sidecars',id,'sidecar.json');
  for(const dir of [base,state,dirname(config)])mkdirSync(dir,{recursive:true,mode:0o700});
  const pairing={schemaVersion:1,address:'http://127.0.0.1:43127',authority:'127.0.0.1:43127',
    host:'local',provider:'antigravity',token:token(),nativeExecutable:join(home,'app')};
  write(device,pairing);
  write(config,{example:'keep',sidecars:{other:{enabled:false}}});
  const run=(args=[],ok=true)=>{
    const child=spawnSync(process.execPath,['scripts/install-antigravity-queue.mjs','--state',state,
      args.includes('--no-new-chats')?'--no-new-chats':'--new-chats',...args.filter(s=>s!=='--no-new-chats')],
      {encoding:'utf8',env:{HOME:home,PATH:process.env.PATH}});
    assert.equal(child.status===0,ok,child.stderr);
    assert.ok(!child.stderr.includes(pairing.token)&&!child.stdout.includes(pairing.token));
    return ok?JSON.parse(child.stdout):child.stderr;
  };
  return {home,state,device,pairing,config,q,client,id,desc,run};
}
test('queue install previews locally, preserves other sidecars and keeps its opt-in date on repeat',linux,t=>{
  const f=fixture(t);
  assert.equal(f.run().dryRun,true);
  assert.ok(!existsSync(f.q)&&!existsSync(f.desc));
  assert.equal(f.run(['--install']).status,'installed');
  const initial=read(f.client);
  assert.equal(initial.newChats.deviceKey,hash(f.pairing.token));
  assert.deepEqual(initial.threads,[]);
  assert.equal(initial.socket,join(f.q,'notify.sock'));
  assert.deepEqual(read(f.config),{example:'keep',sidecars:{other:{enabled:false},[f.id]:{enabled:true}}});
  assert.equal(statSync(f.q).mode&0o777,0o700);
  for(const file of [f.client,f.desc,f.config])assert.equal(statSync(file).mode&0o777,0o600);
  assert.equal(read(f.desc).args[2],f.client);
  assert.equal(read(f.desc).agent_permissions,undefined);
  assert.equal(f.run(['--install']).status,'current');
  assert.deepEqual(read(f.client),initial);
  f.run(['--install','--no-new-chats']);
  assert.equal(read(f.client).newChats,undefined);
  f.run(['--install']);
  assert.equal(read(f.client).token,initial.token);
});
test('migrate only the known old helper, preserving the exact existing roster and credential',linux,t=>{
  const f=fixture(t);
  mkdirSync(f.q,{mode:0o700});
  const original={schema:1,host:'local',socket:join(f.q,'notify.sock'),threads:[randomUUID(),randomUUID()],enabledAt:1,token:token()};
  write(f.client,original);
  f.run(['--install']);
  const prior=read(f.desc);
  const previous=join(f.home,'old/app');
  mkdirSync(previous,{recursive:true});
  write(f.desc,{...prior,args:[join(f.home,'old/scripts/antigravity-queue.mjs'),...prior.args.slice(1)]});
  f.run(['--install'],false);
  f.run(['--install','--previous-app-dir',previous]);
  assert.deepEqual(read(f.desc),prior);
  const {newChats,...preserved}=read(f.client);
  assert.ok(newChats.since>original.enabledAt);
  assert.deepEqual(preserved,original);
  f.run(['--install','--no-new-chats']);
  assert.deepEqual(read(f.client),original);
});
test('changed pairing, customizations, unsafe permissions and linked paths fail without edits',linux,t=>{
  const f=fixture(t);
  f.run(['--install']);
  const before=readFileSync(f.client);
  write(f.device,{...f.pairing,token:token()});
  f.run(['--install'],false);
  write(f.device,f.pairing);
  chmodSync(f.q,0o755);
  f.run(['--install'],false);
  chmodSync(f.q,0o700);
  const original=read(f.desc);
  write(f.desc,{...original,agent_permissions:{extra:true}});
  f.run(['--install'],false);
  write(f.desc,original);
  write(f.config,{sidecars:{[f.id]:{enabled:false}}});
  f.run(['--install'],false);
  rmSync(f.config);
  symlinkSync(f.device,f.config);
  f.run(['--install'],false);
  assert.deepEqual(readFileSync(f.client),before);
  assert.deepEqual(read(f.device),f.pairing);
});

test('keep project metadata added by the App and refuse unknown settings',linux,t=>{
  const f=fixture(t);
  f.run(['--install']);
  const managed={enabled:true,projectId:randomUUID(),schemaVersion:1};
  write(f.config,{sidecars:{[f.id]:managed}});
  const original=readFileSync(f.config);
  assert.equal(f.run(['--install']).status,'current');
  assert.deepEqual(readFileSync(f.config),original);
  write(f.config,{sidecars:{[f.id]:{...managed,custom:true}}});
  f.run(['--install'],false);
});

test('an overlong socket path fails before pairing or editing sidecar settings',linux,t=>{
  const f=fixture(t,true);
  const original=readFileSync(f.config);
  assert.match(f.run(['--install'],false),/socket path is too long/i);
  assert.deepEqual(readFileSync(f.config),original);
  assert.deepEqual(read(f.device),f.pairing);
  assert.ok(!existsSync(f.q)&&!existsSync(f.desc));
});
