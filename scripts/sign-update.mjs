// Offline release tooling. No private material, paths or source environment are
// included in the signed envelope. Publication is a separate operator action.
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync, lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readUpdatePolicy, sha256File, verifyRelease } from '../app/update-feed.mjs';
try {
  const config = ['platform','arch','channel','version','sequence','url','artifact','output'];
  const {values}=parseArgs({options:Object.fromEntries(config.map(k=>[k,{type:'string'}]))});
  if (config.some(name=>!values[name]) || !/^[1-9]\d*$/.test(values.sequence)) throw Error();
  const {platform,arch,channel,version,url}=values;
  const keyPath=process.env.AGENTSPACES_UPDATE_SIGNER_FILE;
  const policy=readUpdatePolicy(process.env.AGENTSPACES_UPDATE_POLICY_FILE,platform);
  const repo=fileURLToPath(new URL('../',import.meta.url));
  const rel=relative(realpathSync(repo),realpathSync(keyPath));
  const info=lstatSync(keyPath);
  if(!isAbsolute(keyPath)||(!isAbsolute(rel)&&rel!=='..'&&!/^\.\.[\\/]/.test(rel))||!info.isFile()||info.nlink!==1||info.size>8192 ||
     process.platform!=='win32' && (info.uid!==process.getuid() || (info.mode&0o077))) throw Error();
  const privateKey=createPrivateKey(readFileSync(keyPath));
  if(privateKey.asymmetricKeyType!=='ed25519')throw Error();
  const size=lstatSync(values.artifact).size;
  const sha256=await sha256File(values.artifact,size);
  const issuedAt=Date.now();
  const payload=Buffer.from(JSON.stringify({schema:1,product:'com.agentspaces.desktop',channel,platform,arch,version,
    sequence:Number(values.sequence),url,size,sha256,issuedAt,expiresAt:issuedAt+14*86400000,stateSchema:1}));
  const envelope={payload:payload.toString('base64'),signature:sign(null,payload,privateKey).toString('base64')};
  verifyRelease(policy,envelope,{platform,arch});
  writeFileSync(values.output,JSON.stringify(envelope)+'\n',{flag:'wx',mode:0o644,flush:true});
  console.log('Signed and verified '+platform+'/'+arch+' '+version+' release sequence '+values.sequence+'.');
} catch {
  console.error('Update signing failed. Verify the private key permissions, pinned policy, same-origin HTTPS artifact, version, sequence and new output path.');
  process.exitCode=1;
}
