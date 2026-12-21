import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compareVersion, readUpdatePolicy, verifyRelease } from '../app/update-feed.mjs';
import { createUpdater } from '../app/update-client.mjs';
import { UpdateGate } from '../app/update-gate.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
function fixture(t){
 const directory=mkdtempSync(join(tmpdir(),'desktop-feed-'));
 t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const key=generateKeyPairSync('ed25519'),now=Date.now(),artifact=Buffer.from('example installer');
 const pin={schema:1,feed:'https://example.invalid/linux-x64.json',channel:'stable',publicKey:key.publicKey.export({type:'spki',format:'pem'})};
 const sha256=createHash('sha256').update(artifact).digest('hex');
 const release={schema:1,product:'com.agentspaces.desktop',version:'1.0.1',channel:'stable',sequence:2,platform:'linux',arch:'x64',
  issuedAt:now-1000,expiresAt:now+60000,size:artifact.length,sha256,url:'https://example.invalid/agentspaces.tar.gz',stateSchema:1};
 const signed=(change={})=>{
  const bytes=Buffer.from(JSON.stringify({...release,...change}));
  return {payload:bytes.toString('base64'),signature:sign(null,bytes,key.privateKey).toString('base64')};
 };
 const context={platform:'linux',arch:'x64',currentVersion:'1.0.0'};
 const file=join(directory,'policy.json');writeFileSync(file,JSON.stringify(pin));
 return {directory,key,now,pin,sha256,artifact,signed,context,file,release};
}
test('release signing CLI uses a separately provisioned key and produces verified immutable metadata', t=>{
 const f=fixture(t),file=join(f.directory,'archive.tar.gz'),out=join(f.directory,'release.json'),privatePath=join(f.directory,'signer.pem');
 writeFileSync(file,f.artifact);
 writeFileSync(privatePath,f.key.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
 const args=[join(root,'scripts/sign-update.mjs'),'--artifact',file,'--url',f.release.url,'--version','1.0.1','--sequence','2','--platform','linux','--arch','x64','--channel','stable','--output',out];
 const options={env:{...process.env,AGENTSPACES_UPDATE_SIGNER_FILE:privatePath,AGENTSPACES_UPDATE_POLICY_FILE:f.file},stdio:'pipe'};
 execFileSync(process.execPath,args,options);
 assert.equal(verifyRelease(readUpdatePolicy(f.file,'linux'),JSON.parse(readFileSync(out)),f.context).sha256,f.sha256);
 assert.throws(()=>execFileSync(process.execPath,args,options));
 assert.equal(readFileSync(out,'utf8').includes('PRIVATE'),false);
});
test('signed updates reject hostile origins, substitutions, wrong systems, expired data and channel confusion',t=>{
 const f=fixture(t),policy=readUpdatePolicy(f.file,'linux');
 const release=verifyRelease(policy,f.signed(),f.context);
 assert.equal(release.version,'1.0.1');
 const forged=f.signed();forged.signature=f.signed({version:'1.0.2'}).signature;
 assert.throws(()=>verifyRelease(policy,forged,f.context));
 for(const change of [{platform:'darwin'},{arch:'arm64'},{sequence:0},{schema:2},{stateSchema:2},{channel:'preview'},{version:'1.0.1-rc.1'},{size:2**32},{expiresAt:f.now-10},{url:'https://other.invalid/installer.tar.gz'},{url:'https://test@example.invalid/installer.tar.gz'},{url:'http://example.invalid/pkg.tar.gz'}]){
  assert.throws(()=>verifyRelease(policy,f.signed(change),f.context),JSON.stringify(change));
 }
 assert.ok(compareVersion('1.0.0','1.0.0-rc.4')>0);
 assert.ok(compareVersion('1.0.0-alpha.11','1.0.0-alpha.9')>0);
 for(const change of [{feed:'http://example.invalid'},{secret:'no'},{publicKey:'not-a-key'}]){
  writeFileSync(f.file,JSON.stringify({...f.pin,...change}));
  assert.throws(()=>readUpdatePolicy(f.file,'linux'));
 }
});
test('no requests by default, automatic verified staging, restart replay protection, idle gate and post-download tamper check',async t=>{
 const f=fixture(t),requests=[];
 let envelope=f.signed(),busy=true,application=0;
 const gate=new UpdateGate({blockers:()=>busy?['embedded-native-process']:[]});
 const fetchImpl=async(url,options)=>{
  requests.push(url);assert.equal(options.redirect,'error');
  return new Response(url===f.pin.feed?JSON.stringify(envelope):f.artifact);
 };
 const make=()=>createUpdater({directory:f.directory,policy:f.pin,...f.context,fetchImpl,gate,prepareInstall:async()=>{application++;return {cancel(){},commit(){}}}});
 let updater=make();
 await updater.check();
 assert.deepEqual(requests,[]);
 await updater.setEnabled(true);
 assert.deepEqual(requests,[f.pin.feed,f.release.url]);
 assert.equal(updater.view().state,'ready');
 assert.equal(await updater.prepareExit(),false);assert.equal(gate.draining,false);
 assert.equal(application,0);
 updater.close();updater=make();
 assert.equal(updater.view().state,'ready');
 envelope=f.signed({sequence:1,version:'1.0.3'});
 await updater.check();assert.equal(updater.view().state,'failed');
 assert.equal(requests.length,3);
 envelope=f.signed({sequence:2,version:'1.0.4'});
 await updater.check();assert.equal(updater.view().state,'failed');
 envelope=f.signed({sequence:3,version:'1.0.2'});
 await updater.check();assert.equal(updater.view().state,'ready');
 busy=false;
 writeFileSync(join(f.directory,f.sha256+'.tar.gz'),'corrupt');
 assert.equal(await updater.prepareExit(),false);
 assert.equal(application,0);assert.equal(gate.draining,false);
 await updater.check();assert.equal(updater.view().state,'ready');
 assert.equal(await updater.prepareExit(),true);assert.equal(application,1);
 assert.equal(gate.status().committed,true);
 updater.close();
});
test('bounded staging rejects corrupt bytes, freezes highest sequence and leaves no runnable artifact',async t=>{
 const f=fixture(t);
 let response=f.signed();
 const u=createUpdater({directory:f.directory,policy:f.pin,...f.context,fetchImpl:async url=>url===f.pin.feed?Response.json(response):new Response('bad')});
 await u.setEnabled(true);assert.equal(u.view().state,'failed');
 assert.equal(existsSync(join(f.directory,f.sha256+'.tar.gz')),false);
 response=f.signed({sequence:1});await u.check();assert.equal(u.view().state,'failed');
 await u.setEnabled(false);assert.equal(u.view().state,'off');u.close();
});

test('an operation starting during preflight cancels authorization and a failed installer needs manual retry',async t=>{
 const f=fixture(t),envelope=f.signed();
 let running=false,cancelled=false,applied=0;
 const fetchImpl=async url=>url===f.pin.feed?Response.json(envelope):new Response(f.artifact);
 const make=gate=>createUpdater({directory:f.directory,policy:f.pin,...f.context,fetchImpl,gate,prepareInstall:async()=>{
   running=!cancelled;
   return {cancel(){cancelled=true;},commit(){applied++;}};
 }});
 const gate=new UpdateGate({blockers:()=>running?['work-board-saving']:[]});
 const first=make(gate);
 await first.setEnabled(true);
 assert.equal(await first.prepareExit(),false);assert.equal(cancelled,true);
 assert.equal(gate.draining,false);assert.equal(applied,0);
 running=false;
 assert.equal(await first.prepareExit(),true);assert.equal(applied,1);
 first.close();
 const restarted=make(new UpdateGate({blockers:()=>[]}));
 await restarted.start();
 assert.equal(restarted.view().state,'install-failed');
 assert.equal(await restarted.prepareExit(),false);
 assert.equal(applied,1);
 await restarted.retry();assert.equal(restarted.view().state,'ready');
 restarted.close();
});

test('turning off updates aborts a download, with no runnable files or automatic retry',async t=>{
 const f=fixture(t);
 let started;
 const downloading=new Promise(resolve=>started=resolve);
 const updater=createUpdater({directory:f.directory,policy:f.pin,...f.context,fetchImpl:async(url,{signal})=>{
  if(url===f.pin.feed)return Response.json(f.signed());
  started();
  return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));
 }});
 const check=updater.setEnabled(true);await downloading;
 await updater.setEnabled(false);await check;
 assert.equal(updater.view().state,'off');
 assert.equal(existsSync(join(f.directory,f.sha256+'.tar.gz')),false);
 updater.close();
});
test('a later launch reclaims old private runners and incomplete downloads without deleting unknown files',t=>{
 const f=fixture(t);
 const old=mkdtempSync(join(f.directory,'runner-'));
 const recent=mkdtempSync(join(f.directory,'runner-'));
 const unknown=mkdtempSync(join(f.directory,'runner-'));
 for(const dir of [old,recent,unknown])writeFileSync(join(dir,'node'),'runtime');
 writeFileSync(join(unknown,'extra'),'preserved');
 const partial=join(f.directory,f.sha256+'.tar.gz.7500ca78-466f-45a0-8c12-3ee58619e4d7.part');
 writeFileSync(partial,'unfinished');
 const yesterday=new Date(f.now-2*86400000);
 for(const path of [partial,old,unknown])utimesSync(path,yesterday,yesterday);
 const updater=createUpdater({directory:f.directory,policy:f.pin,...f.context});
 updater.close();
 assert.equal(existsSync(old),false);
 assert.equal(existsSync(partial),false);
 assert.equal(readFileSync(join(unknown,'extra'),'utf8'),'preserved');
 assert.equal(readFileSync(join(recent,'node'),'utf8'),'runtime');
 const settings=join(f.directory,'settings.json');
 writeFileSync(settings,JSON.stringify({schema:1,enabled:true,highest:{sequence:20,hash:f.sha256,version:'1.0.1'}}));
 assert.throws(()=>createUpdater({directory:f.directory,policy:f.pin,...f.context}),/Invalid update sequence/);
});

test('Windows and Mac release metadata requires the corresponding pinned publisher and package format',t=>{
 const f=fixture(t);
 for(const [platform,publisher,suffix] of [['win32','a'.repeat(64),'.exe'],['darwin','TEAM123456','.dmg']]){
  const context={platform,arch:'x64'};
  const policy={...f.pin,publisher};
  const envelope=f.signed({platform,url:'https://example.invalid/agentspaces'+suffix});
  assert.equal(verifyRelease(policy,envelope,context).platform,platform);
  assert.throws(()=>verifyRelease(f.pin,envelope,context));
  assert.throws(()=>verifyRelease({...policy,publisher:'unverified'},envelope,context));
  assert.throws(()=>verifyRelease(policy,f.signed({platform}),context));
  assert.throws(()=>verifyRelease(policy,envelope,{...context,arch:'arm64'}));
 }
});

test('packaged preflight binds the adjacent runtime manifest when no source lockfile ships',async t=>{
 const {candidateFingerprint}=await import('../app/update-preflight.mjs');
 const f=fixture(t),root=join(f.directory,'app');
 for(const name of ['app','scripts','ui'])mkdirSync(join(root,name),{recursive:true});
 writeFileSync(join(root,'package.json'),'{}');
 assert.throws(()=>candidateFingerprint(root),/preflight_build_identity_missing/);
 const manifest=join(f.directory,'runtime','build-manifest.json');
 mkdirSync(join(f.directory,'runtime'));
 writeFileSync(manifest,'{"schema":1}');
 const a=candidateFingerprint(root);
 writeFileSync(manifest,'{"schema":1,"version":"1.0.1"}');
 assert.notEqual(a,candidateFingerprint(root));
});
