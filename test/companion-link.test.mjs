import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once, EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createBridgeHealth } from '../app/bridge-health.mjs';
import { parseCompanionLink, formatCompanionLink, openCompanionLink } from '../app/companion-link.mjs';

const owner = 'as_session=' + 'a'.repeat(64);
const nonceProbe = createBridgeHealth();
const target = '127.0.0.1:43127';

function mockChild() {
  const child = new EventEmitter();
  Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill() { this.killed = true; this.stdin.destroy(); this.stdout.destroy(); this.stderr.destroy(); } });
  return child;
}

// Each simulated ssh process transports the exact HTTP byte stream to a fixture.
async function fixture(t, override = () => false) {
  const calls = [], requests = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const url = new URL(req.url, 'http://' + target);
    requests.push({ path: url.pathname, headers: req.headers, body });
    if (override(req, res, url)) return;
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/api/native/bridge-probe') {
      res.end(JSON.stringify(nonceProbe.respond(url.searchParams.get('nonce'))));
    } else {
      if (url.pathname === '/') res.setHeader('content-type','text/html; charset=utf-8');
      res.setHeader('Set-Cookie', [owner + '; HttpOnly; SameSite=Strict; Path=/', 'other=secret']);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Content-Security-Policy', "default-src 'self'");
      res.end('{"ok":true}');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  function spawnProcess(...args) {
    const child = mockChild();
    const socket = net.connect(server.address().port, '127.0.0.1');
    socket.on('error', () => child.stdout.end());
    child.stdin.pipe(socket).pipe(child.stdout);
    child.stdin.on('close', () => socket.destroy());
    calls.push({ args, child });
    return child;
  }
  return { spawnProcess, calls, requests, port:server.address().port };
}

function request(link, path, { method = 'GET', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(link.address, { path, method, agent: false, headers: {
      'x-agentspaces-link': link.secret, ...headers,
    } }, res => {
      let data = '';
      res.on('data', part => data += part);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const post = link => ({ method: 'POST', headers: { origin: link.address, 'content-type': 'application/json', 'x-agentspaces': 'local-companion' }, body: '{"text":"hi"}' });

test('links identify a single host and never carry credentials, SSH options or arbitrary URLs', async () => {
  assert.equal(formatCompanionLink('Shared-Box'), 'agentspaces://connect/shared-box');
  assert.equal(parseCompanionLink('agentspaces://connect/Team.Lab.example'), 'team.lab.example');
  for (const value of [null, {}, 0, '', 'user@host', 'http://host', 'agentspaces://connect/host?key=secret',
    'agentspaces://connect//host','agentspaces://connect/host/', 'host.', '.host', '127.0.0.1', '127.1',
    '0x7f000001', 'localhost', '[::1]', '-oX', 'a--b-', 'a..b', 'h%20', 'a'.repeat(64), 'host:22', 'a\nb', 'a\n', 'a b', 'host;cmd']) {
    assert.throws(() => parseCompanionLink(value), { code: 'invalid-link' });
  }
  await assert.rejects(openCompanionLink('-oProxyCommand=bad', {spawnProcess: assert.fail}), {code: 'invalid-link'});
});

test('verifies a fresh nonce first and keeps the fixed SSH endpoint, browser and owner credentials isolated', async t => {
  const f = await fixture(t);
  const link = await openCompanionLink('agentspaces://connect/Box', f);
  t.after(link.close);
  assert.match(link.address, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(link.secret, /^[a-f0-9]{64}$/);
  assert.deepEqual(f.requests.map(r => r.path), ['/api/native/bridge-probe']);
  const [command, args, options] = f.calls[0].args;
  assert.equal(command, 'ssh');
  assert.equal(options.shell, false);
  assert.deepEqual(args.slice(-4), ['-W', target, '--', 'box']);
  for (const opt of ['BatchMode=yes','StrictHostKeyChecking=yes','UpdateHostKeys=no','ControlPath=none','PermitLocalCommand=no','ClearAllForwardings=yes','ForwardAgent=no']) assert.ok(args.includes(opt));
  const page = await request(link, '/?view=coordinator', { headers: { cookie: 'as_session=untrusted', authorization: 'Bearer secret' } });
  assert.equal(page.status, 200);
  assert.equal(page.headers['set-cookie'], undefined);
  assert.equal(page.headers['access-control-allow-origin'], undefined);
  assert.equal(page.headers['content-security-policy'], "default-src 'self'");
  assert.equal(f.requests[1].headers.cookie, undefined);
  assert.equal(f.requests[2].path, '/api/state');
  assert.equal(f.requests[2].headers.cookie, owner);
  assert.equal((await request(link, '/vendor/xterm.js')).status, 200);
  assert.equal((await request(link, '/api/state')).status, 200);
  assert.equal((await request(link, '/api/discussions/post', post(link))).status, 200);
  assert.equal(f.requests.at(-1).body, post(link).body);
  assert.equal(f.requests.at(-1).headers.cookie, owner);
  assert.equal(f.requests.at(-1).headers.origin, 'http://' + target);
  assert.equal(f.requests.at(-1).headers['x-agentspaces'], 'local-companion');
  assert.ok(f.requests.every(r => r.headers.host === target && !r.headers.authorization && !r.headers['x-agentspaces-link']));
  assert.equal(f.calls.length, 1, 'reuse verified link for sequential UI assets');
  await link.close();
  assert.ok(f.calls.every(c => c.child.killed));
  await assert.rejects(request(link, '/'));
});

test('rejects cross-site, malformed, terminal, installation and administrative requests before SSH', async t => {
  const f = await fixture(t);
  const link = await openCompanionLink('box', f);
  t.after(link.close);
  for (const headers of [{host:'elsewhere.test'}, {origin:'null'}, {origin:'http://localhost'}, {'sec-fetch-site':'cross-site'}, {'sec-fetch-site':'same-site'},
    {'x-agentspaces-link':''}, {'x-agentspaces-link':'a'.repeat(64)}, {connection:'Upgrade',upgrade:'websocket'}]) {
    assert.equal((await request(link, '/', {headers})).status, 403);
  }
  for (const path of ['//example.org', 'http://example.org/', '/api/%2e%2e/state', '/api/updates/status', '/api/native/bridge-probe', '/api/native/terminal/list']) {
    assert.equal((await request(link, path)).status, 403, path);
  }
  for (const path of ['/api/native/terminal/open','/api/stop','/api/updates/prepare','/api/desktop/connect-all','/api/router/install','/api/connector','/api/grant','/api/native/register','/api/headless/launch','/api/approvals/answer','/api/approvals/verify',
    '/api/ecosystem/held-wakes','/api/ecosystem/allow-wake',
    '/api/coordinator/send-review','/api/ask/cancel','/api/agent/message','/api/unknown']) {
    assert.equal((await request(link, path, post(link))).status, 403, path);
  }
  for (const field of ['origin', 'x-agentspaces']) {
    const options = post(link);
    delete options.headers[field];
    assert.equal((await request(link, '/api/discussions/post', options)).status, 403);
  }
  assert.equal(f.requests.length, 1);
});

test('fails closed on invalid, replayed, oversized or stopping probes', async t => {
  for (const body of ['not json', 'x'.repeat(4097), JSON.stringify(nonceProbe.respond('0'.repeat(64))), 'stopping']) {
    const f = await fixture(t, (_req, res, url) => {
      res.setHeader('content-type', 'application/json');
      res.end(body === 'stopping' ? JSON.stringify(nonceProbe.respond(url.searchParams.get('nonce'), 'stopping')) : body);
      return true;
    });
    await assert.rejects(openCompanionLink('box', f), {code:'companion-invalid'});
    assert.ok(f.calls[0].child.killed);
  }
});

test('SSH failures and timeout have bounded errors and release the transport', async () => {
  for (const [line, code] of [['Host key verification failed.', 'host-key-unverified'], ['Permission denied', 'ssh-auth-denied'],
    ['Could not resolve hostname', 'name-unresolved'], ['connect failed: Connection refused', 'companion-unavailable'], ['missing','ssh-missing'], ['', 'timeout']]) {
    const child = mockChild();
    await assert.rejects(openCompanionLink('box', {timeoutMs: 100, spawnProcess() {
      queueMicrotask(() => {
        if (line === 'missing') child.emit('error', Object.assign(Error('private'), {code:'ENOENT'}));
        else if (line) { child.stderr.write(line + ' private'); child.stdout.end(); }
      });
      return child;
    }}), err => err.code === code && !err.message.includes('private'));
    assert.ok(child.killed);
  }
});

test('aborts cleanly and never replays a mutation after an ambiguous disconnect', async t => {
  const f = await fixture(t, (req, res) => { if (req.method === 'POST') {res.destroy();return true;} });
  const controller = new AbortController();
  const link = await openCompanionLink('box', {...f, signal:controller.signal});
  t.after(link.close);
  await request(link, '/');
  assert.equal((await request(link, '/api/discussions/post', post(link))).status, 502);
  assert.equal(f.requests.filter(r => r.path === '/api/discussions/post').length, 1);
  controller.abort();
  await link.close();
  await assert.rejects(request(link, '/'));
  await assert.rejects(openCompanionLink('box', {signal:controller.signal, spawnProcess:assert.fail}), {code:'closed'});
});

test('abrupt SSH exit on real child stdio cannot crash the shell or leak stderr', async () => {
  for (const [diagnostic, code] of [['Permission denied', 'ssh-auth-denied'], ['', 'ssh-unavailable']]) {
    const spawnProcess = () => spawn(process.execPath, ['-e', 'console.error(process.argv[1]);process.exitCode=255', diagnostic]);
    await assert.rejects(openCompanionLink('box', {spawnProcess}), {code});
  }
});

test('closes in-flight probes immediately when the picker goes away', async () => {
  const child = mockChild();
  const controller = new AbortController();
  const opened = openCompanionLink('box', {signal:controller.signal, spawnProcess:() => child});
  controller.abort();
  await assert.rejects(opened, {code:'closed'});
  assert.ok(child.killed);
});

test('accepts setup status only, bounds request bodies and suppresses remote redirects', async t => {
  const f = await fixture(t, (req,res) => {
    if(req.url === '/app.js') {res.writeHead(302, { location:'https://elsewhere.example/' });res.end();return true;}
  });
  const link = await openCompanionLink('box', f);
  t.after(link.close);
  await request(link, '/');
  const redirect = await request(link, '/app.js');
  assert.equal(redirect.status, 502);
  assert.equal(redirect.headers.location, undefined);
  const setup = body => request(link, '/api/desktop/setup', {...post(link),body});
  assert.equal((await setup('{"action":"status"}')).status, 200);
  assert.equal((await setup('{"action":"check"}')).status, 403);
  assert.equal((await setup('{"action":"status","install":true}')).status, 403);
  assert.equal((await setup(' '.repeat(65537))).status, 413);
  assert.equal(f.requests.filter(r => r.path === '/api/desktop/setup').length, 1);
});

test('concurrent page assets share a bounded set of pipes and surplus idle streams retire safely', async t => {
  const f = await fixture(t);
  const children = [];
  const link = await openCompanionLink('box', {spawnProcess(_cmd, _args, options) {
    const forward = "const stream=require('node:net').connect(+process.argv[1], '127.0.0.1');process.stdin.pipe(stream).pipe(process.stdout)";
    const child = spawn(process.execPath, ['-e',forward,String(f.port)],options);
    children.push(child);
    return child;
  }});
  t.after(link.close);
  const responses = await Promise.all(Array.from({length:24},()=>request(link,'/app.js')));
  assert.ok(responses.every(res => res.status === 200));
  assert.ok(children.length > 1 && children.length <= 4);
  await link.close();
  assert.ok(children.every(child => child.killed || child.exitCode !== null));
});

test('withholds the page when the companion omits an owner cookie or rejects the owner state check', async t => {
  for (const missing of [true, false]) {
    const f = await fixture(t, (req, res) => {
      if(req.url === '/') {
        if(!missing) res.setHeader('set-cookie',owner + '; HttpOnly; SameSite=Strict; Path=/');
        res.setHeader('content-type','text/html');
        res.end('<html>private page</html>');
        return true;
      }
      if(req.url === '/api/state') {
        res.writeHead(401,{'content-type':'application/json'});
        res.end('{"error":"private diagnostic"}');
        return true;
      }
    });
    const link = await openCompanionLink('box',f);
    t.after(link.close);
    const response = await request(link,'/');
    assert.equal(response.status, 502);
    assert.doesNotMatch(response.data,/private page|private diagnostic|as_session/);
    assert.deepEqual(f.requests.map(r => r.path), ['/api/native/bridge-probe','/',...(missing?[]:['/api/state'])]);
    if(!missing) assert.equal(f.requests.at(-1).headers.cookie,owner);
  }
});

test('board actions cannot be used as an alternate route for machine changes and approval grants', async t => {
  const f = await fixture(t);
  const link = await openCompanionLink('box',f);
  t.after(link.close);
  await request(link,'/');
  const change = (path,action) => request(link,path,{...post(link),body:JSON.stringify({action})});
  for (const action of ['machine_create','machine_cancel','machine_reconcile','decision_approve','decision_revoke','artifact_create','unknown']) {
    assert.equal((await change('/api/work-board/change',action)).status,403);
    assert.equal((await change('/api/decisions/change',action)).status,403);
  }
  assert.equal((await change('/api/work-board/change','claim')).status,200);
  assert.equal((await change('/api/decisions/change','decision_answer')).status,200);
});
