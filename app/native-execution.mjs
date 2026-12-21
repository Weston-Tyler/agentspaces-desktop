import {executesHere,sshAliasForHost} from './remote-host.mjs';
import {hostOS} from './platform.mjs';
import {addNativeToolPaths} from './native-tool-path.mjs';
// Only executable discovery, not provider credentials or conversation files.
export const nativePathPrelude = `{const {readdirSync,existsSync,statSync}=await import('node:fs');const {homedir}=await import('node:os');const {join,dirname,delimiter}=await import('node:path');(${addNativeToolPaths.toString()})();}\n`;
export function nativeExecution(host, provider, args) {
  if (!['codex','claude'].includes(provider) || !Array.isArray(args) || args.some(a=>typeof a!=='string'||a.includes('\0'))) throw Error('Invalid native executable request');
  if (executesHere(host)) return {file:provider,args};
  if (hostOS(host) !== 'Windows') return {file:'ssh',args:[sshAliasForHost(host),provider,...args]};
  // The encoded static launcher avoids Windows shell interpolation of cwd/input.
  // Actual RPC/model input continues over stdin, never through shell arguments.
  const script=nativePathPrelude+`const {spawn}=await import('node:child_process');const c=spawn(${JSON.stringify(provider)},${JSON.stringify(args)},{stdio:'inherit',windowsHide:true});c.on('error',()=>process.exit(127));c.on('close',code=>process.exit(code??1));`;
  const encoded=Buffer.from(script).toString('base64');
  return {file:'ssh',args:[sshAliasForHost(host),`node --input-type=module -e "(new (Object.getPrototypeOf(async function(){}).constructor)(Buffer.from('${encoded}','base64').toString()))()"`]};
}
