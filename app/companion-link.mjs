import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { Duplex } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const loopback = '127.0.0.1';
const port = 43127;
const target = loopback + ':' + port;
const hex = /^[a-f0-9]{64}$/;
const failure = code => Object.assign(new Error(code), { code });

// A link names an already trusted SSH destination. It cannot supply credentials,
// connection options, an alternate service port or a remote shell command.
export function parseCompanionLink(value) {
  const match = typeof value === 'string' && /^(?:agentspaces:\/\/connect\/)?([a-z0-9.-]{1,253})$/i.exec(value);
  const host = match && match[1].toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') ||
      !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      host.split('.').every(label => /^(?:\d+|0x[a-f0-9]+)$/.test(label))) throw failure('invalid-link');
  return host;
}

export function formatCompanionLink(value) {
  return 'agentspaces://connect/' + parseCompanionLink(value);
}

function sshFailure(message) {
  if (/host key verification failed|host identification has changed|no .*host key is known/i.test(message)) return 'host-key-unverified';
  if (/permission denied|authentication failed|additional check|authenticate, visit/i.test(message)) return 'ssh-auth-denied';
  if (/could not resolve hostname/i.test(message)) return 'name-unresolved';
  if (/connect failed|stdio forwarding failed|administratively prohibited/i.test(message)) return 'companion-unavailable';
  if (/timed out/i.test(message)) return 'timeout';
  return 'ssh-unavailable';
}

// OpenSSH stdio forwarding needs no SSH listener or remote helper. Pool a few
// independent streams for the page's parallel assets. Never borrow a user's
// control master, alter host keys or reuse a stream across different links.
function sshPool(host, spawnProcess) {
  const options = [
    'BatchMode=yes', 'StrictHostKeyChecking=yes', 'UpdateHostKeys=no', 'ControlMaster=no',
    'ControlPath=none', 'ControlPersist=no', 'ClearAllForwardings=yes', 'PermitLocalCommand=no',
    'ForwardAgent=no', 'ForwardX11=no', 'AddKeysToAgent=no', 'ConnectionAttempts=1', 'ConnectTimeout=6',
  ];
  const args = ['-T', ...options.flatMap(option => ['-o', option]), '-W', target, '--', host];
  const agent = new http.Agent({ keepAlive: true, maxSockets: 4, maxFreeSockets: 3 });
  const children = new Set();
  let closed = false;
  agent.createConnection = (_, callback) => {
    if (closed) return callback(failure('closed'));
    let child;
    try {
      child = spawnProcess('ssh', args, { shell: false, windowsHide: true,
        stdio: Array(3).fill(process.platform === 'win32' ? 'overlapped' : 'pipe') });
    } catch (e) { return callback(failure(e.code === 'ENOENT' ? 'ssh-missing' : 'ssh-unavailable')); }
    children.add(child);
    const socket = Duplex.from({ readable: child.stdout, writable: child.stdin });
    // Duplex.from emits AbortError even for intentional idle-pool retirement,
    // after the request has detached. Keep a listener for that entire lifetime.
    socket.on('error', () => socket.destroy());
    // http.Agent calls ref() when reusing a pooled connection. Pipes need no
    // TCP keepalive. Retire them before the companion's idle HTTP deadline.
    let idle;
    socket.ref = () => clearTimeout(idle);
    socket.unref = () => { idle = setTimeout(() => socket.destroy(), 3000); idle.unref(); };
    let diagnostic = '';
    child.stderr.on('data', bytes => {
      diagnostic = (diagnostic + bytes).slice(-2048);
      socket.linkFailure = sshFailure(diagnostic);
    });
    child.on('error', e => {
      socket.linkFailure = e.code === 'ENOENT' ? 'ssh-missing' : 'ssh-unavailable';
      socket.destroy();
    });
    socket.on('close', () => {
      clearTimeout(idle);
      if (children.delete(child)) child.kill();
    });
    return socket;
  };
  agent.keepSocketAlive = socket => { socket.unref(); return !closed; };
  return { agent, close() {
    closed = true;
    agent.destroy();
    for (const child of children) child.kill();
    children.clear();
  } };
}

function exchange(agent, method, path, headers, body, timeoutMs, onResponse) {
  return new Promise((resolve, reject) => {
    const req = http.request({ agent, host: loopback, port, path, method, headers: { host: target, ...headers } },
      response => onResponse(response).then(resolve, reject));
    const timer = setTimeout(() => req.destroy(failure('timeout')), timeoutMs);
    req.once('close', () => clearTimeout(timer));
    // A disconnected pipe can emit both premature EOF and an abort error.
    req.on('error', err => reject(failure(req.socket?.linkFailure ??
      (['timeout','closed','ssh-missing'].includes(err.code) ? err.code : 'ssh-unavailable'))));
    req.end(body);
  });
}

async function probe(agent, timeoutMs) {
  // SSH authenticates the host. The remote-only HMAC key stays there. Check
  // freshness and protocol shape here, without requesting a browser session.
  const nonce = randomBytes(32).toString('hex');
  await exchange(agent, 'GET', '/api/native/bridge-probe?nonce=' + nonce, {}, null, timeoutMs, async res => {
    try {
      if (res.statusCode !== 200 || !/^application\/json(?:;|$)/i.test(res.headers['content-type'])) throw failure('companion-invalid');
      let text = '';
      for await (const chunk of res) {
        text += chunk;
        if (Buffer.byteLength(text) > 4096) throw failure('companion-invalid');
      }
      const reply = JSON.parse(text);
      if (reply.nonce !== nonce || reply.state !== 'running' || typeof reply.proof !== 'string' || !hex.test(reply.proof)) throw failure('companion-invalid');
    } catch {
      res.destroy();
      throw failure('companion-invalid');
    }
  });
}

// Only the companion's browser-facing collaboration routes may cross the
// link. New APIs, device setup, grants, terminals, jobs, updates and local
// control endpoints stay local unless explicitly reviewed here.
const readable = new Set(['/','/favicon.ico','/api/state','/api/discussions','/api/workspace','/api/health']);
const operations = new Set([
  'ask/providers','ask/search','ask/history','ask/answer','desktop/setup',
  'digest','history/search','history/status','lanes/list','artifacts/list','machines/list',
  'decisions/list','decisions/change','approvals/status',
  'work-board/list','work-board/change','work-board/continuations','providers/status','providers/availability',
  'providers/handoff/preview','agent/capabilities',
  'discussions/create','discussions/post','discussions/context','discussions/discover',
  'discussions/subscriptions','discussions/subscription','discussions/invite','discussions/joinable','discussions/join',
  'coordinator/workstream','coordinator/return-queue','coordinator/returns','coordinator/track','coordinator/reply',
  'coordinator/decide','coordinator/deliveries','coordinator/select','coordinator/scopes','coordinator/brief',
  'coordinator/expertise','coordinator/evidence','coordinator/review','coordinator/objective',
  'workspace/search','workspace/inspect','workspace/compare','fabric/observations',
].map(name => '/api/' + name));
const actionLimits = new Map([
  ['/api/desktop/setup', new Set(['status'])],
  ['/api/work-board/change', new Set(['create','claim','renew','update','complete','checkpoint','handoff'])],
  ['/api/decisions/change', new Set(['decision_create','decision_answer','decision_withdraw'])],
]);
const hostOnly = 'Open AgentSpaces on the host computer for this action.';
const responseHeaders = ['content-type','content-length','content-security-policy','x-content-type-options',
  'cross-origin-resource-policy','referrer-policy','retry-after'];

// Keep the small shell pending until its owner session has succeeded. Fully
// drain the shell first so even simultaneous reloads can reuse the same pool.
// State is checked in transit only and never copied into a buffer or logged.
async function readyPage(remote, agent, timeoutMs) {
  const cookie = remote.headers['set-cookie']?.map(c => c.split(';')[0]).find(c => /^as_session=[a-f0-9]{64}$/.test(c));
  if (!cookie || !/^text\/html(?:;|$)/i.test(remote.headers['content-type'])) {
    remote.destroy();
    throw failure('companion-invalid');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of remote) {
    length += chunk.length;
    if (length > 256 * 1024) throw failure('companion-invalid');
    chunks.push(chunk);
  }
  if (!length) throw failure('companion-invalid');
  await exchange(agent, 'GET', '/api/state', {cookie}, null, timeoutMs, async state => {
    if (state.statusCode !== 200 || !/^application\/json(?:;|$)/i.test(state.headers['content-type'])) {
      state.destroy();
      throw failure('companion-invalid');
    }
    let count = 0;
    for await (const chunk of state) {
      count += chunk.length;
      if (count > 64 * 1024 * 1024) throw failure('companion-invalid');
    }
    if (!count || !state.complete) throw failure('companion-invalid');
  });
  return {cookie, body:Buffer.concat(chunks)};
}

function accept(req, address, secret) {
  const key = req.headers['x-agentspaces-link'];
  if (!hex.test(key ?? '') || !timingSafeEqual(Buffer.from(key), secret) ||
      'http://' + req.headers.host !== address || req.headersDistinct.host?.length !== 1 ||
      (req.headers.origin !== undefined && req.headers.origin !== address) ||
      ![undefined,'none','same-origin'].includes(req.headers['sec-fetch-site']) || req.headers.upgrade ||
      !req.url.startsWith('/') || req.url.includes('#')) return false;
  const path = req.url.split('?')[0];
  if (req.method === 'GET') return !req.headers['transfer-encoding'] && !Number(req.headers['content-length'] ?? 0) &&
    (readable.has(path) || /^\/(?:vendor\/)?[a-z0-9_-]+\.(?:css|js|txt|woff2|webp)$/i.test(path));
  return req.method === 'POST' && operations.has(path) && req.headers.origin === address &&
    req.headers['x-agentspaces'] === 'local-companion' && /^application\/json(?:;|$)/i.test(req.headers['content-type']);
}

function deny(res, status, error) {
  if (res.headersSent) return res.destroy();
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
  res.end(JSON.stringify({error}));
}

export async function openCompanionLink(value, {spawnProcess = spawn, timeoutMs = 8000, signal} = {}) {
  const host = parseCompanionLink(value);
  if (signal?.aborted) throw failure('closed');
  return openRestrictedViewer(sshPool(host, spawnProcess), timeoutMs, signal);
}

// Paired devices use the same host-enforced allowlist as SSH viewers. The
// owner cookie remains on the host and no caller can select an upstream URL.
export function openLocalViewer({signal,timeoutMs=8000}={}) {
  if(signal?.aborted)throw failure('closed');
  const agent=new http.Agent({keepAlive:true,maxSockets:4,maxFreeSockets:3});
  return openRestrictedViewer({agent,close:()=>agent.destroy()},timeoutMs,signal);
}

async function openRestrictedViewer(pool,timeoutMs,signal) {
  const key = Buffer.from(randomBytes(32).toString('hex'));
  let address, cookie, closing;
  const server = http.createServer(async (req, res) => {
    try {
      if (closing || !accept(req, address, key)) return deny(res, 403, hostOnly);
      const path = req.url.split('?')[0];
      const headers = {};
      let body;
      if (req.method === 'POST') {
        const chunks = [];
        let count = 0;
        for await (const chunk of req) {
          count += chunk.length;
          if (count > 65536) return deny(res, 413, 'Request too large.');
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks);
        if (actionLimits.has(path)) {
          let data;
          try { data = JSON.parse(body); } catch {}
          if (!actionLimits.get(path).has(data?.action) ||
              (path === '/api/desktop/setup' && Object.keys(data).length !== 1)) return deny(res, 403, hostOnly);
        }
        Object.assign(headers, {origin:'http://' + target, 'x-agentspaces':'local-companion',
          'content-type':'application/json', 'content-length':body.length});
      }
      if (cookie && path.startsWith('/api/')) headers.cookie = cookie;
      await exchange(pool.agent, req.method, req.url, headers, body, path === '/' ? timeoutMs : 180000, async remote => {
        if (remote.statusCode >= 300 && remote.statusCode < 400) {
          remote.destroy();
          return deny(res, 502, 'Unexpected redirect from the companion.');
        }
        let page;
        if (path === '/' && remote.statusCode === 200) {
          page = await readyPage(remote, pool.agent, timeoutMs);
          if (closing) return;
          cookie = page.cookie;
        }
        const safe = { 'cache-control': 'no-store' };
        for (const name of responseHeaders) if (remote.headers[name] !== undefined) safe[name] = remote.headers[name];
        res.writeHead(remote.statusCode, safe);
        if (page) res.end(page.body);
        else await pipeline(remote, res);
      });
    } catch {
      deny(res, 502, 'Companion connection lost. Check the result before sending again.');
    }
  });
  const refuse = (_req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
  server.on('upgrade', refuse);
  server.on('connect', refuse);
  const close = () => {
    if (closing) return closing;
    signal?.removeEventListener('abort', close);
    cookie = undefined;
    key.fill(0);
    pool.close();
    closing = new Promise(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    return closing;
  };
  signal?.addEventListener('abort', close, {once:true});
  try {
    await probe(pool.agent, timeoutMs);
    if (closing) throw failure('closed');
    await new Promise((resolve, reject) => {
      server.once('error', () => reject(failure('ssh-unavailable')));
      server.listen(0, loopback, resolve);
    });
    if (closing) throw failure('closed');
    address = 'http://' + loopback + ':' + server.address().port;
    return { address, secret:key.toString(), close };
  } catch (err) {
    const stopped = !!closing;
    await close();
    throw stopped ? failure('closed') : err;
  }
}
