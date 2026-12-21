// Owner-run installer for one explicitly selected local stdio client. Never
// edits a provider's settings and never exposes a bearer token on stdout.
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,lstat,readFile,rename,rm,rmdir,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {reviewClients} from '../app/antigravity-reviews.mjs';
import {assertUnlinkedParents} from '../app/native-connections.mjs';
import {privateFile} from '../app/native-session-hook.mjs';
import {protectStateDirectory} from '../app/state-security.mjs';

const usage=[
  'node scripts/pair-review-client.mjs --client ID --state PRIVATE_STATE [--label NAME] [--unpair]',
  'IDs: '+Object.keys(reviewClients).join(', '),
  'Requires an active local profile. Use AGENTSPACES_STATE instead of --state if set.',
  'Prints a local MCP launch fragment. No third-party settings are changed.',
].join('\n');
const digest=t=>createHash('sha256').update(t).digest('hex');
const validToken=t=>typeof t==='string'&&/^agreview_[a-f0-9]{64}$/.test(t);
const privateOptions={mode:0o600,flag:'wx'};
const fail=msg=>{throw Object.assign(Error(msg),{safe:true});};
async function post(runtime,path,data,token=runtime.admin){
  const res=await fetch(runtime.address+path,{
    method:data===undefined?'GET':'POST',signal:AbortSignal.timeout(10000),redirect:'error',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:data===undefined?undefined:JSON.stringify(data),
  });
  if(!res.ok)fail('Companion refused this operation. Check the active profile and device.');
  return res.json();
}
async function main(){
  const {values}=parseArgs({options:{
    help:{type:'boolean'},client:{type:'string'},state:{type:'string'},label:{type:'string'},unpair:{type:'boolean'},
  }});
  if(values.help){console.log(usage);return;}
  const {client,unpair}=values,state=values.state??process.env.AGENTSPACES_STATE;
  if(!state||!client||!Object.hasOwn(reviewClients,client))fail(usage);
  const runtime=await privateFile(resolve(state,'runtime.json'));
  if(!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(runtime.address??'')||
      !/^[a-f0-9]{64}$/.test(runtime.admin??'')||!Number.isSafeInteger(runtime.pid)||
      !/^[a-f0-9]{32}$/.test(runtime.instance??''))fail('A private local companion is required.');
  const health=await post(runtime,'/api/health');
  if(health.status!=='running'||health.instance!==runtime.instance||health.pid!==runtime.pid)fail('Companion changed. Check its status first.');
  const dir=join(homedir(),'.agentspaces-desktop','review-clients'),base=join(dir,client);
  const config=join(base,'device.json'),entry=join(base,'mcp.mjs'),marker=join(base,'pairing-id');
  assertUnlinkedParents(base);
  const existing=await lstat(base).catch(err=>{if(err.code!=='ENOENT')throw err;});
  const unpairDevice=token=>post(runtime,'/api/antigravity/unpair-device',{deviceId:digest(token)});
  const verify=async token=>{
    const status=await post(runtime,'/api/antigravity/reviews/status',{},token);
    if(status.client!==client||status.connected!==true||status.threadRegistered!==false||status.wake!==false)
      fail('The companion did not verify the selected review client. Check the installed version.');
  };
  const data=token=>JSON.stringify({address:runtime.address,token,client});
  const adapter=await readFile(new URL('./antigravity-mcp.mjs',import.meta.url));
  if(existing){
    const saved=await privateFile(config);
    if(!validToken(saved.token)||saved.client!==client||(await lstat(marker)).isSymbolicLink()||
      (await readFile(marker,'utf8'))!==digest(saved.token))fail('The saved pairing could not be verified.');
    if(unpair){
      await unpairDevice(saved.token);
      for(const file of [config,entry,marker])await rm(file,{force:true});
      await rmdir(base);
      console.log(JSON.stringify({client,status:'unpaired'}));return;
    }
    await verify(saved.token);
    // Refresh our private launch adapter and address on explicit setup only.
    for(const [file,bytes] of [[entry,adapter],[config,data(saved.token)]]){
      const temp=file+'.'+randomUUID()+'.tmp';
      await writeFile(temp,bytes,privateOptions);await rename(temp,file);
    }
  }else{
    if(unpair)fail('No managed pairing for this client on this computer.');
    await mkdir(dir,{recursive:true,mode:0o700});
    const temp=await mkdtemp(join(dir,'.pair-'));
    let issued;
    try{
      protectStateDirectory(temp);
      await writeFile(join(temp,'mcp.mjs'),adapter,privateOptions);
      const response=await post(runtime,'/api/antigravity/pair-device',{client,label:values.label??reviewClients[client]});
      if(!validToken(response.token))fail('Missing review device token.');
      issued=response.token;
      await verify(issued);
      await writeFile(join(temp,'device.json'),data(issued),privateOptions);
      await writeFile(join(temp,'pairing-id'),digest(issued),privateOptions);
      await rename(temp,base);
    }catch(error){
      if(issued)await unpairDevice(issued).catch(()=>{process.stderr.write('Check the companion for a pending pairing before retrying.\n');});
      await rm(temp,{recursive:true,force:true});throw error;
    }
  }
  console.log(JSON.stringify({mcpServers:{'agentspaces-reviews':{command:process.execPath,args:[entry,config]}}},null,2));
}
main().catch(e=>{console.error(e?.safe?e.message:'Setup incomplete. Check the private state directory, running companion and local client folder.');process.exitCode=1;});
