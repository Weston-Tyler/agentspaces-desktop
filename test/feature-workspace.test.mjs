import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import processes, { spawn } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

// The host module reads private settings at import time. Test in a new home
// and set explicit synthetic routing before importing the adapter.
const home = mkdtempSync(join(tmpdir(), 'as-remote-reader-'));
const saved = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  key==='HOME' || key==='USERPROFILE' || key.startsWith('AGENTSPACES_')));
const remote = 'fixture-peer';
for (const key of Object.keys(process.env)) if (key.startsWith('AGENTSPACES_')) delete process.env[key];
Object.assign(process.env, { HOME: home, USERPROFILE: home, AGENTSPACES_REMOTE_HOST: remote,
  AGENTSPACES_SSH_ALIAS: 'fixture-alias' });
after(() => {
  for (const key of ['HOME','USERPROFILE','AGENTSPACES_REMOTE_HOST','AGENTSPACES_SSH_ALIAS']) delete process.env[key];
  Object.assign(process.env, saved);
  rmSync(home, { recursive: true, force: true });
});
const { WorkspaceAdapter } = await import('../app/workspace-adapter.mjs');
const realSpawn = spawn;
const scope = { filesGrant: true, contentGrant: true, automaticRoots: false, roots: [join(home, 'project')] };
const example = { schema:1, host:remote, nodes:[{id:'host:'+remote,kind:'host',host:remote,title:'Café'}],
  edges:[], coverage:{limits:[]}, complete:true, modelCalls:0 };

function adapter(t, handle) {
  const stub = t.mock.method(processes, 'spawn', (command, args, options) => {
    assert.equal(command, 'ssh');
    assert.deepEqual(args, ['fixture-alias','node','--input-type=module','-']);
    assert.deepEqual(options.stdio, ['pipe','pipe','pipe']);
    return handle(args.slice(2), options);
  });
  syncBuiltinESMExports();
  assert.equal(spawn, stub);
  const client = new WorkspaceAdapter(remote);
  t.after(() => {
    client.close();
    stub.mock.restore();
    syncBuiltinESMExports();
  });
  return client;
}

function pipe(response) {
  const child = Object.assign(new EventEmitter(), {
    stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(),
    killed:false, kill(){ this.killed=true; },
  });
  child.stdin.resume();
  child.stdin.on('finish', () => response(child));
  return child;
}

test('remote inventory and inspection run the serialized reader with scoped roots and unchanged bytes', async t => {
  const root = scope.roots[0], text = '# A remote café\nJoin \u{1F30D} from your editor.';
  mkdirSync(root);
  writeFileSync(join(root, 'review.md'), text);
  writeFileSync(join(root, 'credentials.json'), '{"excluded":true}');
  const client = adapter(t, (args, options) => realSpawn(process.execPath, args, {
    ...options, cwd:home, env:{HOME:home, USERPROFILE:home, ...(process.platform==='win32'?{SystemRoot:process.env.SystemRoot}:{})},
  }));
  // Stale continuation metadata cannot redirect the reader to a different host or action.
  const graph = await client.scan({...scope,host:'local'}, [], {action:'inspect',scope:{host:'local'}});
  assert.equal(graph.host, remote);
  assert.equal(graph.complete, true);
  assert.equal(graph.modelCalls, 0);
  assert.ok(graph.nodes.every(n => n.host===remote));
  assert.doesNotMatch(JSON.stringify(graph), /credentials\.json/);
  const node = graph.nodes.find(n => n.kind==='document');
  assert.ok(node?.hash);
  const result = await client.inspect(node);
  assert.equal(result.text, text);
  assert.equal(result.source.sha256, node.hash);
  assert.equal(result.source.host, remote);
  writeFileSync(node.path, 'Changed after indexing');
  await assert.rejects(client.inspect(node), /File bytes changed|Remote workspace read failed/);
  assert.throws(() => client.inspect({...node,host:'local'}), /Host mismatch/);
  assert.throws(() => client.compare(node,{...node,host:'local'}), /Cross-host/);
  assert.throws(() => new WorkspaceAdapter('unlisted-host'), /Unsupported workspace host/);
});

test('valid JSON from failed or signalled SSH is never treated as a completed inventory', async t => {
  let code=255;
  const client = adapter(t, () => pipe(child => {
    child.stdout.end(JSON.stringify(example));
    child.emit('close',code,code===null?'SIGTERM':null);
  }));
  for (code of [255,1,null]) await assert.rejects(client.scan(scope),/Remote workspace read failed/);
});

test('a failed script upload cannot crash the process or accept a subsequent response', async t => {
  let unhandled=false;
  const client=adapter(t, () => pipe(child => {
    if(!child.stdin.listenerCount('error')) unhandled=true;
    else child.stdin.emit('error',Object.assign(new Error('write failed'),{code:'EPIPE'}));
    child.stdout.end(JSON.stringify(example));
    child.emit('close',0);
  }));
  await assert.rejects(client.scan(scope),/SSH workspace reader unavailable/);
  assert.equal(unhandled,false);
});

test('truncated, malformed and wrong-host replies fail closed without exposing the body', async t => {
  let payload;
  const client=adapter(t, () => pipe(child => {child.stdout.end(payload);child.emit('close',0);}));
  const invalidUtf8=Buffer.from(JSON.stringify(example));
  invalidUtf8[invalidUtf8.indexOf('é')]=0xff;
  for (payload of ['sensitive-fragment', '{}', '[]', 'null', invalidUtf8, JSON.stringify({...example,host:'local'}),
    JSON.stringify({...example,nodes:[{id:'other',host:'local'}]})]) {
    await assert.rejects(client.scan(scope), {message:'Remote workspace read failed'});
  }
  const node={host:remote,path:'review.md',hash:'a'.repeat(64)};
  payload=JSON.stringify({modelCalls:0,text:'stale',source:{host:remote,path:node.path,sha256:'b'.repeat(64)}});
  await assert.rejects(client.inspect(node), /Remote workspace read failed/);
  const left={host:remote,id:'a',head:'111'},right={host:remote,id:'b',head:'222'};
  const result={modelCalls:0,left,right,changedFiles:['review.md']};
  payload=JSON.stringify({...result,left:right,right:left});
  await assert.rejects(client.compare(left,right), /Remote workspace read failed/);
  payload=JSON.stringify(result);
  assert.deepEqual(await client.compare(left,right),result);
});

test('reader preserves multibyte text split across SSH stream chunks', async t => {
  const raw=Buffer.from(JSON.stringify(example)), split=raw.indexOf('é')+1;
  const client=adapter(t, () => pipe(child => {
    child.stdout.write(raw.subarray(0,split));
    child.stdout.end(raw.subarray(split));
    child.emit('close',0);
  }));
  assert.deepEqual(await client.scan(scope),example);
});

test('reader enforces the response budget in wire bytes and stops the child', async t => {
  let killed=false;
  const client=adapter(t, () => pipe(child => {
    const part=Buffer.from('é'.repeat(512*1024));
    for (let n=0;n<25&&!child.killed;n++) child.stdout.write(part);
    killed=child.killed;
    child.stdout.end();
    child.emit('close',0);
  }));
  await assert.rejects(client.scan(scope),/Workspace response exceeds budget/);
  assert.ok(killed);
});
