import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomInt} from 'node:crypto';
import {channel} from 'node:diagnostics_channel';
import {createSocket} from 'node:dgram';
import {once} from 'node:events';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {hostQuic,viewerQuic,quicRetryDelay} from '../app/device-quic.mjs';
import {deviceStore} from '../app/device-identity.mjs';
import {createPairingClient,createPairingHost} from '../app/device-pairing.mjs';

const loop='127.0.0.1';
const helper=new URL('../build/runtime/device-quic'+(process.platform==='win32'?'.exe':''),import.meta.url);
const needsQuic={skip:existsSync(helper)?false:'Build the packaged QUIC helper to run this integration test'};
const status=endpoint=>endpoint.control({action:'status'});

// The actual host, viewer, device keys, certificates and requests stay in
// this process. Only the last hop to the owner's workspace is a fixture.
async function computers(t) {
  const root=mkdtempSync(join(tmpdir(),'desktop-device-link-'));
  const seen=[],devices=[];
  let loseReceipt;
  const secret=randomBytes(32).toString('hex');
  const workspace=http.createServer(async(req,res)=>{
    if(req.headers['x-agentspaces-link']!==secret)return res.writeHead(403).end();
    const chunks=[];
    for await (const chunk of req)chunks.push(chunk);
    const body=Buffer.concat(chunks).toString();
    seen.push({url:req.url,body});
    if(req.url==='/api/discussions/post'&&body==='{"drop":true}'){
      // Drop the viewer transport AFTER recording the write on the host.
      loseReceipt?.();
      req.socket.destroy();
      return;
    }
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(body||'{"ready":true}');
  });
  workspace.listen(0,loop);
  await once(workspace,'listening');
  t.after(async()=>{
    try{for(const device of devices.reverse())await device.close();}
    finally{
      workspace.closeAllConnections();
      await new Promise(resolve=>workspace.close(resolve));
      rmSync(root,{recursive:true,force:true,maxRetries:5});
    }
  });
  if(process.platform==='win32'){
    // Seed only the fresh fixture. Restarts must reuse the original port,
    // even when a test deliberately occupies its UDP socket.
    const probe=net.createServer();
    const port=await listenForQuic(probe);
    try{deviceStore(join(root,'host'),'host').write({port});}
    finally{await new Promise(resolve=>probe.close(resolve));}
  }
  async function host(options={}) {
    const h=await createPairingHost({
      root:join(root,'host'),allowLoopbackForTests:true,
      interfaces:()=>({test:[{family:'IPv4',address:loop,internal:true}]}),
      openViewer:async()=>({address:'http://'+loop+':'+workspace.address().port,secret,close:async()=>{}}),
      ...options
    });
    devices.push(h);
    if(!(await status(h)).enabled)await h.control({action:'enable',address:loop});
    return h;
  }
  async function viewer(name,options={}) {
    const v=await createPairingClient({root:join(root,name),allowLoopbackForTests:true,...options});
    devices.push(v);
    return v;
  }
  function grants() {
    return ['host/device-pairing','first/paired-computers'].map(dir=>{
      const {id,devices}=JSON.parse(readFileSync(join(root,dir,'state.json'),'utf8'));
      return {id,devices};
    });
  }
  return {host,viewer,seen,grants,onDrop(fn){loseReceipt=fn;}};
}

async function pair(host,viewer) {
  const {invitation}=await host.control({action:'invite'});
  const {id,code}=await viewer.control({action:'pair',invitation,label:'Fixture viewer'});
  const {pending}=await status(host);
  assert.equal(pending.code,code);
  await host.control({action:'approve',id:pending.id,code});
  assert.equal((await viewer.control({action:'confirm',id})).state,'paired');
  return {hostId:id,viewerId:pending.id};
}

function send(link,body) {
  return fetch(link.address+'/api/discussions/post',{
    method:'POST',body,signal:AbortSignal.timeout(15000),
    headers:{'content-type':'application/json',origin:link.address,
      'x-agentspaces':'local-companion','x-agentspaces-link':link.secret}
  });
}

async function delivered(link,body='{"test":true}') {
  const response=await send(link,body);
  assert.equal(response.status,200);
  assert.equal(await response.text(),body);
}

async function verifyRoute(host,viewer,ids,expected) {
  // Allow stream completion handlers on the other end to run.
  let routes;
  for(let i=0;i<50;i++){
    routes=[(await status(host)).devices.find(d=>d.id===ids.viewerId)?.transport,
      (await status(viewer)).devices.find(d=>d.id===ids.hostId)?.transport];
    if(routes.every(value=>value===expected))return;
    await wait(10);
  }
  assert.deepEqual(routes,[expected,expected]);
}

async function udpSlot(port,onMessage) {
  const socket=createSocket('udp4');
  if(onMessage)socket.on('message',onMessage);
  const listening=once(socket,'listening');
  socket.bind({address:loop,port,exclusive:true});
  try{await listening;}catch(error){socket.close();throw error;}
  return ()=>new Promise(resolve=>socket.close(resolve));
}

async function listenForQuic(server) {
  // Windows may allocate consecutive TCP ports inside a long UDP exclusion.
  // Sample below its default dynamic range and verify UDP while TCP is held.
  for(let attempt=1;;attempt++){
    const port=process.platform==='win32'?randomInt(16384,49152):0;
    try{
      server.listen({host:loop,port,exclusive:true});
      await once(server,'listening');
      const release=await udpSlot(server.address().port);
      await release();
      return server.address().port;
    }catch(error){
      if(server.listening)await new Promise(resolve=>server.close(resolve));
      if(attempt>=32||!['EADDRINUSE','EACCES'].includes(error.code))throw error;
    }
  }
}

test('a TLS-only host serves an upgraded viewer through the original restricted route',async t=>{
  const c=await computers(t),h=await c.host({enableQuic:false}),v=await c.viewer('first');
  const ids=await pair(h,v);
  const link=await v.open(ids.hostId);
  assert.equal((await status(h)).quicAvailable,false);
  await delivered(link);
  await verifyRoute(h,v,ids,'tls');
  assert.equal(c.seen.length,1);
});

test('approved Desktop requests use the QUIC helper and never replay a lost receipt',needsQuic,async t=>{
  // Independently verify where the viewer's inner HTTPS requests actually go.
  // Pairing uses the selected TCP endpoint. QUIC data must enter the helper
  // on its own loopback port, even though the HTTPS authority stays unchanged.
  const requests=channel('http.client.request.start'),routes=[];
  let submitted;
  const observe=({request})=>{
    if(!request.socket?.encrypted)return;
    if(request.path==='/api/discussions/post')submitted=request.socket;
    routes.push({path:request.path,authority:request.getHeader('host'),port:request.socket.remotePort});
  };
  requests.subscribe(observe);
  t.after(()=>requests.unsubscribe(observe));
  const c=await computers(t),h=await c.host(),v=await c.viewer('first');
  const state=await status(h);
  assert.equal(state.quicAvailable,true);
  const {port}=state;
  await assert.rejects(async()=>{
    const release=await udpSlot(port);
    await release();
  },e=>['EADDRINUSE','EACCES'].includes(e.code),'The host must own the matching UDP port');
  const ids=await pair(h,v);
  assert.equal(c.seen.length,0);
  assert.ok(routes.some(r=>r.path==='/_pairing/request'&&r.port===port));
  const link=await v.open(ids.hostId);
  const body=JSON.stringify({text:randomBytes(32768).toString('base64')});
  await delivered(link,body);
  await verifyRoute(h,v,ids,'quic');
  const posted=routes.filter(r=>r.path==='/api/discussions/post');
  assert.equal(posted.length,1);
  assert.equal(posted[0].authority,loop+':'+port);
  assert.ok(posted[0].port>0&&posted[0].port!==port);
  let dropped=false;
  c.onDrop(()=>{submitted.destroy();dropped=true;});
  const lost=await send(link,'{"drop":true}');
  assert.equal(lost.status,502);
  assert.ok(dropped,'Fixture must interrupt a dispatched app request');
  await lost.text();
  await delivered(link);
  assert.equal(routes.filter(r=>r.path==='/api/discussions/post').length,3);
  assert.deepEqual(c.seen.map(entry=>entry.body),[body,'{"drop":true}','{"test":true}']);
});

test('existing TLS grants upgrade on reopen and survive another restart without a new invitation',needsQuic,async t=>{
  const c=await computers(t);
  let h=await c.host({enableQuic:false}),v=await c.viewer('first',{enableQuic:false});
  const ids=await pair(h,v);
  const saved=c.grants(),{port}=await status(h);
  await delivered(await v.open(ids.hostId));
  await verifyRoute(h,v,ids,'tls');
  for(let i=0;i<2;i++){
    await v.close();await h.close();
    h=await c.host();v=await c.viewer('first');
    assert.equal((await status(h)).port,port);
    await delivered(await v.open(ids.hostId));
    await verifyRoute(h,v,ids,'quic');
    assert.deepEqual(c.grants(),saved);
  }
  assert.equal(c.seen.length,3);
});

test('an occupied UDP port keeps HTTPS available and the same viewer recovers QUIC without reopening',needsQuic,async t=>{
  const c=await computers(t);
  let h=await c.host({enableQuic:false});
  const v=await c.viewer('first'),ids=await pair(h,v);
  const {port}=await status(h);
  await h.close();
  const release=await udpSlot(port);
  let link;
  try{
    h=await c.host({recoveryIntervalMs:250});
    const state=await status(h);
    assert.equal(state.online,true);
    assert.equal(state.port,port);
    assert.equal(state.quicAvailable,false);
    link=await v.open(ids.hostId);
    await delivered(link);
    await verifyRoute(h,v,ids,'tls');
  }finally{await release();}
  // A ready listener alone cannot establish which transport delivered a
  // request. Idle retry is reserved for the host; the viewer waits for work.
  for(let i=0;i<60&&!(await status(h)).quicAvailable;i++)await wait(100);
  assert.equal((await status(h)).quicAvailable,true);
  await verifyRoute(h,v,ids,'tls');
  const sent=['{"test":true}'];
  for(let i=0;i<30;i++){
    await wait(250);
    const body=JSON.stringify({sequence:i});
    await delivered(link,body);
    sent.push(body);
    if((await status(v)).devices[0].transport==='quic')break;
  }
  await verifyRoute(h,v,ids,'quic');
  assert.deepEqual(c.seen.map(x=>x.body),sent);
});

test('a TLS-only peer coexists with a QUIC viewer and revocation remains per device',needsQuic,async t=>{
  const c=await computers(t),h=await c.host();
  const current=await c.viewer('first'),older=await c.viewer('second',{enableQuic:false});
  const a=await pair(h,current),b=await pair(h,older);
  const fast=await current.open(a.hostId),classic=await older.open(b.hostId);
  await Promise.all([delivered(fast),delivered(classic)]);
  await verifyRoute(h,current,a,'quic');
  await verifyRoute(h,older,b,'tls');
  await h.control({action:'revoke',id:a.viewerId});
  await assert.rejects(current.open(a.hostId));
  const denied=await send(fast,'{"denied":true}');
  assert.equal(denied.status,403,'A revoked device sees the host denial, not a stale stream failure');
  await denied.text();
  await delivered(classic);
  await verifyRoute(h,older,b,'tls');
  assert.equal(c.seen.length,3);
  assert.ok(c.seen.every(entry=>entry.body==='{"test":true}'));
});

function trackHelpers(t) {
  let count=0;
  const started=channel('child_process'),helpers=new Set();
  const observe=({process:child})=>{
    child.once('spawn',()=>{
      if(!/^device-quic(?:\.exe)?$/i.test(basename(child.spawnfile)))return;
      count++;
      helpers.add(child);
      child.once('close',()=>helpers.delete(child));
    });
  };
  started.subscribe(observe);
  t.after(()=>started.unsubscribe(observe));
  async function expectHelpers(n) {
    for(let i=0;i<100&&helpers.size!==n;i++)await wait(25);
    assert.equal(helpers.size,n,'Only the active host and open viewer may keep a transport process');
  }
  return {expectHelpers,get count(){return count;},get children(){return [...helpers];}};
}

test('closing and reopening viewers retires their helpers and disabling sharing releases the UDP port',needsQuic,async t=>{
  const {expectHelpers}=trackHelpers(t);
  const c=await computers(t),h=await c.host(),v=await c.viewer('first');
  const {port}=await status(h);
  const ids=await pair(h,v);
  await expectHelpers(1);
  for(let i=0;i<4;i++){
    const viewer=i===0?v:await c.viewer('first');
    await delivered(await viewer.open(ids.hostId));
    await verifyRoute(h,viewer,ids,'quic');
    await expectHelpers(2);
    await viewer.close();
    await expectHelpers(1);
  }
  await h.control({action:'disable'});
  await expectHelpers(0);
  const release=await udpSlot(port);
  await release();
  assert.equal(c.seen.length,4);
});

test('a silent UDP peer costs one bounded dial for concurrent requests and none during backoff',needsQuic,async t=>{
  // Start with a real offer, then replace only our own UDP listener with
  // one which discards all datagrams. No application bytes are submitted.
  const target=http.createServer((_,res)=>res.writeHead(403).end());
  await listenForQuic(target);
  t.after(()=>new Promise(resolve=>target.close(resolve)));
  const endpoint={address:loop,port:target.address().port};
  const host=await hostQuic({...endpoint,target:endpoint.port,signal:new AbortController().signal});
  assert.ok(host?.available);
  const {offer}=host;
  await host.close();
  const origins=new Set();
  const release=await udpSlot(endpoint.port,(_msg,peer)=>origins.add(peer.port));
  t.after(release);
  const observed=trackHelpers(t);
  const viewer=viewerQuic(endpoint,offer,async()=>offer);
  t.after(()=>viewer.close());
  const burst=()=>Promise.all(Array.from({length:200},()=>viewer.connect()));
  assert.ok((await burst()).every(link=>link===null));
  assert.ok(!viewer.due);
  assert.ok((await burst()).every(link=>link===null));
  assert.equal(observed.count,1);
  assert.equal(origins.size,1,'All handshakes came from the same ephemeral UDP port');
  await observed.expectHelpers(0);
});

test('closing a viewer during QUIC startup does not start a fallback connection',needsQuic,async t=>{
  const c=await computers(t),h=await c.host(),v=await c.viewer('first');
  const ids=await pair(h,v),link=await v.open(ids.hostId);
  const {port}=await status(h);
  const children=channel('child_process'),sockets=channel('net.client.socket');
  let closing,lateConnections=0;
  const closeOnSpawn=({process:child})=>child.once('spawn',()=>{
    if(/^device-quic(?:\.exe)?$/i.test(basename(child.spawnfile)))closing=v.close();
  });
  const countDirect=({socket})=>socket.once('connect',()=>{
    if(closing&&socket.remotePort===port)lateConnections++;
  });
  children.subscribe(closeOnSpawn);
  sockets.subscribe(countDirect);
  t.after(()=>{
    children.unsubscribe(closeOnSpawn);
    sockets.unsubscribe(countDirect);
  });
  await send(link,'{"close":true}').catch(()=>null);
  assert.ok(closing,'A real QUIC dial was interrupted');
  await closing;
  await wait(100); // Settle any late socket callbacks after the viewer stopped.
  assert.equal(c.seen.length,0);
  assert.equal(lateConnections,0);
});

test('an owner can disable the host while a returning network restores the listener',async t=>{
  const c=await computers(t);
  const original=await c.host();
  await original.close();
  const started=Promise.withResolvers();
  let ready=false;
  const h=await c.host({recoveryIntervalMs:25,canRecover:()=>{
    if(!ready)return false;
    started.resolve();
    return true;
  }});
  assert.equal((await status(h)).online,false);
  ready=true;
  await started.promise;
  const state=await h.control({action:'disable'});
  assert.equal(state.enabled,false);
  assert.equal(state.online,false);
  assert.equal(state.quicAvailable,false);
  await wait(60);
  assert.equal((await status(h)).online,false);
  assert.equal(c.seen.length,0);
});

test('a failed pre-submit stream drains its viewer without interrupting a healthy stream',needsQuic,async t=>{
  const observed=trackHelpers(t);
  const target=net.createServer(socket=>socket.on('error',()=>{}).pipe(socket));
  const listen=async port=>{target.listen(port,loop);await once(target,'listening');};
  await listenForQuic(target);
  const endpoint={address:loop,port:target.address().port};
  const host=await hostQuic({...endpoint,target:endpoint.port,signal:new AbortController().signal});
  assert.ok(host?.available);
  let refreshes=0;
  const viewer=viewerQuic(endpoint,host.offer,async()=>{refreshes++;return host.offer;});
  t.after(async()=>{await viewer.close();await host.close();if(target.listening)target.close();});
  const first=await viewer.connect();
  assert.ok(first);
  const echo=async socket=>{
    const received=once(socket,'data');
    socket.write('still here');
    assert.equal((await received)[0].toString(),'still here');
  };
  await echo(first);
  const retired=once(target,'close');
  target.close(); // Keep the existing stream open but refuse new streams.
  assert.equal(await viewer.connect(),null);
  assert.equal(viewer.due,false);
  await observed.expectHelpers(2);
  await echo(first);
  first.end();
  await retired;
  await observed.expectHelpers(1);
  assert.equal(refreshes,0,'Recovery must not contact the host until new work arrives');
  await listen(endpoint.port);
  for(let i=0;i<50&&!viewer.due;i++)await wait(100);
  const next=await viewer.connect();
  assert.ok(next);
  assert.equal(refreshes,1,'Retire the failed route and fetch a fresh trusted offer');
  await echo(next);
  next.end();
});

async function interrupt(child){
  const closed=once(child,'close');
  assert.ok(child.kill(),'Only the fixture helper may be stopped');
  await closed;
}

test('a lost host and viewer helper recover with the same open workspace, grants and no duplicate writes',needsQuic,async t=>{
  const watched=trackHelpers(t);
  const c=await computers(t),h=await c.host(),v=await c.viewer('first');
  const ids=await pair(h,v),saved=c.grants();
  const link=await v.open(ids.hostId);
  let count=0;
  const transfer=()=>delivered(link,JSON.stringify({sequence:count++}));
  async function recover(){
    for(let i=0;i<40;i++){
      await wait(200);
      await transfer();
      if((await status(v)).devices[0].transport==='quic')break;
    }
    await verifyRoute(h,v,ids,'quic');
    await watched.expectHelpers(2);
    assert.deepEqual(c.grants(),saved);
  }
  await transfer();
  await verifyRoute(h,v,ids,'quic');
  await watched.expectHelpers(2);
  const [host,viewer]=watched.children;
  await interrupt(viewer);
  await transfer();
  await verifyRoute(h,v,ids,'tls');
  await recover();
  await interrupt(host);
  await transfer();
  await verifyRoute(h,v,ids,'tls');
  await recover();
  assert.deepEqual(c.seen.map(x=>JSON.parse(x.body).sequence),Array.from({length:count},(_,i)=>i));
});

test('a host helper crash cannot bypass an update hold or disable HTTPS',needsQuic,async t=>{
  const watched=trackHelpers(t);
  let checks=0;
  const c=await computers(t),h=await c.host({canRecover:()=>{checks++;return false;}});
  const v=await c.viewer('first',{enableQuic:false}),ids=await pair(h,v);
  const link=await v.open(ids.hostId);
  await watched.expectHelpers(1);
  await interrupt(watched.children[0]);
  for(let i=0;i<80&&!checks;i++)await wait(50);
  assert.ok(checks,'Loss should trigger a guarded recovery check before the 15s interface poll');
  await watched.expectHelpers(0);
  assert.equal(watched.count,1);
  assert.equal((await status(h)).quicAvailable,false);
  await delivered(link);
  await verifyRoute(h,v,ids,'tls');
  assert.equal(c.seen.length,1);
});

test('host and viewer retry delays grow with jitter inside a one-minute limit',()=>{
  for(const [index,ceiling] of [2000,4000,8000,16000,32000,60000,60000].entries()){
    const delay=quicRetryDelay(index);
    assert.ok(delay>=ceiling*0.75&&delay<=ceiling);
  }
  assert.ok(quicRetryDelay(1000)<=60000);
});

test('a gateway rebind preserves a live helper and still recovers a later helper exit',needsQuic,async t=>{
  const watched=trackHelpers(t);
  const servers=[],create=https.createServer;
  t.mock.method(https,'createServer',(...args)=>{
    const server=create(...args);
    servers.push(server);
    return server;
  });
  const c=await computers(t),h=await c.host({recoveryIntervalMs:100});
  const {port}=await status(h);
  await watched.expectHelpers(1);
  const [host]=watched.children;
  const gateway=servers.find(server=>server.address()?.port===port);
  const closed=once(gateway,'close');
  gateway.close();
  await closed;
  for(let i=0;i<40&&!(await status(h)).online;i++)await wait(50);
  assert.equal((await status(h)).online,true);
  assert.equal(watched.count,1);
  await interrupt(host);
  for(let i=0;i<100&&!(await status(h)).quicAvailable;i++)await wait(50);
  await watched.expectHelpers(1);
  assert.equal((await status(h)).quicAvailable,true);
  assert.equal(watched.count,2);
});
