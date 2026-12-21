// This is not a source host registry. These aliases can only be used by the
// owner-facing app inventory, never by native routing, grants or file sharing.
import {createHash} from 'node:crypto';
import {openSync,closeSync,readFileSync,lstatSync,fstatSync,constants} from 'node:fs';
import {dirname,isAbsolute,join} from 'node:path';
import {homedir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {REMOTE_HOST, SSH_ALIAS} from './remote-host.mjs';

export function inventoryScope(index){
  const p=index?.profile;
  if(!p?.active||p.projectOnly||index.fixture||!p.id||!p.account)return null;
  return createHash('sha256').update(JSON.stringify(['app-inventory-v1',p.id,p.account])).digest('hex');
}
const label=v=>typeof v==='string'&&/^[a-z0-9][a-z0-9._-]{0,62}$/i.test(v);
function check(ok){if(!ok)throw Error('Check the private inventory file and its permissions.');}

export async function readInventoryHosts(file=join(homedir(),'.agentspaces-desktop','inventory-hosts.json')){
  check(isAbsolute(file));
  let stat;
  try{stat=lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  check(stat.isFile()&&stat.nlink===1&&stat.size<=8192);
  for(let part=dirname(file);;part=dirname(part)){
    check(!lstatSync(part).isSymbolicLink());
    try{lstatSync(join(part,'.git'));check(false);}catch(e){if(e.code!=='ENOENT')throw e;}
    if(dirname(part)===part)break;
  }
  if(process.platform==='win32'){
    // Fail closed on unreadable ACLs or access by other users.
    const verify=[
      "$ErrorActionPreference='Stop'",
      "$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
      "$acl=Get-Acl -LiteralPath $env:AS_INVENTORY_PRIVATE_FILE",
      "if($acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $sid){exit 1}",
      "foreach($a in $acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])){if($a.AccessControlType -eq 'Allow' -and $a.IdentityReference.Value -notin @($sid,'S-1-5-18','S-1-5-32-544')){exit 1}}"
    ].join(';');
    await promisify(execFile)(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',verify],{timeout:3000,maxBuffer:8192,windowsHide:true,env:{...process.env,AS_INVENTORY_PRIVATE_FILE:file}});
  }
  const fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  let data;
  try{
    const actual=fstatSync(fd);
    check(actual.isFile()&&actual.ino===stat.ino&&actual.dev===stat.dev&&actual.nlink===1&&actual.size<=8192);
    if(process.platform!=='win32')check(actual.uid===process.getuid()&&(actual.mode&0o777)===0o600);
    data=JSON.parse(readFileSync(fd,'utf8'));
  }finally{closeSync(fd);}
  check(data?.schema===1&&Object.keys(data).length===3&&typeof data.scope==='string'&&/^[a-f0-9]{64}$/.test(data.scope)&&Array.isArray(data.hosts)&&data.hosts.length<=16);
  const reserved=['local','localhost','127.0.0.1',REMOTE_HOST.toLowerCase(),SSH_ALIAS.toLowerCase()];
  const ids=new Set(reserved),aliases=new Set(reserved);
  for(const h of data.hosts){
    check(h&&Object.keys(h).length===2&&label(h.id)&&label(h.sshAlias));
    const id=h.id.toLowerCase(),alias=h.sshAlias.toLowerCase();
    check(!ids.has(id)&&!aliases.has(alias));ids.add(id);aliases.add(alias);
  }
  return data;
}

export function inventorySshArgs(alias){
  check(label(alias));
  return ['-T','-n','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes',
    '-o','ForwardAgent=no','-o','ForwardX11=no','-o','PermitLocalCommand=no','-o','ConnectTimeout=4',
    '-o','ControlPath=none','-o','RemoteCommand=none','-s',alias,'agentspaces-inventory-v1'];
}
