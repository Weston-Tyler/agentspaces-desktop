import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
const run = code => JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',code],{env:{...process.env,AGENTSPACES_HOST_CONFIG:'',AGENTSPACES_REMOTE_HOST:'worker',AGENTSPACES_SSH_ALIAS:'worker',AGENTSPACES_LOCAL_SSH_ALIAS:'laptop',AGENTSPACES_LOCAL_PLATFORM:'win32'},encoding:'utf8'}));
test('moving companion preserves local Windows source paths and routes execution to its original host',()=>{
 const result=run(`import {executesHere,sshAliasForHost,remoteHostConfiguration} from './app/remote-host.mjs';import {hostPaths,hostOS,normalizeHostPath} from './app/platform.mjs';console.log(JSON.stringify({here:executesHere('local'),alias:sshAliasForHost('local'),remote:sshAliasForHost('worker'),absolute:hostPaths('local').isAbsolute('C:\\\\Work'),os:hostOS('local'),normalized:normalizeHostPath('C:\\\\Work','local'),defaults:remoteHostConfiguration({},'/nonexistent')}));`);
 assert.equal(result.here,false);assert.equal(result.alias,'laptop');assert.equal(result.remote,'worker');assert.equal(result.absolute,true);assert.equal(result.os,'Windows');assert.equal(result.normalized,'c:\\work');assert.deepEqual(result.defaults,{remoteHost:'remote',sshAlias:'remote'});
});
test('invalid execution mapping fails closed',()=>{
 assert.throws(()=>run(`import {remoteHostConfiguration} from './app/remote-host.mjs';remoteHostConfiguration({AGENTSPACES_LOCAL_SSH_ALIAS:'bad;command'},'/nonexistent')`));
});
test('native version probe and Codex transports use the Windows SSH route after relocation',()=>{
 const result=run(`import {EventEmitter} from 'node:events';import {PassThrough} from 'node:stream';import {readNativeVersion,CodexReadAdapter} from './app/native.mjs';import {CodexQueueAdapter} from './app/codex-queue.mjs';const calls=[];function spawn(file,args){calls.push({file,args});const c=new EventEmitter();c.stdout=new PassThrough();c.stderr=new PassThrough();c.stdin=new PassThrough();c.kill=()=>{};if(calls.length===1)queueMicrotask(()=>{c.stdout.write('2.1.300');c.emit('close',0)});return c;}await readNativeVersion('local','claude',{spawnProcess:spawn});const reader=new CodexReadAdapter({host:'local',spawnProcess:spawn});/* open starts read-only initialize and requires an RPC peer; inspect launch immediately */const opening=reader.open().catch(()=>{});await new Promise(r=>setTimeout(r,10));reader.close();const queue=new CodexQueueAdapter({host:'local',spawnProcess:spawn});const q=queue.open().catch(()=>{});await new Promise(r=>setTimeout(r,10));queue.close();console.log(JSON.stringify(calls));process.exit(0);`);
 assert.equal(result.length,3);for(const c of result){assert.equal(c.file,'ssh');assert.ok(c.args.includes('laptop'));}for(const [i,provider] of [[0,'claude'],[1,'codex'],[2,'codex']]){const encoded=/Buffer.from\('([^']+)'/.exec(result[i].args.at(-1))[1];const script=Buffer.from(encoded,'base64').toString();assert.ok(script.includes('spawn('+JSON.stringify(provider)));if(i===2)assert.ok(script.includes('[\"app-server\",\"proxy\"]'));}
});
test('companion on the named host executes there directly and keeps a verified local participant bridge',()=>{
 const result=run(`process.env.AGENTSPACES_COMPANION_HOST='worker';const {executesHere,COMPANION_SOURCE_HOST}=await import('./app/remote-host.mjs');const {createTunnel}=await import('./app/participant-connection.mjs');const {createServer}=await import('node:net');const {once}=await import('node:events');const http=await import('node:http');const target=http.createServer((req,res)=>res.end('owner'));target.listen(0,'127.0.0.1');await once(target,'listening');const reserve=createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');const port=reserve.address().port;await new Promise(r=>reserve.close(r));const bridge=await createTunnel({host:'worker',remotePort:port,localPort:target.address().port});try{console.log(JSON.stringify({initialHost:COMPANION_SOURCE_HOST,here:executesHere('worker'),windowsHere:executesHere('local'),response:await fetch('http://127.0.0.1:'+port).then(r=>r.text())}));}finally{bridge.close();await new Promise(r=>target.close(r));}`);
 assert.deepEqual(result,{initialHost:'worker',here:true,windowsHere:false,response:'owner'});
});
test('client role refuses an independent primary before touching workspace state',()=>{
 const result=run(`process.env.AGENTSPACES_COMPANION_ROLE='client';const {startServer}=await import('./app/server.mjs');try{await startServer({root:'/nonexistent/client-must-never-write'});throw Error('unexpected primary');}catch(e){console.log(JSON.stringify({blocked:e.message.includes('configured as a companion client')}));}`);
 assert.equal(result.blocked,true);
});
test('moving to the named host preserves its existing native permission checks',()=>{
 const result=run(`process.env.AGENTSPACES_COMPANION_HOST='worker';const {CodexQueueAdapter}=await import('./app/codex-queue.mjs');const a=new CodexQueueAdapter({host:'worker'});try{await a.bindExistingThread();}catch(e){console.log(JSON.stringify({reason:e.code}));}finally{a.close();}`);
 assert.equal(result.reason,'existing_thread_identity_and_execution_grant_required');
});
