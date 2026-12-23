import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, rmSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createPairingClient, createPairingHost, privatePairingInterfaces} from '../app/device-pairing.mjs';

const loop='127.0.0.1';
async function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'pair-fixture-'));
  const seen=[],opened=[],stopped=[];
  const make=async()=>{
    const secret='f'.repeat(64);
    const server=http.createServer(async (req,res)=>{
      const chunks=[];
      for await (const chunk of req) chunks.push(chunk);
      seen.push({url:req.url,headers:req.headers,body:Buffer.concat(chunks).toString()});
      if(req.headers['x-agentspaces-link']!==secret) {res.writeHead(403);return res.end();}
      if(req.url==='/api/updates/commit'){res.writeHead(403);return res.end();}
      if(req.url==='/redirect'){res.writeHead(302,{Location:'https://invalid.example/'});return res.end();}
      if(req.url==='/drop'){req.socket.destroy();return;}
      res.writeHead(200,{'Set-Cookie':'as_session=never-escape','X-Private':'private','Content-Type':'application/json','Content-Security-Policy':"default-src 'self'"});
      res.end('{"ok":true}');
    });
    server.listen(0,loop);await once(server,'listening');
    const address='http://'+loop+':'+server.address().port;
    opened.push(address);
    return {secret,address,close:async()=>{server.closeAllConnections();server.close();stopped.push(address);}};
  };
  let time=Date.now();
  const options={clock:()=>time,allowLoopbackForTests:true,interfaces:()=>({loop:[{family:'IPv4',address:loop,internal:true}]})};
  const newHost=()=>createPairingHost({...options,root:join(root,'host'),openViewer:make});
  const newClient=(id='first')=>createPairingClient({...options,root:join(root,id)});
  const host=await newHost(),client=await newClient();
  const clean=[host,client];t.after(async()=>{await Promise.allSettled(clean.map(x=>x.close()));rmSync(root,{recursive:true,force:true});});
  const start=()=>host.control({action:'enable',address:loop});
  const invite=()=>host.control({action:'invite'});
  const connect=async(c=client)=>{
    const {invitation}=await invite();
    const pair=await c.control({action:'pair',invitation,label:'Tablet'});
    const {pending}=await host.control({action:'status'});
    assert.equal(pair.code,pending.code);assert.match(pair.code,/^\d{6}$/);
    await host.control({action:'approve',id:pending.id,code:pending.code});
    const answer=await c.control({action:'confirm',id:pair.id});
    assert.equal(answer.state,'paired');
    return {hostId:pair.id,clientId:pending.id};
  };
  return {root,seen,opened,stopped,host,client,newHost,newClient,clean,start,invite,connect,advance:ms=>time+=ms};
}
function get(link,path='/',extra={}) {
  return fetch(link.address+path,{headers:{'x-agentspaces-link':link.secret,...extra},redirect:'manual',signal:AbortSignal.timeout(7000)});
}
test('only an explicitly selected private interface can host; no enrollment on load',async t=>{
  const f=await fixture(t);
  const list=privatePairingInterfaces({test:['0.0.0.0','127.0.0.1','203.0.113.11','169.254.2.5','100.63.0.1','100.64.0.2','100.127.0.1','100.128.0.2','172.31.22.1','192.168.1.2','10.1.2.3'].map(address=>({family:'IPv4',address,internal:false}))});
  assert.deepEqual(list.map(x=>x.address).sort(),['10.1.2.3','100.64.0.2','100.127.0.1','172.31.22.1','192.168.1.2'].sort());
  assert.equal((await f.host.control({action:'status'})).enabled,false);
  assert.equal(existsSync(join(f.root,'host','device-pairing')),false);
  for(const address of ['0.0.0.0','192.168.1.23','localhost','10.0.0.1','::1'])
    await assert.rejects(f.host.control({action:'enable',address}));
  await assert.rejects(f.host.control({action:'invite'}));
  await assert.rejects(f.client.control({action:'pair',invitation:'https://bad.example/'}));
});
test('one-time invitation binds one device, expires, throttles wrong codes and cannot be replayed',async t=>{
  const f=await fixture(t);await f.start();
  const other=await f.newClient('second');f.clean.push(other);
  const {invitation}=await f.invite();
  const pair={action:'pair',invitation,label:'Laptop'};
  const settled=await Promise.allSettled([f.client.control(pair),other.control(pair)]);
  assert.equal(settled.filter(x=>x.status==='fulfilled').length,1);
  const i=settled.findIndex(x=>x.status==='fulfilled');
  const client=i===0?f.client:other;
  const {pending}=await f.host.control({action:'status'});
  const id=settled[i].value.id;
  assert.equal((await client.control({action:'confirm',id})).state,'pending');
  await assert.rejects(client.open(id));
  assert.equal(f.opened.length,0);
  const wrong=pending.code==='000000'?'000001':'000000';
  for(let i=0;i<5;i++)await assert.rejects(f.host.control({action:'approve',id:pending.id,code:wrong}));
  await assert.rejects(f.host.control({action:'approve',id:pending.id,code:pending.code}));
  await assert.rejects(client.control({action:'confirm',id}));
  await client.control({action:'cancel'});
  await assert.rejects(client.control(pair));
  const next=await f.invite(); f.advance(6*60_000);
  await assert.rejects(client.control({...pair,invitation:next.invitation}));
  assert.equal(f.opened.length,0);
});
test('a trusted viewer uses the restricted bridge without cookie, credential or redirect leakage',async t=>{
  const f=await fixture(t);await f.start();const {hostId}=await f.connect();
  const link=await f.client.open(hostId);
  assert.equal((await get(link,'/',{'x-agentspaces-link':'bad'})).status,403);
  assert.equal((await get(link,'/',{origin:'https://cross.example'})).status,403);
  const page=await get(link,'/',{authorization:'Bearer denied',cookie:'private=value'});
  assert.equal(page.status,200);assert.equal(page.headers.get('set-cookie'),null);assert.equal(page.headers.get('x-private'),null);
  assert.equal(page.headers.get('content-security-policy'),"default-src 'self'");assert.deepEqual(await page.json(),{ok:true});
  assert.equal(f.seen[0].headers.cookie,undefined);assert.equal(f.seen[0].headers.authorization,undefined);
  assert.equal((await get(link,'/redirect')).status,502);
  const post=path=>fetch(link.address+path,{method:'POST',headers:{'content-type':'application/json',origin:link.address,'x-agentspaces':'local-companion','x-agentspaces-link':link.secret},body:'{"ok":true}'});
  assert.equal((await post('/api/updates/commit')).status,403);
  assert.equal((await post('/api/discussions/post')).status,200);
  assert.equal(f.seen.at(-1).headers.origin,f.opened[0]);
  assert.equal((await post('/drop')).status,502);
  assert.equal(f.seen.filter(x=>x.url==='/drop').length,1);
  assert.equal((await get(link)).status,200);
  await link.close();
});
test('revoke closes only the selected device; restart restores approved identities and honors disable',async t=>{
  const f=await fixture(t);await f.start();const first=await f.connect();
  const other=await f.newClient('second');f.clean.push(other);const second=await f.connect(other);
  const a=await f.client.open(first.hostId),b=await other.open(second.hostId);
  assert.equal((await get(a)).status,200);assert.equal((await get(b)).status,200);
  await f.host.control({action:'revoke',id:first.clientId});
  assert.equal(f.stopped.length,1);
  assert.equal((await get(a)).status,403);assert.equal((await get(b)).status,200);
  await assert.rejects(f.client.open(first.hostId));
  await f.host.close();
  const restored=await f.newHost();f.clean.push(restored);
  assert.equal((await restored.control({action:'status'})).online,true);
  assert.equal((await get(b)).status,200);
  await restored.control({action:'disable'});
  await assert.rejects(other.open(second.hostId));
  await restored.close();
  const off=await f.newHost();f.clean.push(off);
  const status=await off.control({action:'status'});
  assert.equal(status.online,false);assert.equal(status.devices.length,1);
  await other.control({action:'forget',id:second.hostId});
  assert.equal((await other.control({action:'status'})).devices.length,0);
  const text=readFileSync(join(f.root,'host','device-pairing','state.json'),'utf8');
  assert.doesNotMatch(text,/invitation|privateKey|secret|code|token|as_session/);
});

test('mismatched host identity never consumes the ticket; cancellation, stale codes and abort stay closed',async t=>{
  const f=await fixture(t);await f.start();
  const {invitation}=await f.invite();
  const details=JSON.parse(Buffer.from(invitation.slice(4),'base64url').toString());
  details.id=details.id.slice(0,-1)+(details.id.endsWith('1')?'2':'1');
  const swapped='AS1.'+Buffer.from(JSON.stringify(details)).toString('base64url');
  await assert.rejects(f.client.control({action:'pair',invitation:swapped}),/reach|connection/i);
  assert.equal((await f.host.control({action:'status'})).pending,null);
  const pair=await f.client.control({action:'pair',invitation});
  assert.equal(pair.address,loop);
  const pending=(await f.host.control({action:'status'})).pending;
  await f.client.control({action:'cancel'});
  assert.equal((await f.host.control({action:'status'})).pending,null);
  await assert.rejects(f.host.control({action:'approve',id:pending.id,code:pending.code}));
  const second=await f.invite();
  await f.client.control({action:'pair',invitation:second.invitation});
  const current=(await f.host.control({action:'status'})).pending;
  f.advance(300_001);
  await assert.rejects(f.host.control({action:'approve',id:current.id,code:current.code}));
  await f.client.control({action:'cancel'});
  const {hostId}=await f.connect();
  const controller=new AbortController();controller.abort();
  await assert.rejects(f.client.open(hostId,{signal:controller.signal}));
  assert.equal(f.opened.length,0);
});

test('client grant survives restart; missing keys cannot mint a replacement host or silently change identities',async t=>{
  const f=await fixture(t);await f.start();
  const {hostId}=await f.connect();
  await f.client.close();
  const client=await f.newClient();f.clean.push(client);
  const fresh=await client.open(hostId);
  assert.equal((await get(fresh)).status,200);
  await client.control({action:'forget',id:hostId});
  await assert.rejects(get(fresh));
  await f.host.close();
  const dir=join(f.root,'host','device-pairing');
  for (const file of ['peer.key','peer.pub'])rmSync(join(dir,file));
  await assert.rejects(f.newHost(),/private pairing files/);
  assert.equal(existsSync(join(dir,'peer.key')),false);
});

test('a new invitation after Forget requires fresh approval and cannot reuse a canceled confirmation',async t=>{
  const f=await fixture(t);await f.start();
  const first=await f.connect();
  await f.client.control({action:'forget',id:first.hostId});
  const {invitation}=await f.invite();
  const request=await f.client.control({action:'pair',invitation,label:'Recovered'});
  assert.equal((await f.client.control({action:'confirm',id:request.id})).state,'pending');
  await f.host.control({action:'cancel'});
  await assert.rejects(f.client.control({action:'confirm',id:request.id}));
  await f.client.control({action:'cancel'});
  const second=await f.connect();
  assert.deepEqual(first,second);
  assert.equal((await f.host.control({action:'status'})).devices.length,1);
  await f.host.control({action:'revoke',id:second.clientId});
  await assert.rejects(f.client.control({action:'confirm',id:second.hostId}));
  await f.connect();
  assert.equal((await f.client.control({action:'status'})).devices.length,1);
});

test('a late private interface restores only the enabled address and saved port',async t=>{
  const f=await fixture(t);
  const original=await f.start(),{hostId,clientId}=await f.connect();
  await f.host.close();
  let adapter=null;
  const restored=await createPairingHost({root:join(f.root,'host'),allowLoopbackForTests:true,
    interfaces:()=>adapter?{[adapter]:[{family:'IPv4',address:loop,internal:true}]}:{},
    recoveryIntervalMs:25,openViewer:async()=>assert.fail('Recovery must never create a viewer or start work')});
  f.clean.push(restored);
  const status=()=>restored.control({action:'status'});
  assert.equal((await status()).enabled,true);
  assert.equal((await status()).online,false);
  adapter='different';
  await new Promise(resolve=>setTimeout(resolve,70));
  assert.equal((await status()).online,false);
  adapter='loop';
  for(let i=0;i<80&&!(await status()).online;i++)await new Promise(resolve=>setTimeout(resolve,25));
  const recovered=await status();
  assert.equal(recovered.online,true);
  assert.equal(recovered.address,original.address);
  assert.equal(recovered.port,original.port);
  assert.equal(recovered.devices[0].id,clientId);
  const link=await f.client.open(hostId);await link.close();
  await restored.control({action:'disable'});
  await new Promise(resolve=>setTimeout(resolve,70));
  assert.equal((await status()).online,false);
});

test('attempt limits never turn bogus invitations into grants or revoke an existing device',async t=>{
  const f=await fixture(t);await f.start();
  const {hostId,clientId}=await f.connect();
  const {invitation}=await f.invite();
  const details=JSON.parse(Buffer.from(invitation.slice(4),'base64url').toString());
  details.token=details.token==='0'.repeat(64)?'1'.repeat(64):'0'.repeat(64);
  const wrong='AS1.'+Buffer.from(JSON.stringify(details)).toString('base64url');
  for(let i=0;i<6;i++)await assert.rejects(f.client.control({action:'pair',invitation:wrong}),/expired/);
  await assert.rejects(f.client.control({action:'pair',invitation}),/Too many attempts/);
  const link=await f.client.open(hostId);await link.close();
  assert.equal((await f.host.control({action:'status'})).pending,null);
  f.advance(60_001);
  const {code}=await f.client.control({action:'pair',invitation});
  await f.host.control({action:'revoke',id:clientId});
  await assert.rejects(f.host.control({action:'approve',id:clientId,code}));
  await assert.rejects(f.client.open(hostId));
});
