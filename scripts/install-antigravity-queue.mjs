// Owner opt-in only. Preview and installation never invoke a native client.
// Source verification and quiet budgets are enforced on the primary companion.
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as equal, parseArgs} from 'node:util';
import {assertUnlinkedParents} from '../app/native-connections.mjs';
import {readDeviceConfig, nativeUuid} from '../app/native-session-hook.mjs';

const name='agentspaces-quiet-queue';
const usage='node scripts/install-antigravity-queue.mjs --state ABSOLUTE_STATE_DIR (--new-chats | --no-new-chats) [--previous-app-dir ABSOLUTE/app] [--install]';
const hash=value=>createHash('sha256').update(value).digest('hex');
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const check=(ok,message)=>{if(!ok)throw Object.assign(Error(message),{safe:true});};
const uid=()=>process.getuid();
const stat=path=>lstatSync(path,{throwIfNoEntry:false});
function directory(path,privateDir=false){
  assertUnlinkedParents(path);
  const s=stat(path),home=homedir();
  // Some App installations use group-write below a non-traversable home.
  const isolated=path.startsWith(home+'/')&&stat(home)?.uid===uid()&&!(stat(home).mode&0o077);
  check(s?.isDirectory()&&s.uid===uid()&&!(s.mode&(isolated?0o002:0o022))&&(!privateDir||(s.mode&0o7777)===0o700),
    'Use owner-controlled directories and private queue permissions.');
}
function snapshot(path){
  assertUnlinkedParents(dirname(path));
  const s=stat(path);
  if(!s)return null;
  check(s.isFile()&&s.uid===uid()&&s.nlink===1&&(s.mode&0o7777)===0o600&&s.size<=1024*1024,
    'Use private, unlinked settings files.');
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const now=fstatSync(fd);
    check(now.dev===s.dev&&now.ino===s.ino&&now.mode===s.mode&&now.uid===s.uid&&now.nlink===1&&now.size===s.size,
      'A file changed during setup. Preview again.');
    return readFileSync(fd);
  }finally{closeSync(fd);}
}
function change(path,before,after){
  const temp=join(dirname(path),'.agentspaces-'+randomUUID());
  if(after)writeFileSync(temp,after,{mode:0o600,flag:'wx'});
  try{
    check(equal(snapshot(path),before),'Settings changed during setup. Preview again.');
    if(after)renameSync(temp,path);
    else unlinkSync(path);
  }finally{if(after&&stat(temp))unlinkSync(temp);}
}
function apply(changes,expected){
  const written=[];
  try{
    for(const {path,before,after} of changes){
      for(const [file,bytes] of expected)
        check(equal(snapshot(file),bytes),'The pairing or settings changed. Preview again.');
      mkdirSync(dirname(path),{mode:0o700,recursive:true});
      directory(dirname(path));
      change(path,before,after);
      written.push({path,before,after});
      expected.set(path,after);
    }
  }catch(error){
    for(const {path,before,after} of written.reverse()){
      try{change(path,after,before);}catch{ /* Never overwrite concurrent changes. */ }
    }
    throw error;
  }
}
async function main(){
  const {values:v}=parseArgs({allowNegative:true,options:{
    state:{type:'string'},'previous-app-dir':{type:'string'},'new-chats':{type:'boolean'},
    install:{type:'boolean'},help:{type:'boolean'},
  }});
  if(v.help){console.log(usage);return;}
  const enabled=v['new-chats'],prior=v['previous-app-dir'];
  check(process.platform==='linux'&&v.state&&isAbsolute(v.state)&&enabled!==undefined&&
    (prior===undefined||isAbsolute(prior)),usage);
  const state=resolve(v.state);
  directory(state);
  const base=join(homedir(),'.agentspaces-desktop-native/automatic/antigravity');
  const device=join(base,'device.json'),initial=snapshot(device);
  directory(base,true);
  const paired=await readDeviceConfig(device);
  check(paired.provider==='antigravity'&&paired.nativeExecutable&&equal(snapshot(device),initial),
    'Pair the local Antigravity participant first.');
  const deviceKey=hash(paired.token),queue=join(base,'queue-'+hash(state).slice(0,12));
  const client=join(queue,'client.json'),socket=join(queue,'notify.sock');
  check(Buffer.byteLength(socket)<=103,'The local queue socket path is too long.');
  if(stat(queue))directory(queue,true);
  const bytes=snapshot(client),now=Date.now();
  const config=bytes?JSON.parse(bytes):{schema:1,token:randomBytes(32).toString('hex'),host:paired.host,enabledAt:now,threads:[],socket};
  const {schema,token,host,enabledAt,threads,newChats,...rest}=config;
  check(equal(rest,{socket})&&schema===1&&typeof token==='string'&&/^[0-9a-f]{64}$/.test(token)&&
    host===paired.host&&Number.isSafeInteger(enabledAt)&&enabledAt>=0&&enabledAt<=now&&
    Array.isArray(threads)&&threads.length<=100&&new Set(threads).size===threads.length&&
    threads.every(id=>typeof id==='string'&&nativeUuid.test(id))&&
    (newChats===undefined||record(newChats)&&equal(newChats,{deviceKey,since:newChats.since})&&
      Number.isSafeInteger(newChats.since)&&newChats.since>=enabledAt&&newChats.since>0&&newChats.since<=now),
    'The existing queue or pairing differs. Review the selection before changing it.');
  const changes=[],expected=new Map([[device,initial]]);
  function plan(path,before,desired){
    expected.set(path,before);
    if(before&&equal(JSON.parse(before),desired))return;
    changes.push({path,before,after:Buffer.from(JSON.stringify(desired,null,2)+'\n')});
  }
  if(enabled){
    const dir=join(homedir(),'.gemini/config');
    const settings=join(dir,'config.json'),desc=join(dir,'sidecars',name,'sidecar.json');
    for(const path of [dirname(dir),dir,dirname(dirname(desc)),dirname(desc)])if(stat(path))directory(path);
    const before=snapshot(settings),old=snapshot(desc);
    const spec=script=>({command:process.execPath,args:[script,'--config',client],
      display_name:'AgentSpaces quiet delivery',
      description:'Notify selected chats of direct AgentSpaces messages using private inbox references. No project access.',
      restart_policy:'on-failure'});
    const current=spec(fileURLToPath(new URL('antigravity-queue.mjs',import.meta.url)));
    const allowed=[current];
    if(prior){
      check(resolve(prior).endsWith('/app'),usage);
      directory(prior);
      allowed.push(spec(resolve(prior,'../scripts/antigravity-queue.mjs')));
    }
    const app=before?JSON.parse(before):{};
    check(record(app)&&(!Object.hasOwn(app,'sidecars')||record(app.sidecars)),'Review the existing App settings.');
    app.sidecars??={};
    // The App assigns this helper a project after its first successful launch.
    const entry=app.sidecars[name];
    const managed=equal(entry,{enabled:true})||(record(entry)&&typeof entry.projectId==='string'&&
      nativeUuid.test(entry.projectId)&&equal(entry,{enabled:true,projectId:entry.projectId,schemaVersion:1}));
    check((!old&&!Object.hasOwn(app.sidecars,name))||
      (old&&allowed.some(s=>equal(s,JSON.parse(old)))&&managed),
      'The sidecar is disabled or customized. Review its settings before continuing.');
    config.newChats??={deviceKey,since:now};
    if(!old)app.sidecars[name]={enabled:true};
    plan(desc,old,current);
    plan(settings,before,app);
  }else delete config.newChats;
  // Change admission last. Revoking future enrollment leaves explicitly selected chats intact.
  if(enabled||bytes)plan(client,bytes,config);
  if(v.install)apply(changes,expected);
  console.log(JSON.stringify({dryRun:!v.install,newChats:enabled,selected:threads.length,
    status:!changes.length?'current':v.install?'installed':'available',
    files:changes.map(row=>row.path.split('/').at(-1)),nativeSessionsRestarted:false}));
}
main().catch(error=>{
  console.error(error?.safe?error.message:'Queue setup failed. Check the private pairing and settings.');
  process.exitCode=1;
});
