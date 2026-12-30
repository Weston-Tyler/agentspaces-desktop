// Automatic transport for the private Desktop viewer. The inner connection
// is always the original mutually attested HTTPS session, including on QUIC.
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {lstatSync} from 'node:fs';
import {connect} from 'node:net';
import {dirname,basename,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=dirname(dirname(fileURLToPath(import.meta.url)));
const runtime=basename(root)==='app'&&basename(dirname(root)).toLowerCase()==='resources'
  ?join(dirname(root),'runtime'):join(root,'build','runtime');
const binary=join(runtime,process.platform==='win32'?'device-quic.exe':'device-quic');
const protocol='agentspaces-device-quic/1';
const available=()=>{try{return lstatSync(binary).isFile();}catch{return false;}};
const credential=()=>randomBytes(32).toString('base64');
const port=p=>Number.isInteger(p)&&p>1023&&p<65536;
const certificate=v=>typeof v==='string'&&/^[a-zA-Z0-9+/]{200,800}={0,2}$/.test(v);
let viewers=0;

// Use monotonic time so clock changes cannot strand an otherwise healthy
// connection. Keep jitter inside the advertised one-minute ceiling.
export function quicRetryDelay(failures){
  return Math.min(60_000,2000*2**Math.min(failures,5))*(0.75+Math.random()/4);
}

// Each live viewer consumes one multiplexed UDP socket, independent of
// request count. Hold its slot until the OS reports process exit.
async function launch(config,signal){
  const viewer=config.role==='viewer';
  if(signal.aborted||!available()||(viewer&&viewers>=8))return;
  const env={GOMAXPROCS:'2'};
  for(const name of ['SystemRoot','WINDIR'])if(process.env[name])env[name]=process.env[name];
  let child;
  try{
    child=spawn(binary,[],{shell:false,windowsHide:true,env,stdio:['pipe','pipe','ignore']});
  }catch{return;}
  if(viewer)viewers++;
  let done=false,closing=false;
  const closed=new Promise(resolve=>{
    child.once('close',()=>{
      done=true;
      if(viewer)viewers--;
      signal.removeEventListener('abort',close);
      resolve();
    });
  });
  function close(){
    if(!closing&&!done){
      closing=true;
      child.stdin.end();
      const timer=setTimeout(()=>{if(!done)child.kill();},2000);
      timer.unref();
      closed.then(()=>clearTimeout(timer));
    }
    return closed;
  }
  signal.addEventListener('abort',close,{once:true});
  child.on('error',close);
  child.stdin.on('error',close);
  child.stdout.on('error',close);
  const started=new Promise(resolve=>{
    let text='';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      text+=chunk;
      if(text.length>2048){resolve();void close();return;}
      if(text.endsWith('\n')){
        try{resolve(JSON.parse(text));}catch{resolve();}
      }
    });
  });
  const timer=setTimeout(close,viewer?2800:4000);
  timer.unref();
  child.stdin.write(JSON.stringify(config)+'\n');
  const reply=await Promise.race([started,closed]);
  clearTimeout(timer);
  if(done||closing||signal.aborted||reply?.protocol!==protocol||
    !(viewer?port(reply.port):certificate(reply.certificate))){
    await close();
    return;
  }
  return {reply,close,closed,get alive(){return !closing&&!done;}};
}

export async function hostQuic({address,port,target,signal}){
  const token=credential();
  const helper=await launch({role:'host',address,port,target,token},signal);
  if(!helper)return;
  return {get available(){return helper.alive;},closed:helper.closed,close:helper.close,
    offer:{version:1,token,certificate:helper.reply.certificate}};
}

function stream(helper,secret,signal){
  return new Promise(resolve=>{
    const socket=connect({host:'127.0.0.1',port:helper.reply.port,signal});
    const fail=()=>{socket.destroy();resolve(null);};
    socket.once('error',fail);
    socket.once('close',fail);
    socket.setTimeout(2300,fail);
    socket.once('connect',()=>socket.write(Buffer.from(secret,'base64')));
    socket.once('data',data=>{
      if(data.length!==1||data[0]!==1||signal.aborted)return fail();
      socket.off('error',fail);
      socket.off('close',fail);
      socket.off('timeout',fail);
      socket.setTimeout(0);
      resolve(socket);
    });
  });
}

// Retry only on demand. Reacquire the short-lived offer over ordinary,
// pinned HTTPS. No operation body ever enters negotiation or gets replayed.
export function viewerQuic(host,initial,refresh){
  let offer=initial,current,opening,failures=0,retryAt=0;
  const controller=new AbortController();
  const {signal}=controller;
  function backoff(){
    retryAt=performance.now()+quicRetryDelay(failures++);
  }
  async function open(){
    const details=offer??await refresh(signal).catch(()=>null);
    offer=null;
    if(details?.version!==1||!certificate(details.certificate)||
      typeof details.token!=='string'||!/^[a-zA-Z0-9+/]{43}=$/.test(details.token))return;
    const local=credential();
    const helper=await launch({role:'viewer',address:host.address,port:host.port,
      certificate:details.certificate,token:details.token,local},signal);
    if(!helper)return;
    current={helper,local,users:0,retiring:false};
    helper.closed.then(()=>{
      if(current?.helper!==helper)return;
      if(!current.retiring&&!signal.aborted)backoff();
      current=null;
    });
    return current;
  }
  const due=()=>!signal.aborted&&!current?.retiring&&available()&&performance.now()>=retryAt;
  if(!initial)backoff();
  return {
    signal,
    get closed(){return signal.aborted;},
    async connect(){
      if(!due())return null;
      if(!current&&!opening)opening=open().then(result=>{
        if(!result)backoff();
        return result;
      }).finally(()=>{opening=null;});
      const link=current??await opening;
      if(!link?.helper.alive||link.retiring||signal.aborted)return null;
      // The helper can still be alive after its remote listener disappears.
      // Stop admitting streams on the first failed handshake, but never drop
      // another request already using this helper. Count handshakes as users.
      link.users++;
      const release=()=>{
        if(--link.users===0&&link.retiring)void link.helper.close();
      };
      const socket=await stream(link.helper,link.local,signal).catch(()=>null);
      if(socket&&!socket.destroyed){
        socket.once('close',release);
        if(!link.retiring)failures=0;
        return socket;
      }
      if(current===link&&!link.retiring&&!signal.aborted){
        link.retiring=true;
        backoff();
      }
      release();
      return null;
    },
    async close(){
      controller.abort();
      await Promise.allSettled([opening,current?.helper.close()]);
    },
    get due(){return due();}
  };
}
