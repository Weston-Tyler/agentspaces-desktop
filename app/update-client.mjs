// Main-process only. Electron's renderer has neither a release URL nor an
// install operation. Do not let room messages or project state change these.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { artifactSuffix, checkPolicy, compareVersion, sha256File, verifyRelease } from './update-feed.mjs';

async function receive(url,fetchImpl,limit,signal,consume) {
  const response=await fetchImpl(url,{redirect:'error',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',
    headers:{'Accept-Encoding':'identity'},signal});
  if(response.status!==200 || response.redirected || (response.url && response.url!==url) ||
      Number(response.headers.get('content-length'))>limit || !response.body) throw Error('Update unavailable');
  let total=0;
  for await(const bytes of response.body) {
    signal.throwIfAborted();
    total+=bytes.byteLength;
    if(total>limit)throw Error('Update too large');
    await consume(bytes);
  }
  return total;
}
async function download(fetchImpl,release,target,signal) {
  const partial=target+'.'+randomUUID()+'.part';
  const file=await open(partial,'wx',0o600);
  try {
    const hash=createHash('sha256');
    const count=await receive(release.url,fetchImpl,release.size,signal,async bytes=>{
      hash.update(bytes);await file.writeFile(bytes);
    });
    if(count!==release.size || hash.digest('hex')!==release.sha256)throw Error('Update integrity check failed');
    await file.sync();await file.close();signal.throwIfAborted();
    renameSync(partial,target);
  } finally {await file.close();rmSync(partial,{force:true});}
}
// Windows locks a running helper executable. Reclaim only stale copies of
// the three known runner files on a later launch, never an arbitrary subtree.
function collectStaleFiles(directory,now) {
  for(const name of readdirSync(directory)){
    const path=join(directory,name);
    try{
      if(/^[0-9a-f]{64}\.(?:exe|dmg|tar\.gz)\.[0-9a-f-]{36}\.part$/.test(name)){
        const stat=lstatSync(path);
        if(stat.isFile()&&now-stat.mtimeMs>86400000)rmSync(path);
      }
      if(!/^runner-[a-zA-Z0-9]{6}$/.test(name))continue;
      const stat=lstatSync(path);
      if(!stat.isDirectory()||now-stat.mtimeMs<=86400000)continue;
      const files=readdirSync(path);
      if(files.some(file=>!['node','node.exe','update-feed.mjs','update-apply.mjs'].includes(file)||
          !lstatSync(join(path,file)).isFile()))continue;
      for(const file of files)rmSync(join(path,file));
      rmdirSync(path);
    }catch{/* Locked or unrecognized files can wait. */}
  }
}
function readSettings(file) {
  if(!existsSync(file))return {schema:1,enabled:false};
  const info=lstatSync(file);
  if(!info.isFile()||info.nlink!==1||info.size>64000)throw Error('Invalid updater state');
  const state=JSON.parse(readFileSync(file,'utf8'));
  if(state.schema!==1||typeof state.enabled!=='boolean')throw Error('Invalid updater state');
  const h=state.highest;
  if(h){
    if(!Number.isSafeInteger(h.sequence)||h.sequence<1||!/^[a-f0-9]{64}$/.test(h.hash)||!/^[a-f0-9]{64}$/.test(h.sha256))throw Error('Invalid update sequence');
    compareVersion(h.version,h.version);
  }
  return state;
}
function save(file,state) {
  const temp=file+'.'+randomUUID()+'.tmp';
  try {
    writeFileSync(temp,JSON.stringify(state)+'\n',{mode:0o600,flag:'wx',flush:true});
    renameSync(temp,file);
  }finally{rmSync(temp,{force:true});}
}
const fingerprint=envelope=>createHash('sha256').update(envelope.payload).digest('hex');
export function createUpdater({directory,policy,platform=process.platform,arch=process.arch,currentVersion,gate,prepareInstall,
  fetchImpl=fetch,clock=Date.now,onChange=()=>{}}) {
  policy=checkPolicy(policy,platform);
  compareVersion(currentVersion,currentVersion);
  mkdirSync(directory,{recursive:true,mode:0o700});
  const info=lstatSync(directory);
  if(!info.isDirectory() || (process.platform!=='win32' && ((info.mode&0o077) || process.getuid()!==info.uid)))throw Error('Private updater directory required');
  collectStaleFiles(directory,clock());
  const path=join(directory,'settings.json');
  let saved=readSettings(path),state=saved.enabled?'idle':'off',timer,operation,controller,closed=false,applying=false;
  const artifact=release=>join(directory,release.sha256+artifactSuffix(platform));
  const verify=envelope=>verifyRelease(policy,envelope,{platform,arch,now:clock()});
  const view=()=>({enabled:saved.enabled,state,version:saved.highest?.version,checkedAt:saved.checkedAt,channel:policy.channel});
  const notify=value=>{state=value;onChange(view());return view();};
  function persist(changes){
    const next={...saved,...changes};save(path,next);saved=next;
  }
  function pending(){
    const release=verify(saved.pending);
    if(release.sequence!==saved.highest?.sequence || fingerprint(saved.pending)!==saved.highest.hash ||
       compareVersion(release.version,currentVersion)<=0)throw Error('Stale staged update');
    return release;
  }
  if(saved.enabled && saved.pending) {
    try{
      const release=pending();
      if(existsSync(artifact(release)))state=saved.attempted?'install-failed':'ready';
    }catch{state='idle';}
  }
  async function refresh(signal) {
    notify('checking');
    const parts=[];
    await receive(policy.feed,fetchImpl,24576,AbortSignal.any([signal,AbortSignal.timeout(30000)]),b=>parts.push(b));
    signal.throwIfAborted();
    const envelope=JSON.parse(Buffer.concat(parts).toString('utf8'));
    const release=verify(envelope), hash=fingerprint(envelope);
    const {version,sequence}=release, highest=saved.highest;
    if(highest && (sequence<highest.sequence || compareVersion(version,highest.version)<0 ||
       (sequence===highest.sequence && hash!==highest.hash) ||
       (version===highest.version && release.sha256!==highest.sha256))) throw Error('Release is older or changed');
    if(compareVersion(version,currentVersion)<0) throw Error('Update predates current version');
    const attempt=saved.attempted===release.sha256?saved.attempted:undefined;
    // Persist the highest verified release even when artifact download fails.
    persist({highest:{version,sequence,hash,sha256:release.sha256},checkedAt:clock(),attempted:attempt,pending:undefined});
    if(highest && highest.sha256!==release.sha256 && /^[0-9a-f]{64}$/.test(highest.sha256))rmSync(artifact(highest),{force:true});
    if(version===currentVersion){rmSync(artifact(release),{force:true});return notify('current');}
    if(attempt)return notify('install-failed');
    notify('downloading');
    const target=artifact(release);
    if(await sha256File(target,release.size).catch(()=>null)!==release.sha256){
      signal.throwIfAborted();
      await download(fetchImpl,release,target,AbortSignal.any([signal,AbortSignal.timeout(600000)]));
    }
    signal.throwIfAborted();
    verify(envelope);
    persist({pending:envelope});
    return notify('ready');
  }
  function check(){
    if(closed||!saved.enabled||applying)return Promise.resolve(view());
    if(operation)return operation;
    controller=new AbortController();
    operation=refresh(controller.signal).catch(()=>notify(saved.enabled?'failed':'off')).finally(()=>{operation=null;controller=null;});
    return operation;
  }
  function start(){
    if(!timer&&!closed){
      timer=setInterval(()=>void check(),6*3600000);
      timer.unref?.();
    }
    return check();
  }
  async function setEnabled(enabled){
    if(applying||closed||typeof enabled!=='boolean')return view();
    if(!enabled) {
      controller?.abort();
      persist({enabled:false,pending:undefined});
      if(operation)await operation;
      if(/^[0-9a-f]{64}$/.test(saved.highest?.sha256))rmSync(artifact(saved.highest),{force:true});
      return notify('off');
    }
    persist({enabled:true});
    return start();
  }
  function retry(){
    if(state!=='install-failed'||!saved.enabled||applying||closed)return Promise.resolve(view());
    persist({attempted:undefined});
    return check();
  }
  async function prepareExit(){
    if(applying||operation||closed||!saved.enabled||!['ready','deferred'].includes(state))return false;
    if(!gate||!prepareInstall || gate.status().draining||gate.status().blockers.length){notify('deferred');return false;}
    applying=true;
    let lease,worker;
    try{
      const release=pending(),target=artifact(release);
      if(await sha256File(target,release.size)!==release.sha256)throw Error('Staged installer changed');
      lease=gate.prepare({candidate:release.sha256});
      if(!gate.status().ready)throw Error('update_busy');
      worker=await prepareInstall({release,target,directory,policy,envelope:saved.pending,currentVersion});
      pending();
      if(!gate.status().ready)throw Error('update_busy');
      persist({attempted:release.sha256});
      gate.commit(lease.token);
      worker.commit();
      notify('installing');
      return true;
    }catch(error){
      worker?.cancel();
      if(lease && !gate.status().committed){try{gate.abort(lease.token);}catch{}}
      applying=false;
      notify(error.message==='update_busy'?'deferred':'failed');
      return false;
    }
  }
  function close(){closed=true;clearInterval(timer);controller?.abort();}
  return {start,check,retry,view,setEnabled,prepareExit,close};
}
