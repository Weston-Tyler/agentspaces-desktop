import { cbor } from '@agentspaces/client';
import { assertReplicaRetained } from './replica-compatibility.mjs';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, lstatSync, readFileSync, mkdtempSync, cpSync, rmSync, chmodSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { assertSavedHostIdentity } from './remote-host.mjs';
import { assertStateDirectoryNames, protectStateDirectory } from './state-security.mjs';
import { Store } from './store.mjs';
import { Engine } from './engine.mjs';
import { FabricAdapter } from './fabric.mjs';
import { startServer } from './server.mjs';

function files(root, prefix = '') {
  const result = [];
  for (const name of readdirSync(join(root,prefix)).sort()) {
    const relative = prefix ? `${prefix}/${name}` : name, path = join(root,relative), stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw Error('preflight_linked_state_or_source');
    if (stat.isDirectory()) result.push(...files(root,relative));
    else if (stat.isFile()) result.push(relative);
    else throw Error('preflight_special_file');
  }
  return result;
}
const digest = data => createHash('sha256').update(data).digest('hex');
const helperName=process.platform==='win32'?'device-quic.exe':'device-quic';
function entry(path,directory=false){
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(!stat)return false;
  if(stat.isSymbolicLink()||(!directory&&stat.nlink!==1))throw Error('preflight_linked_state_or_source');
  if(directory?!stat.isDirectory():!stat.isFile())throw Error('preflight_special_file');
  return stat;
}

function packagedTransport(root,adapter,observed){
  const path='../runtime/build-manifest.json';
  if(!entry(join(root,'../runtime'),true)||!entry(join(root,path)))throw Error('preflight_build_identity_missing');
  const bytes=readFileSync(join(root,path));
  observed.set(path,digest(bytes));
  const manifest=JSON.parse(bytes.toString('utf8')),info=manifest.deviceQuic;
  // Older installers lack both files. A partially applied or modified
  // recovery upgrade must not pass preflight. Never run candidate scripts.
  const recovery=['app/relay-recovery.mjs','scripts/start-relay.ps1'];
  if(recovery.some(name=>manifest.sourceFiles?.[name]!==undefined||entry(join(root,name)))){
    for(const name of recovery){
      const file=join(root,name);
      if(!entry(file)||digest(readFileSync(file))!==manifest.sourceFiles?.[name])
        throw Error('preflight_quic_recovery_mismatch');
    }
  }
  // Packages predating automatic pairing have neither the adapter nor a helper.
  if(info===undefined&&!adapter)return;
  if(!adapter||info?.protocol!=='agentspaces-device-quic/1'||manifest.platform!==process.platform||
     manifest.architecture!==process.arch||!/^[a-f0-9]{64}$/.test(info.binarySHA256))
    throw Error('preflight_quic_manifest_invalid');
  const helper='../runtime/'+helperName,license='../runtime/DEVICE-QUIC-LICENSES.txt';
  for(const name of [helper,license]){
    const stat=entry(join(root,name));
    if(!stat||!stat.size||stat.size>64*1024*1024)throw Error('preflight_quic_artifact_missing');
    const data=readFileSync(join(root,name));
    if(name===helper&&(!data.includes(info.protocol)||(process.platform!=='win32'&&!(stat.mode&0o111))))
      throw Error('preflight_quic_artifact_mismatch');
    observed.set(name,digest(data));
  }
  // The release build hashes the helper before code signing. Authenticode
  // and Apple signatures change those bytes. Bind the actual installed files
  // into the fingerprint on every platform, without launching candidate code.
  if((process.platform==='linux'&&observed.get(helper)!==info.binarySHA256)||observed.get(license)!==info.licensesSHA256)
    throw Error('preflight_quic_artifact_mismatch');
}

export function candidateFingerprint(root) {
  const selected = ['app','ui','scripts'].flatMap(dir => files(join(root,dir)).map(file => `${dir}/${file}`));
  selected.push('package.json');
  const observed=new Map();
  const packaged=basename(root)==='app'&&basename(dirname(root)).toLowerCase()==='resources';
  if (!packaged&&entry(join(root,'package-lock.json'))) {
    selected.push('package-lock.json');
    if(entry(join(root,'transport'),true)&&entry(join(root,'transport/device-quic'),true))
      selected.push(...files(root,'transport/device-quic'));
    const helper='build/runtime/'+helperName;
    if(entry(join(root,'build'),true)&&entry(join(root,'build/runtime'),true)&&entry(join(root,helper)))
      selected.push(helper);
  } else {
    packagedTransport(root,selected.includes('app/device-quic.mjs'),observed);
  }
  for(const path of selected.sort())observed.set(path,digest(readFileSync(join(root,path))));
  return digest(JSON.stringify([...observed]));
}
// Inspect a private copy: never start discovery, installers, native clients or models.
export async function preflightUpdate({ stateRoot, candidateRoot = fileURLToPath(new URL('..',import.meta.url)) }) {
  assertStateDirectoryNames(stateRoot);
  const settings = JSON.parse(readFileSync(join(stateRoot,'settings.json'),'utf8'));
  const index = existsSync(join(stateRoot,'workspace-index.json')) ? JSON.parse(readFileSync(join(stateRoot,'workspace-index.json'),'utf8')) : undefined;
  assertSavedHostIdentity(settings,index);
  const before = candidateFingerprint(candidateRoot);
  const scratch = mkdtempSync(join(tmpdir(),'agentspaces-update-')); chmodSync(scratch,0o700);
  let app, engine;
  try {
    protectStateDirectory(scratch);
    // Reject linked private files before copying; their external targets are never read.
    files(stateRoot);
    for (const name of readdirSync(stateRoot)) {
      if (/^(runtime\.json|stdout\.log|stderr\.log|.*\.tmp)$/.test(name)) continue;
      cpSync(join(stateRoot,name),join(scratch,name),{recursive:true});
    }
    const store = new Store(scratch);
    engine = new Engine(store,new FabricAdapter({stateRoot:scratch}), {
      nativeFactory: () => { throw Error('preflight_native_execution_forbidden'); },
      answerFactory: () => { throw Error('preflight_model_execution_forbidden'); },
    });
    let workReplica = {present:false};
    if (existsSync(engine.workBoard.path)) {
      const saved = cbor.loads(readFileSync(engine.workBoard.path));
      engine.workBoard.open();
      workReplica = {present:true,...assertReplicaRetained(saved.replica,engine.workBoard.peer.exportSnapshot()),receipts:Object.keys(saved.receipts ?? {}).length};
    }
    // Engine restores historical dispatch counts from saved receipts.
    const priorModelCalls = engine.modelCalls;
    app = await startServer({root:scratch,port:0,engine,desktopDiscovery:false,backgroundNative:false,
      codexAdapterFactory: () => {throw Error('preflight_native_execution_forbidden');},
      participantTunnelFactory: () => {throw Error('preflight_tunnel_forbidden');},
    });
    const response = await fetch(app.address+'/api/health',{headers:{Authorization:`Bearer ${app.admin}`},signal:AbortSignal.timeout(5000)});
    if (!response.ok || (await response.json()).instance !== app.instance) throw Error('preflight_health_failed');
    if (candidateFingerprint(candidateRoot) !== before) throw Error('candidate_changed_during_preflight');
    if(engine.modelCalls !== priorModelCalls) throw Error('preflight_unexpected_model_execution');
    return {passed:true,candidate:before,settingsSchema:settings.schema,privateCopyStartup:true,workReplica,discovery:false,modelCalls:0,nativeCancellationRequested:false};
  } finally { if(app) await app.close(); else engine?.workBoard.close(); rmSync(scratch,{recursive:true,force:true}); }
}
