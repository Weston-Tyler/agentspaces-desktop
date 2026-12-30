// Optional owner-to-owner viewer. The companion HTTP listener, registration
// devices, provider logins and permission system all stay on the host.
import {hostQuic,viewerQuic,quicRetryDelay} from './device-quic.mjs';
import {randomBytes,randomInt,timingSafeEqual} from 'node:crypto';
import {networkInterfaces} from 'node:os';
import {isIPv4} from 'node:net';
import http from 'node:http';
import https from 'node:https';
import {pipeline} from 'node:stream/promises';
import {attestedDevice,deviceCredentials,deviceStore,privateAgent,validPeer} from './device-identity.mjs';

const ttl=5*60_000,loopback='127.0.0.1',prefix='AS1.',reserved='/_pairing/';
const denied='This computer does not have access. Check the pairing on the host.';
const expired='This invitation expired or was already used. Create a fresh invitation on the host.';
const offline='Unable to reach the trusted computer. Check its private network and pairing settings.';
const unavailable='The connection was lost. Check the result on the host before sending again.';
const safeError=message=>Object.assign(Error(message),{pairing:true});
function need(ok,message=denied){if(!ok)throw safeError(message);}
const same=(x,y)=>typeof x==='string'&&typeof y==='string'&&x.length===y.length&&
  Buffer.byteLength(x)===Buffer.byteLength(y)&&timingSafeEqual(Buffer.from(x),Buffer.from(y));
const validRef=ref=>typeof ref==='string'&&/^[0-9a-f]{32}$/.test(ref);
const validPort=port=>Number.isInteger(port)&&port>1023&&port<65536;
function allowed(address,test){
  if(typeof address!=='string'||!isIPv4(address))return false;
  const [a,b]=address.split('.').map(Number);
  return (test&&address===loopback)||a===10||(a===172&&b>=16&&b<=31)||
    (a===192&&b===168)||(a===100&&b>=64&&b<=127);
}
export function privatePairingInterfaces(source=networkInterfaces(),test=false){
  const list=new Map();
  for(const [name,entries] of Object.entries(source)){
    for(const {address,internal,family} of entries??[]) {
      if(family!=='IPv4'||(internal&&!(test&&address===loopback))||!allowed(address,test))continue;
      list.set(address,{address,label:name.replace(/[\p{C}]/gu,'').slice(0,60)});
    }
  }
  return [...list.values()];
}
function hostInfo(data,test){
  need(validPeer(data?.id)&&allowed(data?.address,test)&&validPort(data.port),'Invalid private computer address.');
  return {id:data.id,address:data.address,port:data.port};
}
function decode(invitation,now,test){
  const invalid='Paste the complete private invitation from the other computer.';
  need(typeof invitation==='string'&&/^AS1\.[A-Za-z0-9_-]{100,1024}$/.test(invitation),invalid);
  let data;
  try{data=JSON.parse(Buffer.from(invitation.slice(prefix.length),'base64url').toString());}catch{throw safeError(invalid);}
  const destination=hostInfo(data,test);
  need(typeof data.token==='string'&&/^[a-f0-9]{64}$/.test(data.token),invalid);
  need(Number.isSafeInteger(data.expiresAt)&&data.expiresAt>now&&data.expiresAt<=now+ttl+60_000,expired);
  return {...destination,token:data.token,expiresAt:data.expiresAt};
}
function nickname(value='My computer'){
  need(typeof value==='string'&&value.trim().length>0&&value.length<=60&&!/[\p{C}]/u.test(value),
    'Give this computer a short name (up to 60 characters).');
  return value.trim();
}
const statusBody=(res,status,body)=>{
  if(res.headersSent||res.destroyed)return res.destroy();
  res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
  res.end(JSON.stringify(body));
};
const error=(res,status,message)=>statusBody(res,status,{error:message});
async function read(stream,limit){
  const chunks=[];let size=0;
  for await(const chunk of stream){
    size+=chunk.length;
    if(size>limit)throw safeError('Message too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function guarded(server){
  server.maxConnections=64;server.headersTimeout=10_000;server.requestTimeout=25_000;
  const reject=(_req,socket)=>socket.destroy();
  server.on('upgrade',reject);server.on('connect',reject);
  server.on('clientError',(_err,socket)=>socket.destroy());
  return server;
}
const listen=(server,address,port)=>new Promise((resolve,reject)=>{
  const failed=()=>reject(safeError('Cannot listen on this private address. Check the interface and port.'));
  server.once('error',failed);
  server.listen({host:address,port,exclusive:true},()=>{
    server.off('error',failed);server.on('error',()=>server.close());resolve();
  });
});
async function stop(server){
  if(!server?.listening)return;
  await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
}
function exchange(url,options,body,timeout) {
  return new Promise((resolve,reject)=>{
    const client=url.protocol==='https:'?https:http;
    const req=client.request(url,options,resolve);
    req.once('error',()=>reject(safeError(offline)));
    req.setTimeout(timeout,()=>req.destroy());
    req.end(body);
  });
}
const endpoint=host=>'https://'+host.address+':'+host.port;
async function command(agent,host,action,data={},signal){
  const body=Buffer.from(JSON.stringify(data));
  const res=await exchange(new URL(reserved+action,endpoint(host)),{
    agent,method:'POST',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(11000)]):AbortSignal.timeout(11000),headers:{'content-type':'application/json'}
  },body,9000);
  const text=await read(res,1024);
  if(res.statusCode===429)throw safeError('Too many attempts. Wait a minute before trying again.');
  need(res.statusCode===200,action==='request'?expired:denied);
  const result=JSON.parse(text.toString());
  need(result.state==='paired'||result.state==='cancelled'||
    (result.state==='pending'&&validRef(result.ref)&&typeof result.code==='string'&&/^\d{6}$/.test(result.code)&&Number.isSafeInteger(result.expiresAt)));
  return result;
}
function validRequest(req,origin){
  return req.headers.host===new URL(origin).host&&req.headersDistinct.host?.length===1&&
    !req.headers.upgrade&&!req.headers['transfer-encoding']&&
    (!req.headers.origin||req.headers.origin===origin)&&
    [undefined,'same-origin','none'].includes(req.headers['sec-fetch-site'])&&
    /^\/[a-zA-Z0-9_.\/-]*(?:\?[^#\s]*)?$/.test(req.url)&&req.url.length<=8192&&
    !req.url.startsWith('//')&&!req.url.split('?')[0].split('/').some(p=>p==='.'||p==='..')&&
    ((req.method==='GET'&&!Number(req.headers['content-length']??0))||
     (req.method==='POST'&&req.headers.origin===origin&&req.headers['x-agentspaces']==='local-companion'&&
      /^application\/json(?:;|$)/i.test(req.headers['content-type'])));
}
// The host always re-enters the existing restricted viewer, even if the
// connected machine runs a different client. No forwarding of caller headers,
// redirects, local owner cookies, credentials, upgrades or terminal streams.
async function forward(req,res,origin,target,agent,secret,stillAllowed){
  if(!validRequest(req,origin)||req.url.startsWith(reserved))return error(res,403,denied);
  const body=req.method==='POST'?await read(req,65536):undefined;
  const headers={};
  if(secret)headers['x-agentspaces-link']=secret;
  if(body)Object.assign(headers,{'content-type':'application/json','content-length':body.length,
    'x-agentspaces':'local-companion',origin:target});
  if(!stillAllowed())return error(res,403,denied);
  const url=new URL(req.url,target);
  if(url.origin!==target)return error(res,403,denied);
  const controller=new AbortController();
  res.once('close',()=>controller.abort());
  const response=await exchange(url,{method:req.method,headers,agent,signal:controller.signal},body,180000);
  if(!stillAllowed()||(response.statusCode>=300&&response.statusCode<400)){
    response.destroy();return error(res,502,unavailable);
  }
  const safe={'cache-control':'no-store'};
  for(const name of ['content-type','content-security-policy','x-content-type-options',
    'cross-origin-resource-policy','referrer-policy','retry-after']){
    if(response.headers[name]!==undefined)safe[name]=response.headers[name];
  }
  res.writeHead(response.statusCode,safe);
  const transport=response.socket?.deviceTransport;
  await pipeline(response,res);
  return transport;
}
function controls(fn){
  let busy=false;
  return async body=>{
    need(body&&typeof body.action==='string','Choose a pairing action.');
    const write=body.action!=='status';
    need(!write||!busy,'A pairing operation is already in progress.');
    if(write)busy=true;
    try{return await fn(body);}
    catch(e){if(e?.pairing)throw e;throw safeError('Could not complete the private connection. Check the host and try again.');}
    finally{if(write)busy=false;}
  };
}

const localBridge=async opts=>(await import('./companion-link.mjs')).openLocalViewer(opts);
export async function createPairingHost({root,openViewer=localBridge,clock=Date.now,
  interfaces=networkInterfaces,enableQuic=true,allowLoopbackForTests=false,recoveryIntervalMs=15_000,canRecover=()=>true}={}){
  const store=deviceStore(root,'host');
  const list=()=>privatePairingInterfaces(interfaces(),allowLoopbackForTests);
  const clients=new Map(),sockets=new Map(),failures=new Map(),activity=new Map();
  const routes=new Map();
  let quic,inner,life,quicRetry,quicFailures=0;
  let gateway,invite,pending,attempts=0,closed=false;
  const approved=id=>!closed&&store.state.enabled&&store.state.devices.some(d=>d.id===id);
  function expire(){
    if(invite&&invite.expiresAt<=clock())invite=null;
    if(pending&&pending.expiresAt<=clock())pending=null;
    for(const [k,v] of failures)if(v.until<=clock())failures.delete(k);
  }
  const online=()=>!!gateway?.listening;
  function status(){
    expire();
    const {enabled,address,port,devices}=store.state;
    return {enabled,online:online(),quicAvailable:!!quic?.available,address,port,interfaces:list(),
      pending:pending?{id:pending.id,label:pending.label,expiresAt:pending.expiresAt,code:pending.code}:null,
      inviteExpiresAt:invite?.expiresAt??0,
      devices:devices.map(({id,label,pairedAt})=>({id,label,pairedAt,lastSeenAt:activity.get(id)??0,transport:routes.get(id)??null,connected:!!sockets.get(id)?.size}))};
  }
  async function disconnect(id){
    for(const socket of sockets.get(id)??[])socket.destroy();
    sockets.delete(id);
    const ref=clients.get(id);
    if(!ref)return;
    clients.delete(id);
    clearTimeout(ref.timer);
    ref.controller.abort();
    await ref.bridge.then(b=>b.close()).catch(()=>{});
  }
  async function stopGateway(){
    invite=pending=null;
    const old=gateway;gateway=null;
    life?.abort();
    clearTimeout(quicRetry);quicRetry=undefined;quicFailures=0;
    await Promise.all([quic?.close(),stop(inner)]);
    quic=inner=life=undefined;
    const ids=new Set([...clients.keys(),...sockets.keys()]);
    await Promise.all([stop(old),...[...ids].map(disconnect)]);
  }
  async function viewer(id){
    if(!clients.has(id)){
      const ref={controller:new AbortController(),count:0};
      clients.set(id,ref);
      ref.bridge=Promise.resolve().then(()=>openViewer({signal:ref.controller.signal}));
    }
    const ref=clients.get(id);
    clearTimeout(ref.timer);ref.count++;
    try{
      const bridge=await ref.bridge;
      need(approved(id)&&clients.get(id)===ref);
      return {bridge,ref};
    }catch(e){if(clients.get(id)===ref)await disconnect(id);throw e;}
  }
  function release(id,ref){
    if(--ref.count>0||clients.get(id)!==ref)return;
    ref.timer=setTimeout(()=>void disconnect(id),90_000);ref.timer.unref();
  }
  async function pairing(id,req,res,active){
    expire();
    const action=req.url.slice(reserved.length);
    if(req.method!=='POST'||req.headers['content-type']!=='application/json'||req.headers.origin||
       !['request','status','cancel'].includes(action))return error(res,403,denied);
    const source=req.socket.remoteAddress;
    const limited=failures.get(source);
    if(action==='request'&&(limited?.count>=6||(!limited&&failures.size>=256)))return error(res,429,denied);
    const raw=await read(req,2048);
    if(!active())return error(res,403,denied);
    expire();
    let data;try{data=JSON.parse(raw.toString());}catch{}
    if(action==='status'){
      // A replacement request is distinct from earlier trust for the same
      // keys. A canceled request must not succeed via that older approval.
      const existing=store.state.devices.find(d=>d.id===id);
      if(approved(id)&&(!data?.ref||same(existing.ref,data.ref))){
        activity.set(id,clock());
        // Advertise the short-lived channel only over the original approved
        // device connection, never in an invitation, owner status or saved grant.
        const upgrade=data?.quic===1&&quic?.available;
        return statusBody(res,200,{state:'paired',...(upgrade?{quic:quic.offer}:{})});
      }
      if(pending?.id!==id||!same(pending.ref,data?.ref))return error(res,403,denied);
    }else if(action==='cancel'){
      if(pending?.id===id&&same(pending.ref,data?.ref))pending=null;
      return statusBody(res,200,{state:'cancelled'});
    }else{
      if(!invite||!same(data?.token,invite.token)||pending){
        const count=failures.get(source);
        failures.set(source,{count:(count?.count??0)+1,until:count?.until??clock()+60_000});
        return error(res,403,denied);
      }
      const label=nickname(data.label);
      // No await between consumption and reserving this attested device.
      pending={id,label,ref:randomBytes(16).toString('hex'),code:String(randomInt(1_000_000)).padStart(6,'0'),expiresAt:invite.expiresAt};
      invite=null;attempts=0;
    }
    statusBody(res,200,{state:'pending',ref:pending.ref,code:pending.code,expiresAt:pending.expiresAt});
  }
  async function serve(server,req,res){
    const active=()=>(server===gateway||(server===inner&&quic?.available))&&online()&&!closed;
    try{
      const id=req.socket.deviceId;
      const origin=endpoint(store.state);
      if(!active()||!id||req.headers.host!==new URL(origin).host||req.headersDistinct.host?.length!==1)
        return error(res,403,denied);
      if(req.url.startsWith(reserved))return server===gateway?
        await pairing(id,req,res,active):error(res,403,denied);
      if(!approved(id)||!validRequest(req,origin))return error(res,403,denied);
      const {bridge,ref}=await viewer(id);
      activity.set(id,clock());
      try{await forward(req,res,origin,bridge.address,undefined,bridge.secret,
        ()=>active()&&approved(id)&&clients.get(id)===ref);
        if(active()&&approved(id)&&res.statusCode===200)routes.set(id,server===inner?'quic':'tls');
      }
      finally{release(id,ref);}
    }catch{error(res,502,unavailable);}
  }
  function secureServer(carrier){
    const server=guarded(https.createServer({...deviceCredentials(store.identity()),requestCert:true,
      handshakeTimeout:7000},(req,res)=>void serve(server,req,res)));
    server.on('secureConnection',socket=>{
      const id=attestedDevice(socket);
      if(!id||!online()||server!==(carrier?inner:gateway)||closed)return socket.destroy();
      socket.deviceId=id;
      if(!sockets.has(id))sockets.set(id,new Set());
      const group=sockets.get(id);group.add(socket);
      socket.once('close',()=>{group.delete(socket);if(!group.size&&sockets.get(id)===group)sockets.delete(id);});
    });
    return server;
  }
  function scheduleQuic(controller){
    if(closed||controller!==life||controller.signal.aborted||quicRetry)return;
    quicRetry=setTimeout(()=>{
      quicRetry=undefined;
      // Use the same interface, grant and update checks as normal recovery.
      retry();
    },quicRetryDelay(quicFailures++));
    quicRetry.unref();
  }
  async function offerQuic(){
    if(!enableQuic||!online()||closed||quic||quicRetry)return;
    const controller=life,server=secureServer(true);
    try{
      // The helper can reach only this ephemeral loopback entry point.
      // It reuses all the same certificate, revocation and request checks.
      await listen(server,loopback,0);
      const channel=await hostQuic({address:store.state.address,port:store.state.port,
        target:server.address().port,signal:controller.signal});
      if(!channel||!server.listening||closed||controller!==life){
        await channel?.close();
        await stop(server);
        scheduleQuic(controller);
        return;
      }
      inner=server;quic=channel;
      const opened=performance.now();
      server.once('close',()=>void channel.close());
      channel.closed.then(()=>{
        if(controller!==life||controller.signal.aborted||quic!==channel)return;
        quic=inner=undefined;
        // The UDP process is gone. Retire its loopback listener only, leaving
        // the verified HTTPS gateway, active HTTPS requests and grants alone.
        void stop(server);
        if(performance.now()-opened>=60_000)quicFailures=0;
        scheduleQuic(controller);
      });
    }catch{await stop(server);scheduleQuic(controller);}
  }
  async function start(address,port){
    const network=list().find(i=>i.address===address);
    need(network,'Choose an available private network address.');
    if(gateway&&(store.state.address!==address||store.state.network!==network.label))await stopGateway();
    const server=secureServer(false);
    await listen(server,address,port);
    try{
      need(!closed);
      if(!store.state.enabled||store.state.port!==server.address().port||store.state.address!==address||store.state.network!==network.label)
        store.write({enabled:true,address,network:network.label,port:server.address().port});
      gateway=server;
      // A TCP-only rebind keeps the same helper and its exit callback.
      // The controller changes only when the whole gateway is retired.
      life??=new AbortController();
      await offerQuic();
    }catch(e){await stop(server);throw e;}
  }
  // Serialize recovery with approval and disable operations. An address reused
  // by another adapter must never automatically reopen the listener.
  const recover=Object.freeze({action:'recover'});
  if(store.state.enabled)hostInfo(store.state,allowLoopbackForTests);
  const control=controls(async body=>{
    need(!closed);
    expire();
    if(body===recover){
      const {enabled,address,network,port}=store.state;
      if(!enabled||!canRecover())return;
      if(!list().some(i=>i.address===address&&i.label===network)){
        if(gateway)await stopGateway();
        return;
      }
      if(!online())await start(address,port);
      else await offerQuic();
      return;
    }
    switch(body.action){
      case 'status':return status();
      case 'enable':{
        if(online()){
          need(store.state.address===body.address,'Turn off the current connection before changing networks.');
          return status();
        }
        await start(body.address,store.state.port||0);
        return status();
      }
      case 'disable':
        if(store.state.enabled)store.write({enabled:false});
        await stopGateway();return status();
      case 'invite':{
        need(online(),'Enable a private connection on this computer first.');
        need(!pending,'Finish or cancel the current request first.');
        need(store.state.devices.length<64,'Remove an unused computer before pairing another.');
        invite={token:randomBytes(32).toString('hex'),expiresAt:clock()+ttl};
        const {id,address,port}=store.state;
        return {invitation:prefix+Buffer.from(JSON.stringify({id,address,port,...invite})).toString('base64url'),expiresAt:invite.expiresAt};
      }
      case 'cancel':invite=pending=null;return status();
      case 'approve':{
        need(online()&&pending&&body.id===pending.id,expired);
        if(!same(body.code,pending.code)){
          if(++attempts>=5)pending=null;
          throw safeError('The numbers do not match. Check both computers.');
        }
        const {id,label,ref}=pending;
        store.write({devices:[...store.state.devices.filter(d=>d.id!==id),{id,label,ref,pairedAt:clock()}]});
        pending=null;return status();
      }
      case 'revoke':
        need(store.state.devices.some(d=>d.id===body.id));
        store.write({devices:store.state.devices.filter(d=>d.id!==body.id)});
        if(pending?.id===body.id)pending=null;
        activity.delete(body.id);routes.delete(body.id);
        await disconnect(body.id);return status();
      default:throw safeError('Choose a valid host action.');
    }
  });
  // A returning interface may need time to bind both transports. Wait for
  // that one background task before reporting readiness or taking a command.
  // Keep concurrent owner writes subject to the usual exclusion check.
  let recovery;
  const retry=()=>{
    if(closed||!store.state.enabled||recovery)return;
    recovery=control(recover)
      .catch(()=>{/* Wait for the same private interface on the next tick. */})
      .finally(()=>{recovery=undefined;});
    return recovery;
  };
  await retry();
  const timer=setInterval(retry,recoveryIntervalMs);
  timer.unref();
  return {
    async control(body){
      if(recovery)await recovery;
      return control(body);
    },
    async close(){
      closed=true;
      clearInterval(timer);
      await Promise.all([stopGateway(),recovery]);
    }
  };
}

export async function createPairingClient({root,clock=Date.now,enableQuic=true,allowLoopbackForTests=false}={}){
  const store=deviceStore(root,'client'),links=new Map(),activity=new Map(),routes=new Map();
  let closed=false,pending=null;
  const destination=data=>hostInfo(data,allowLoopbackForTests);
  const paired=id=>store.state.devices.find(device=>device.id===id);
  const status=()=>({devices:store.state.devices.map(({id,label,address,pairedAt})=>
    ({id,label,address,pairedAt,lastSeenAt:activity.get(id)??0,transport:routes.get(id)??null})),
    pending:pending?{id:pending.id,label:pending.label,address:pending.address,code:pending.code,expiresAt:pending.expiresAt}:null});
  async function contact(target,action,data,signal){
    const agent=privateAgent(store.identity(),destination(target));
    try{return await command(agent,target,action,data,signal);}
    finally{agent.destroy();}
  }
  const control=controls(async body=>{
    need(!closed);
    switch(body.action){
      case 'status':return status();
      case 'pair':{
        need(!pending,'Finish or cancel the current request first.');
        const host=decode(body.invitation,clock(),allowLoopbackForTests);
        const label=nickname(body.label||undefined);
        need(paired(host.id)||store.state.devices.length<64,'Forget an unused computer before pairing another.');
        const response=await contact(host,'request',{token:host.token,label});
        need(!closed&&response.state==='pending'&&response.expiresAt===host.expiresAt,expired);
        pending={...destination(host),label,ref:response.ref,code:response.code,expiresAt:response.expiresAt};
        return status().pending;
      }
      case 'confirm':{
        if(!pending&&paired(body.id)){
          const host=paired(body.id);
          const response=await contact(host,'status');
          need(!closed&&response.state==='paired');
          return {state:'paired',id:host.id};
        }
        need(pending&&pending.id===body.id,expired);
        const host=pending;
        const response=await contact(host,'status',{ref:host.ref});
        need(!closed&&host===pending,expired);
        if(response.state==='pending'){
          need(same(response.ref,host.ref)&&same(response.code,host.code)&&response.expiresAt===host.expiresAt&&clock()<host.expiresAt,expired);
          return {state:'pending',id:host.id};
        }
        need(response.state==='paired');
        const device={...destination(host),label:host.label,pairedAt:clock()};
        store.write({devices:[...store.state.devices.filter(d=>d.id!==device.id),device]});
        activity.set(host.id,clock());pending=null;
        return {state:'paired',id:host.id};
      }
      case 'cancel':{
        const host=pending;pending=null;
        if(host)await contact(host,'cancel',{ref:host.ref}).catch(()=>{});
        return status();
      }
      case 'forget':{
        need(paired(body.id));
        store.write({devices:store.state.devices.filter(i=>i.id!==body.id)});
        activity.delete(body.id);routes.delete(body.id);
        await Promise.allSettled([...links].filter(([,id])=>id===body.id).map(([close])=>close()));
        return status();
      }
      default:throw safeError('Choose a valid computer action.');
    }
  });
  async function open(id,{signal}={}){
    const saved=paired(id);
    need(!closed&&!signal?.aborted&&saved);
    const host=destination(saved);
    let address,closing,agent,route;
    const secret=randomBytes(32).toString('hex');
    const active=()=>!closed&&!closing&&!signal?.aborted&&paired(id)===saved;
    const server=guarded(http.createServer(async(req,res)=>{
      if(!active()||!same(req.headers['x-agentspaces-link'],secret))return error(res,403,denied);
      try{
        const transport=await forward(req,res,address,endpoint(host),agent,undefined,active);
        if(active()&&res.statusCode===200){
          activity.set(id,clock());routes.set(id,transport);
        }
      }catch{error(res,502,unavailable);}
    }));
    const close=()=>{
      if(closing)return closing;
      signal?.removeEventListener('abort',close);
      links.delete(close);agent?.destroy();
      closing=Promise.all([stop(server),route?.close()]);
      return closing;
    };
    links.set(close,id);
    signal?.addEventListener('abort',close,{once:true});
    try{
      const check=async signal=>{
        const response=await contact(host,'status',enableQuic?{quic:1}:{},signal);
        need(active()&&response.state==='paired');
        return response.quic;
      };
      const offer=await check(signal);
      if(enableQuic)route=viewerQuic(host,offer,check);
      agent=privateAgent(store.identity(),host,route);
      await listen(server,loopback,0);
      if(!active()){await stop(server);throw safeError(denied);}
      activity.set(id,clock());
      address='http://'+loopback+':'+server.address().port;
      return {address,secret,close};
    }catch(e){
      await close();
      throw safeError(e?.pairing?e.message:offline);
    }
  }
  return {control,open,close:async()=>{
    closed=true;pending=null;
    await Promise.allSettled([...links.keys()].map(close=>close()));
  }};
}
