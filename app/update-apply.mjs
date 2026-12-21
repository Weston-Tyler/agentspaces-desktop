// Signed installers only. This file also runs under the packaged Node runtime
// outside the old installation, so Windows can preserve its busy-process guard.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { join, dirname, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFileSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { artifactSuffix, compareVersion, sha256File, verifyRelease } from './update-feed.mjs';

const run = promisify(execFile);
const command = (file,args,options={}) => run(file,args,{windowsHide:true,maxBuffer:1024*1024,...options});
function privateEnvironment(){
  const env={};
  for(const k of ['SystemRoot','WINDIR','PROGRAMFILES','PROGRAMFILES(X86)','ProgramW6432','ComSpec','USERPROFILE',
    'APPDATA','LOCALAPPDATA','ProgramData','TEMP','TMP','HOME','TMPDIR','XDG_DATA_HOME','AGENTSPACES_PORT'])
    if(process.env[k])env[k]=process.env[k];
  env.PATH=process.platform==='win32'?join(env.SystemRoot,'System32'):'/usr/bin:/bin:/usr/sbin:/sbin';
  return env;
}
function requireFile(path){if(!lstatSync(path).isFile())throw Error('Invalid package file');}
async function requireWindowsSigner(target,publisher) {
  const script=[
    "$ErrorActionPreference='Stop'",
    '$s=Get-AuthenticodeSignature -LiteralPath $env:AS_INSTALL_PATH',
    "if ($s.Status -ne 'Valid' -or !$s.TimeStamperCertificate) {exit 2}",
    "$sha=[Security.Cryptography.SHA256]::Create()",
    "$pin=[BitConverter]::ToString($sha.ComputeHash($s.SignerCertificate.RawData)).Replace('-','')",
    'if ($pin -ne $env:AS_PUBLISHER) {exit 3}',
  ].join(';');
  await command(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script],{timeout:60000,env:{...privateEnvironment(),AS_INSTALL_PATH:target,AS_PUBLISHER:publisher}});
}
async function verifyMacApplication(path,publisher,version){
  await command('/usr/bin/codesign',['--verify','--deep','--strict',
    '-R=anchor apple generic and identifier "com.agentspaces.desktop" and certificate leaf[subject.OU] = "'+publisher+'"',path]);
  await command('/usr/sbin/spctl',['--assess','--type','execute',path]);
  verifyBuild(join(path,'Contents','Resources'),version);
}
function verifyBuild(resources,version){
  const file=join(resources,'runtime','build-manifest.json');
  requireFile(file);
  const record=JSON.parse(readFileSync(file,'utf8'));
  if(record.schema!==1 || record.platform!==process.platform || record.architecture!==process.arch || record.version!==version)
    throw Error('Installer version or platform differs from signed release');
}
async function installMac({target,policy,directory,application},version){
  if (basename(application)!=='AgentSpaces Desktop.app' || !lstatSync(application).isDirectory() || application.startsWith('/Volumes/'))
    throw Error('A writable installed Mac application is required');
  await command('/usr/bin/codesign',['--verify','--strict',target]);
  await command('/usr/sbin/spctl',['--assess','--type','open','--context','context:primary-signature',target]);
  const mount=mkdtempSync(join(directory,'volume-'));
  const stage=application+'.new-'+randomUUID()+'.app',previous=application+'.prior-'+randomUUID();
  let mounted=false;
  try{
    await command('/usr/bin/hdiutil',['attach','-nobrowse','-readonly','-noautoopen','-mountpoint',mount,target]);
    mounted=true;
    const bundle=join(mount,'AgentSpaces Desktop.app');
    if(!lstatSync(bundle).isDirectory())throw Error('No installed application');
    await verifyMacApplication(bundle,policy.publisher,version);
    await command('/usr/bin/ditto',[bundle,stage]);
    await verifyMacApplication(stage,policy.publisher,version);
    renameSync(application,previous);
    try{renameSync(stage,application);}catch(error){renameSync(previous,application);throw error;}
  } finally {
    if(mounted)await command('/usr/bin/hdiutil',['detach',mount]);
    // Never recursively remove a mount point.
    if(existsSync(mount))rmdirSync(mount);
    if(existsSync(stage))rmSync(stage,{recursive:true,force:true});
  }
}
async function installLinux({target,directory},version){
  const extracted=mkdtempSync(join(directory,'unpack-'));
  try{
    await command('/usr/bin/tar',['--extract','--gzip','--no-same-owner','--no-same-permissions','--file',target,'--directory',extracted]);
    const contents=readdirSync(extracted);
    const root=contents.length===1&&lstatSync(join(extracted,contents[0])).isDirectory()?join(extracted,contents[0]):extracted;
    verifyBuild(join(root,'resources'),version);
    const path=join(root,'resources','app','scripts','install-linux.mjs');
    requireFile(path);
    // Use the previous runtime to invoke the existing per-user installer.
    // It preserves the old version and only replaces the launcher after copy.
    await command(process.execPath,[path],{env:privateEnvironment()});
  }finally{rmSync(extracted,{recursive:true,force:true});}
}
export async function checkPackage(input){
  const {policy,envelope,currentVersion,directory,target}=input;
  const release=verifyRelease(policy,envelope,{platform:process.platform,arch:process.arch});
  if(compareVersion(release.version,currentVersion)<=0 ||
     target!==join(directory,release.sha256+artifactSuffix(process.platform)) ||
     await sha256File(target,release.size)!==release.sha256)throw Error('Update changed or expired');
  if(process.platform==='win32')await requireWindowsSigner(target,policy.publisher);
  return release;
}
export async function applyPackage(input) {
  const release=await checkPackage(input);
  if(process.platform==='linux')return installLinux(input,release.version);
  if(process.platform==='darwin')return installMac(input,release.version);
  if(process.platform==='win32'){
    // The signed installer independently checks existing processes and ports.
    // It never kills the active application to force an upgrade.
    return command(input.target,['/S'],{env:privateEnvironment()});
  }
  throw Error('Unsupported platform');
}

function parentGone(pid) {
  try{ process.kill(pid,0);return false; }
  catch(error){return error.code==='ESRCH';}
}
async function complete(input){
  if(!Number.isSafeInteger(input.pid)||input.pid<1)throw Error('Parent identity missing');
  for(let i=0;i<240&&!parentGone(input.pid);i++)await wait(250);
  if(!parentGone(input.pid))throw Error('Application is still running');
  await applyPackage(input);
}
function helper(){
  const stop=setTimeout(()=>process.exit(1),120000);
  let request;
  process.once('message',async input=>{
    try{
      await checkPackage(input);
      process.once('message',message=>{
        if(message!=='commit')process.exit(1);
        request=input;clearTimeout(stop);
        process.disconnect();
        complete(request).catch(()=>{process.exitCode=1;});
      });
      process.send('ready');
    }catch{process.exit(1);}
  });
  process.on('disconnect',()=>{if(!request)process.exit(1);});
}
if(process.send&&process.argv[2]==='--apply-staged-release'&&resolve(process.argv[1])===fileURLToPath(import.meta.url))helper();

// The approval signal travels over this private IPC channel only after the
// update gate's final idle check. No launch or run command comes from the feed.
export async function armInstaller(input,resources){
  const runner=mkdtempSync(join(input.directory,'runner-'));
  const node=process.platform==='win32'?'node.exe':'node';
  const runtime=join(resources,'runtime',node);
  const worker=join(runner,node);
  copyFileSync(runtime,worker);
  for(const file of ['update-apply.mjs','update-feed.mjs'])
    copyFileSync(fileURLToPath(new URL(file,import.meta.url)),join(runner,file));
  const child=spawn(worker,[join(runner,'update-apply.mjs'),'--apply-staged-release'],{
    cwd:runner,env:privateEnvironment(),stdio:['ignore','ignore','ignore','ipc'],windowsHide:true,detached:true,
  });
  const cancel=()=>{if(child.connected)child.disconnect();child.unref();};
  try{
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('Update helper unavailable')),90000);
      function done(error){clearTimeout(timeout);if(error)reject(error);else resolve();}
      child.once('error',done);
      child.once('exit',()=>done(Error('Update helper exited')));
      child.once('message',message=>done(message==='ready'?null:Error('Invalid update confirmation')));
      child.send({...input,pid:process.pid,application:dirname(dirname(resources))},error=>{if(error)done(error);});
    });
    return {cancel,commit(){
      if(child.connected)child.send('commit',()=>{});
      child.unref();child.channel?.unref();
    }};
  }catch(error){cancel();throw error;}
}
