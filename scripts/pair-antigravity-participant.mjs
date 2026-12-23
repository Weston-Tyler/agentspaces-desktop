// Run by the owner. Only a public key crosses to the companion. The return
// capability is registration-only and must travel over an authenticated route.
import {createPublicKey, generateKeyPairSync} from 'node:crypto';
import {accessSync, constants, lstatSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, isAbsolute, join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {ensureAutomaticRuntime} from '../app/native-auto-install.mjs';
import {assertUnlinkedParents} from '../app/native-connections.mjs';
import {assertPrivateAntigravityPaths} from '../app/antigravity-hook.mjs';
import {privateFile} from '../app/native-session-hook.mjs';
import {protectStateDirectory} from '../app/state-security.mjs';

const help = [
  'On the client: --prepare',
  'On the primary: --issue --state PRIVATE_STATE --host LABEL --public-key KEY --destination NEW_PRIVATE_DIRECTORY',
  'On the client: --accept --address LOOPBACK_URL --native ABSOLUTE_EXECUTABLE [--native ANOTHER] < registration.json',
  'Use one device per host. Do not share credentials with a model or save them in a checkout.',
].join('\n');
const requireValue = ok => {if(!ok) throw Error('Invalid pairing');};
const path = join(homedir(),'.agentspaces-desktop-native','automatic','antigravity');
const key = join(path,'hook-key.pem');
const fresh = {mode:0o600,flag:'wx'};
const loopback = s => typeof s==='string' && /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(s) && !!new URL(s).port;
const token = s => typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
const publicPart = () => {
  assertPrivateAntigravityPaths([path,key]);
  const pub=createPublicKey(readFileSync(key));
  requireValue(pub.asymmetricKeyType==='ed25519');
  return pub.export({type:'spki',format:'der'}).toString('base64');
};
async function issue(v) {
  requireValue(v.state && v.host && v['public-key'] && isAbsolute(v.destination));
  const folder=resolve(v.destination);
  assertUnlinkedParents(folder);
  requireValue(!lstatSync(folder,{throwIfNoEntry:false}));
  const runtime=await privateFile(resolve(v.state,'runtime.json'));
  requireValue(loopback(runtime.address) && token(runtime.admin));
  const request=async(route,body)=>{
    const response=await fetch(runtime.address+route,{
      method:body?'POST':'GET',signal:AbortSignal.timeout(10000),redirect:'error',
      headers:{Authorization:'Bearer '+runtime.admin,'Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined,
    });
    requireValue(response.ok);
    return response.json();
  };
  const status=await request('/api/health');
  requireValue(status.status==='running' && status.instance===runtime.instance && status.pid===runtime.pid);
  protectStateDirectory(folder);
  assertPrivateAntigravityPaths([folder]);
  const hookKey=v['public-key'];
  const reply=await request('/api/native/antigravity/setup',{host:v.host,hookKey});
  requireValue(reply.host===v.host && reply.provider==='antigravity' && token(reply.token));
  writeFileSync(join(folder,'registration.json'),JSON.stringify({...reply,hookKey,authority:new URL(runtime.address).host}),fresh);
  console.log('Registration saved in the new private directory.');
}
async function main(){
  const {values:v}=parseArgs({options:{help:{type:'boolean'},prepare:{type:'boolean'},issue:{type:'boolean'},accept:{type:'boolean'},
    state:{type:'string'},host:{type:'string'},'public-key':{type:'string'},destination:{type:'string'},
    native:{type:'string',multiple:true},address:{type:'string'}}});
  if(v.help){console.log(help);return;}
  requireValue([v.issue,v.accept,v.prepare].filter(Boolean).length===1);
  if(v.issue)return issue(v);
  requireValue(['linux','win32'].includes(process.platform));
  assertUnlinkedParents(path);
  if(v.prepare){
    ensureAutomaticRuntime(join(homedir(),'.agentspaces-desktop-native','automatic'));
    if(!lstatSync(path,{throwIfNoEntry:false}))protectStateDirectory(path);
    assertPrivateAntigravityPaths([path]);
    requireValue(!lstatSync(join(path,'device.json'),{throwIfNoEntry:false}));
    if(!lstatSync(key,{throwIfNoEntry:false})){
      const {privateKey}=generateKeyPairSync('ed25519');
      writeFileSync(key,privateKey.export({type:'pkcs8',format:'pem'}),fresh);
    }
    console.log(publicPart());return;
  }
  requireValue(!process.stdin.isTTY && loopback(v.address) && v.native?.length && v.native.length<=16);
  const pins=v.native.map(path=>{
    requireValue(isAbsolute(path));
    const name=realpathSync.native(path);
    accessSync(name, constants.X_OK);
    requireValue(lstatSync(name).isFile() && /^(agy|antigravity(?:[ -]ide)?|language_server(?:_(?:windows|linux)_(?:x64|arm|arm64))?)(\.exe)?$/i.test(basename(name)));
    return name;
  });
  let input='';
  for await(const chunk of process.stdin){input+=chunk;requireValue(input.length<=4096);}
  const device=JSON.parse(input);
  requireValue(device.hookKey===publicPart() && device.provider==='antigravity' && token(device.token) &&
    typeof device.host==='string' && /^[a-z0-9][a-z0-9._-]{0,99}$/i.test(device.host));
  requireValue(typeof device.authority==='string' && loopback('http://'+device.authority));
  const [nativeExecutable,...nativeExecutables]=pins;
  const config={schemaVersion:1,provider:device.provider,host:device.host,token:device.token,
    nativeExecutable,nativeExecutables,address:v.address,authority:device.authority};
  writeFileSync(join(path,'device.json'),JSON.stringify(config),fresh);
  console.log('Participant device saved. Preview the native settings before installing.');
}
main().catch(()=>{console.error('Pairing refused. Verify the host, key, loopback service and private file permissions. Existing files are preserved.');process.exitCode=1;});
