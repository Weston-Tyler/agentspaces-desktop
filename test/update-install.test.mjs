import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:https';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { desktopUpdates } from '../app/update-menu.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
test('a window attached to an external service has no installer authority',()=>{
 const menu=desktopUpdates({app:{isPackaged:true},resources:root,companion:{},onChange(){},showMessage(){}});
 assert.equal(menu.ready(),false);assert.equal(menu.menu().submenu[0].enabled,false);
 assert.match(menu.menu().submenu[0].label,/separate service/);
});
test('full Linux upgrade uses disposable HTTPS, Ed25519 metadata, idle lease, exit helper and per-user installer only', {
 skip:process.platform!=='linux'||!existsSync('/usr/bin/openssl'),timeout:90000,
},async t=>{
 const temp=mkdtempSync(join(tmpdir(),'as-upgrade-'));
 t.after(()=>rmSync(temp,{recursive:true,force:true}));
 const stage=join(temp,'app'),resources=join(temp,'resources'),home=join(temp,'owner'),appData=join(home,'data');
 for(const path of [join(stage,'resources','app','scripts'),join(stage,'resources','runtime'),join(resources,'runtime'),appData])mkdirSync(path,{recursive:true,mode:0o700});
 const archive=join(temp,'application.tar.gz'),feed=join(temp,'linux.json');
 const key=join(temp,'key.pem'),cert=join(temp,'cert.pem'),signer=join(temp,'publisher.pem'),policy=join(resources,'update-policy.json');
 execFileSync('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert],{stdio:'ignore'});
 const hits=[];
 const server=createServer({key:readFileSync(key),cert:readFileSync(cert)},(req,res)=>{
  hits.push([req.url,req.headers.authorization,req.headers.cookie]);
  if(!['/linux.json','/application.tar.gz'].includes(req.url)){res.writeHead(404);res.end();return;}
  res.end(readFileSync(req.url==='/linux.json'?feed:archive));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>server.close());
 const origin='https://127.0.0.1:'+server.address().port;
 const pair=generateKeyPairSync('ed25519');
 writeFileSync(signer,pair.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
 writeFileSync(policy,JSON.stringify({schema:1,feed:origin+'/linux.json',channel:'stable',publicKey:pair.publicKey.export({type:'spki',format:'pem'})}));
 copyFileSync(process.execPath,join(resources,'runtime','node'));
 copyFileSync(join(root,'scripts','install-linux.mjs'),join(stage,'resources','app','scripts','install-linux.mjs'));
 writeFileSync(join(stage,'resources','runtime','build-manifest.json'),JSON.stringify({schema:1,platform:'linux',architecture:process.arch,version:'1.2.4'}));
 const binary=join(stage,'agentspaces-desktop');
 writeFileSync(binary,'Synthetic installer marker. Never execute.');
 const installed=join(home,'.local','opt','agentspaces-desktop','1.2.4','agentspaces-desktop');
 const prior=join(home,'.local','opt','agentspaces-desktop','1.2.3');mkdirSync(prior,{recursive:true});
 writeFileSync(join(prior,'previous'),'old version');
 execFileSync('/usr/bin/tar',['-czf',archive,'-C',temp,'app']);
 execFileSync(process.execPath,[join(root,'scripts/sign-update.mjs'),'--platform','linux','--arch',process.arch,'--version','1.2.4','--sequence','4','--channel','stable','--artifact',archive,'--url',origin+'/application.tar.gz','--output',feed],
   {env:{...process.env,AGENTSPACES_UPDATE_POLICY_FILE:policy,AGENTSPACES_UPDATE_SIGNER_FILE:signer}});
 const child=`
  import assert from 'node:assert/strict';
  import {existsSync} from 'node:fs';
  import {join} from 'node:path';
  import {desktopUpdates} from './app/update-menu.mjs';
  import {Store} from './app/store.mjs';
  import {UpdateGate} from './app/update-gate.mjs';
  const root=process.env.HOME;
  const ownedRoot=join(root,'workspace');
  new Store(ownedRoot).save();
  let active=true;
  const gate=new UpdateGate({blockers:()=>active?['request-in-progress']:[]});
  const client=desktopUpdates({app:{isPackaged:true,getAppPath:()=>process.cwd(),getVersion:()=>'1.2.3',getPath:()=>join(root,'user')},
    resources:join(root,'..','resources'),ownedRoot,companion:{updateGate:gate},onChange(){},showMessage(){}});
  client.start();
  const toggle=client.menu().submenu.find(i=>i.type==='checkbox');
  assert.equal(toggle.checked,false);
  toggle.click();
  for(let i=0;i<450&&!client.ready();i++)await new Promise(r=>setTimeout(r,40));
  assert.equal(client.ready(),true,client.menu().submenu[0].label);
  assert.equal(await client.prepareExit(),false);
  assert.equal(gate.draining,false);
  active=false;
  assert.ok(await client.prepareExit());
  assert.equal(gate.status().committed,true);
  assert.equal(existsSync(join(root,'.local','opt','agentspaces-desktop','1.2.4')),false);
  client.close();
 `;
 await promisify(execFile)(process.execPath,['--input-type=module','-e',child],{
  cwd:root,timeout:55000,env:{HOME:home,PATH:'/usr/bin:/bin',XDG_DATA_HOME:appData,NODE_EXTRA_CA_CERTS:cert}
 });
 const launcher=join(appData,'applications','com.agentspaces.desktop.desktop');
 for(let i=0;i<220&&!existsSync(launcher);i++)await wait(100);
 assert.equal(readFileSync(launcher,'utf8').includes(installed),true);
 assert.equal(createHash('sha256').update(readFileSync(installed)).digest('hex'),createHash('sha256').update(readFileSync(binary)).digest('hex'));
 assert.equal(readFileSync(join(prior,'previous'),'utf8'),'old version');
 assert.deepEqual(hits,[['/linux.json',undefined,undefined],['/application.tar.gz',undefined,undefined]]);
});
