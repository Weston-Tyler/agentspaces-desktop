import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import {privateWindowPolicy,clientOnly,createCompanionPicker} from '../app/companion-picker.mjs';

test('a client without a working locator never starts another primary',()=>{
  assert.ok(clientOnly('client',[],false));
  assert.ok(clientOnly('primary',['--connect-computer'],true));
  assert.ok(!clientOnly('client',[],true));
  assert.ok(!clientOnly('primary',[],false));
});

test('only the private viewer can send the link header to its one loopback origin',()=>{
  const policy=privateWindowPolicy('http://127.0.0.1:1234','anonymous',17);
  const details={url:'http://127.0.0.1:1234/api/state',webContentsId:17,requestHeaders:{'X-AgentSpaces-Link':'wrong'}};
  const allowed=policy(details);
  assert.deepEqual(allowed.requestHeaders,{'x-agentspaces-link':'anonymous'});
  for(const url of ['http://127.0.0.1:12345','http://127.0.0.1:1234@example.org','https://example.org','ws://127.0.0.1:1234','file:///anything'])
    assert.deepEqual(policy({...details,url}),{cancel:true});
  assert.deepEqual(policy({...details,webContentsId:16}),{cancel:true});
});

function fixture(t,overrides={}){
  const dir=mkdtempSync(join(tmpdir(),'desktop-link-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const windows=[],ipc=new Map(),calls=[];
  class Window extends EventEmitter{
    constructor(opts){
      super();this.options=opts; windows.push(this);
      const w=this.webContents=new EventEmitter();
      Object.assign(w,{id:windows.length,getUserAgent(){return 'Desktop';},setUserAgent(agent){this.agent=agent;},mainFrame:{url:''},setWindowOpenHandler(fn){this.popup=fn;}});
    }
    isDestroyed(){return !!this.closed;}
    destroy(){this.closed=true;this.emit('closed');}
    close(){this.destroy();}
    async loadFile(path){this.webContents.mainFrame.url=(await import('node:url')).pathToFileURL(path).href;}
    async loadURL(url){this.webContents.mainFrame.url=url;this.webContents.emit('did-navigate',{},url,200);}
    show(){}focus(){}setMenuBarVisibility(){}setTitle(){}
  }
  const picker=createCompanionPicker({
    ...overrides,userData:dir,BrowserWindow:Window,clipboard:{writeText:link=>calls.push(link)},
    ipcMain:{handle:(n,f)=>ipc.set(n,f),removeHandler:n=>ipc.delete(n)},
    session:{fromPartition:key=>{assert.ok(!key.startsWith('persist:'));return {
      setPermissionRequestHandler(){},setPermissionCheckHandler(){},on(){},webRequest:{onBeforeSendHeaders(){}},
      clearStorageData:async()=>{},closeAllConnections:async()=>{},setProxy:async()=>{}};}},
    openLink:async host=>{
      calls.push(host);
      if(host==='offline')throw Object.assign(Error('sensitive exception'),{code:'timeout'});
      return {secret:'not-a-saved-key',address:'http://127.0.0.1:3322',close:async()=>calls.push('closed')};
    }
  });
  t.after(()=>picker.shutdown());
  const invoke=(method,...args)=>ipc.get('desktop:companion-link')({sender:windows[0].webContents,senderFrame:windows[0].webContents.mainFrame},method,...args);
  return {windows,dir,ipc,calls,picker,invoke};
}
test('review and copy never connect, a remote viewer cannot control the launcher, and no secrets are saved',async t=>{
  const {picker,windows,dir,ipc,calls,invoke}=fixture(t);
  await picker.show();
  assert.equal(windows.length,1);
  assert.deepEqual(await invoke('status'),{saved:null});
  assert.deepEqual(await invoke('preview','office'),{host:'office',link:'agentspaces://connect/office'});
  assert.deepEqual(calls,[]);
  await invoke('copy','office');
  assert.deepEqual(calls,['agentspaces://connect/office']);
  const path=join(dir,'companion-address.json');
  const failure=await invoke('connect','offline',true);
  assert.match(failure.error,/reach|respond/i);
  assert.doesNotMatch(failure.error,/sensitive/);
  assert.equal(existsSync(path),false);
  assert.deepEqual(await invoke('connect','office',true),{connected:true});
  assert.deepEqual(JSON.parse(readFileSync(path)),{schema:1,host:'office'});
  const viewer=windows[1];
  assert.match(viewer.webContents.agent,/AgentSpacesRemote/);
  assert.equal(viewer.options.webPreferences.preload,undefined);
  assert.equal(viewer.options.webPreferences.sandbox,true);
  assert.equal(viewer.webContents.popup({}).action,'deny');
  await assert.rejects(ipc.get('desktop:companion-link')({sender:viewer.webContents,senderFrame:viewer.webContents.mainFrame},'forget'));
  viewer.close();
  assert.ok(calls.includes('closed'));
  assert.deepEqual(await invoke('status'),{saved:'office'});
  await invoke('forget');
  assert.equal(existsSync(path),false);
  writeFileSync(path,'{"schema":1,"host":"-oUnsafe"}');
  assert.deepEqual(await invoke('status'),{saved:null});
  assert.ok((await invoke('connect','ssh://root@office',false)).error);
  assert.equal(calls.length,4);
});

test('pairing controls stay in the exact local window and retain the invitation only until claim',async t=>{
  const code='synthetic-invitation';
  let claimed=false;
  const expiresAt=Date.now()+60000;
  const host=async body=>body.action==='invite'?{invitation:code,expiresAt}:
    {online:true,inviteExpiresAt:claimed?0:expiresAt,pending:claimed?{id:'other'}:null};
  const operations=[];
  const client={control:async b=>{operations.push(b.action);return {devices:[{id:'device',label:'Studio'}]};},
    open:async id=>{assert.equal(id,'device'); return {address:'http://127.0.0.1:3312',secret:'never shown',close:async()=>{}};},
    close:async()=>{}};
  const {picker,invoke,windows,ipc,calls}=fixture(t,{pairHost:host,createClient:async()=>client});
  await picker.show();
  const reply=await invoke('pairHost',{action:'invite'});
  assert.ok(reply.expiresAt);assert.equal(JSON.stringify(reply).includes(code),false);
  assert.ok((await invoke('copyInvite')).ok);assert.deepEqual(calls,[code]);
  claimed=true;
  assert.ok((await invoke('copyInvite')).error);
  assert.deepEqual(calls,[code]);
  assert.ok((await invoke('openDevice','device')).connected);
  const viewer=windows[1];assert.equal(viewer.options.webPreferences.preload,undefined);
  await assert.rejects(ipc.get('desktop:companion-link')({sender:viewer.webContents,senderFrame:viewer.webContents.mainFrame},'pairHost',{action:'enable'}));
  await invoke('pairClient',{action:'forget',id:'device'});
  assert.equal(viewer.isDestroyed(),true);
  assert.ok(operations.includes('forget'));
});

test('host controls stay on the verified local owner even after the companion changes',async()=>{
  const {localDeviceControl}=await import('../app/local-device-control.mjs');
  const runtime={address:'http://127.0.0.1:43127',instance:'one',pid:7,admin:'fixture-only'};
  let posts=0;
  const request=async(url,options)=>{
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,'Bearer fixture-only');
    if(url===runtime.address+'/api/health')return Response.json({instance:'one',pid:7});
    assert.equal(url,runtime.address+'/api/device-pairing');
    assert.equal(options.method,'POST');posts++;
    return Response.json({online:true});
  };
  const body={action:'status'};
  await assert.rejects(localDeviceControl({...runtime,address:'https://example.org'},body,request));
  await assert.rejects(localDeviceControl({...runtime,instance:'two'},body,request));
  await assert.rejects(localDeviceControl({...runtime,pid:8},body,request));
  assert.equal(posts,0);
  assert.deepEqual(await localDeviceControl(runtime,body,request),{online:true});
  assert.equal(posts,1);
});
