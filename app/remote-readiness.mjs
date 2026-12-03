import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isIP } from 'node:net';
import { SSH_ALIAS } from './remote-host.mjs';
const exec=promisify(execFile);
const bounded=async(cmd,args)=>(await exec(cmd,args,{timeout:7000,maxBuffer:8192,windowsHide:true})).stdout;
// Owner-initiated only. No user-supplied destination, enrollment, or model call.
function sshFailure(error) {
  if(error?.code===127)return 'node-not-found';
  if(error?.code!==255)return 'check-failed';
  for(const [pattern,label] of [[/could not resolve hostname/i,'name-unresolved'],[/host key verification failed|host identification has changed/i,'host-key-unverified'],[/permission denied/i,'ssh-auth-denied']]){
    if(pattern.test(String(error.stderr??'')))return label;
  }
  return 'ssh-unavailable';
}
export async function checkRemoteReadiness(run=bounded){
  const [vpn,ssh]=await Promise.allSettled([
    run('tailscale',['ip','-4']),
    run('ssh',['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','ConnectTimeout=4',SSH_ALIAS,'node --version'])
  ]);
  return {
    tailscale:vpn.status==='fulfilled' && isIP(vpn.value.trim())===4?'local-address-present':'unconfirmed',
    sshNode:ssh.status==='fulfilled'?(/^v\d+\.\d+\.\d+$/.test(ssh.value.trim())?'ready':'unexpected-node-response')
      :sshFailure(ssh.reason)
  };
}
