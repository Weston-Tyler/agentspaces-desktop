import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {lstatSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {formatCompanionLink,openCompanionLink,parseCompanionLink} from './companion-link.mjs';

const channel='desktop:companion-link';
const page=fileURLToPath(new URL('../ui/companion-link.html',import.meta.url));
const preload=fileURLToPath(new URL('./companion-picker-preload.cjs',import.meta.url));
const hints={
  'invalid-link':'Enter a computer name or an AgentSpaces link without a username, port or password.',
  'ssh-missing':'The secure connection tool is missing. Install OpenSSH Client on this computer.',
  'host-key-unverified':'The computer’s identity needs checking. Verify its SSH host key with its owner before trying again.',
  'ssh-auth-denied':'Your computer needs permission to sign in to that computer over SSH. Check your account and key there.',
  'name-unresolved':'Check the computer name. If you use Tailscale, make sure both computers are connected.',
  'ssh-unavailable':'Couldn’t reach the computer. Check its power, private network and SSH connection.',
  'companion-unavailable':'Open AgentSpaces on the other computer and check that its companion is running.',
  'companion-invalid':'A different service answered. Check the computer and its AgentSpaces installation.',
  timeout:'The computer didn’t respond in time. Check its connection, then try again.',
  closed:'The connection closed. You can try again.',
};

export function clientOnly(role,argv,attached){
  return argv.includes('--connect-computer') || (role==='client'&&!attached);
}

export function privateWindowPolicy(address,secret,id){
  return ({url,webContentsId,requestHeaders={}})=>{
    let parsed;
    try{parsed=new URL(url);}catch{return {cancel:true};}
    if(webContentsId!==id||parsed.origin!==address||parsed.username||parsed.password||
       parsed.protocol!=='http:'||parsed.hostname!=='127.0.0.1')return {cancel:true};
    const headers=Object.fromEntries(Object.entries(requestHeaders).filter(([key])=>key.toLowerCase()!=='x-agentspaces-link'));
    return {requestHeaders:{...headers,'x-agentspaces-link':secret}};
  };
}

function lastComputer(userData){
  const file=join(userData,'companion-address.json');
  return {
    read(){
      try{
        const s=lstatSync(file);
        if(!s.isFile()||s.nlink!==1||s.size>512)return null;
        const saved=JSON.parse(readFileSync(file,'utf8'));
        return saved.schema===1 ? parseCompanionLink(saved.host) : null;
      }catch{return null;}
    },
    save(host){
      const tmp=file+'.'+randomUUID()+'.tmp';
      writeFileSync(tmp,JSON.stringify({schema:1,host}),{mode:0o600,flag:'wx'});
      try{renameSync(tmp,file);}catch(error){unlinkSync(tmp);throw error;}
    },
    forget(){
      try{unlinkSync(file);}catch(error){if(error.code!=='ENOENT')throw error;}
    },
  };
}

// This controller belongs to the local shell. No link, saved address, IPC
// method or host credential is exposed to the remote renderer or owner API.
export function createCompanionPicker({userData,BrowserWindow,ipcMain,clipboard,session,openLink=openCompanionLink,
  pairHost=async()=>({unavailable:true}),
  createClient=async options=>(await import('./device-pairing.mjs')).createPairingClient(options)}){
  const saved=lastComputer(userData);
  const views=new Map();
  let picker,pending,closing=false,clientPromise,invite,expiry;
  const client=()=>clientPromise??=createClient({root:userData}).catch(e=>{clientPromise=null;throw e;});
  function clearInvite(){
    clearTimeout(expiry);
    // Never clear unrelated clipboard data, even if the user copied it during pairing.
    try{if(invite&&clipboard.readText?.()===invite.invitation)clipboard.clear();}catch{}
    invite=null;
  }
  async function hostAction(input){
    const state=await pairHost(input);
    if(state.invitation){
      clearInvite();
      if(!closing&&picker){
        invite=state;
        expiry=setTimeout(clearInvite,Math.max(0,invite.expiresAt-Date.now()));
        expiry.unref?.();
      }
      return {expiresAt:state.expiresAt};
    }
    if(state.pending||state.inviteExpiresAt!==invite?.expiresAt||invite?.expiresAt<=Date.now())clearInvite();
    return state;
  }
  const show=async()=>{
    if(closing)return;
    if(!picker||picker.isDestroyed()){
      const dialog=picker=new BrowserWindow({width:580,height:640,minWidth:420,minHeight:480,
        show:false,title:'Connect a computer',backgroundColor:'#f5f5f7',
        webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,preload}});
      dialog.setMenuBarVisibility(false);
      dialog.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      for(const event of ['will-navigate','will-redirect','will-attach-webview'])
        dialog.webContents.on(event,e=>e.preventDefault());
      dialog.once('closed',()=>{if(picker===dialog){picker=null;pending?.abort();clearInvite();}});
      await dialog.loadFile(page);
    }
    picker?.show();picker?.focus();
  };

  async function connect(host,remember,device){
    if(pending)return {error:'A connection is already being checked.'};
    const controller=pending=new AbortController();
    let bridge,view;
    try{
      if(!views.has(host)){
        bridge=device?await device.api.open(device.id,{signal:controller.signal}):await openLink(host,{signal:controller.signal});
        controller.signal.throwIfAborted();
        const partition=session.fromPartition('private-companion-'+randomUUID(),{cache:false});
        await partition.setProxy({mode:'direct'});
        controller.signal.throwIfAborted();
        partition.setPermissionRequestHandler((_w,_p,cb)=>cb(false));
        partition.setPermissionCheckHandler(()=>false);
        partition.on('will-download',e=>e.preventDefault());
        view=new BrowserWindow({width:1220,height:830,minWidth:720,minHeight:540,show:false,
          title:'AgentSpaces · '+(device?.address??host),backgroundColor:'#f5f5f7',
          webPreferences:{session:partition,sandbox:true,contextIsolation:true,nodeIntegration:false}});
        const contents=view.webContents;
        contents.setUserAgent(contents.getUserAgent()+' AgentSpacesRemote/1');
        const filter=privateWindowPolicy(bridge.address,bridge.secret,contents.id);
        partition.webRequest.onBeforeSendHeaders((details,cb)=>cb(filter(details)));
        contents.setWindowOpenHandler(()=>({action:'deny'}));
        for(const event of ['will-navigate','will-redirect','will-attach-webview'])
          contents.on(event,e=>e.preventDefault());
        view.on('page-title-updated',e=>e.preventDefault());
        const cleanup=async()=>{
          views.delete(host);
          partition.webRequest.onBeforeSendHeaders(null);
          await Promise.allSettled([bridge.close(),partition.closeAllConnections(),partition.clearStorageData()]);
        };
        view.once('closed',()=>void cleanup());
        let valid=false;
        contents.on('did-navigate',(_event,url,code)=>{valid=url===bridge.address+'/'&&code===200;});
        contents.on('render-process-gone',()=>{if(!view.isDestroyed())view.destroy();});
        await view.loadURL(bridge.address+'/');
        controller.signal.throwIfAborted();
        if(!valid||view.isDestroyed())throw Error('Viewer unavailable');
        views.set(host,view);
      }
      const window=views.get(host);
      window.show();window.focus();
      if(remember){
        try{saved.save(host);}catch{return {error:'Connected, but the address could not be saved on this device.'};}
      }
      return {connected:true};
    }catch(error){
      if(view){if(!view.isDestroyed())view.destroy();}
      else if(bridge)await bridge.close();
      return {error:error.pairing===true?error.message:hints[error.code]??'Couldn’t open this workspace. Check the connection and try again.'};
    }finally{pending=null;}
  }
  ipcMain.handle(channel,async(event,method,input,remember)=>{
    if(closing||!picker||picker.isDestroyed()||event.sender!==picker.webContents||
        event.senderFrame!==picker.webContents.mainFrame||event.senderFrame?.url!==pathToFileURL(page).href)
      throw Error('Only the local connection dialog can perform this action.');
    try{
      if(method==='pairHost')return await hostAction(input);
      if(method==='copyInvite'){
        await hostAction({action:'status'});
        if(!invite||closing)return {error:'Create a new invitation on the host.'};
        clipboard.writeText(invite.invitation);
        return {ok:true};
      }
      if(method==='pairClient'){
        const state=await (await client()).control(input);
        if(input.action==='forget')views.get('device:'+input.id)?.destroy();
        return state;
      }
      if(method==='openDevice'){
        const api=await client();
        const device=(await api.control({action:'status'})).devices.find(d=>d.id===input);
        if(!device||closing)return {error:'Choose a saved computer.'};
        return connect('device:'+device.id,false,{...device,api});
      }
    }catch(error){
      return {error:error.pairing===true?error.message:'Couldn’t connect. Check that the companion is running and try again.'};
    }
    if(method==='status')return {saved:saved.read()};
    if(method==='forget'){
      try{saved.forget();return {ok:true};}catch{return {error:'Couldn’t forget that address. Check the app’s storage permissions.'};}
    }
    let host;
    try{host=parseCompanionLink(input);}catch{return {error:hints['invalid-link']};}
    if(method==='preview')return {host,link:formatCompanionLink(host)};
    if(method==='copy'){clipboard.writeText(formatCompanionLink(host));return {ok:true};}
    if(method==='connect'&&typeof remember==='boolean')return connect(host,remember);
    return {error:'Choose a valid connection action.'};
  });
  return {show,shutdown(){
    closing=true;clearInvite();pending?.abort();void clientPromise?.then(api=>api.close()).catch(()=>{});ipcMain.removeHandler(channel);
    for(const view of views.values())view.destroy();
    if(picker&&!picker.isDestroyed())picker.destroy();
  }};
}
