import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, symlinkSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const verifyPackage = require('../scripts/verify-package.cjs');
const hash = value => createHash('sha256').update(value).digest('hex');
function fixture(t, { runnerInManifest = true, omitted } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'as-package-contents-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const runtime = join(root, 'resources', 'runtime'), app = join(root, 'resources', 'app');
  mkdirSync(runtime, { recursive: true }); mkdirSync(app, { recursive: true });
  const platform = process.platform === 'win32' ? 'win32' : 'linux';
  const binaryName = platform === 'win32' ? 'node.exe' : 'node';
  writeFileSync(join(runtime, binaryName), 'synthetic runtime');
  const quicName = platform === 'win32' ? 'device-quic.exe' : 'device-quic';
  writeFileSync(join(runtime, quicName), 'synthetic QUIC binary');
  writeFileSync(join(runtime, 'DEVICE-QUIC-LICENSES.txt'), 'synthetic QUIC licenses');
  const deviceQuic = { protocol: 'agentspaces-device-quic/1', binarySHA256: hash('synthetic QUIC binary'), licensesSHA256: hash('synthetic QUIC licenses') };
  writeFileSync(join(runtime, 'NODE-LICENSE.txt'), 'Synthetic license');
  const sources = { 'app/desktop.mjs': 'synthetic desktop', 'ui/index.html': 'synthetic UI', 'ui/setup-guide.txt': 'synthetic help', 'assets/agentspaces.png': 'synthetic image', LICENSE: 'synthetic license', NOTICE: 'synthetic notice', 'scripts/machine-run.py': 'synthetic machine runner',
    'scripts/business-agent.mjs': 'synthetic partner connector', 'scripts/pair-review-client.mjs': 'synthetic owner pairing', 'scripts/antigravity-mcp.mjs': 'synthetic adapter',
    'scripts/install-router.mjs': 'synthetic router setup', 'scripts/install-antigravity-participant.mjs': 'synthetic participant setup',
    'scripts/pair-antigravity-participant.mjs': 'synthetic participant pairing',
    'app/relay-recovery.mjs':'synthetic recovery', 'scripts/start-relay.ps1':'synthetic launcher', 'docs/native-quic.md':'synthetic guide',
    'scripts/install-grok.mjs':'synthetic Grok setup',
    'scripts/install-antigravity-queue.mjs':'synthetic queue setup',
    'scripts/antigravity-queue.mjs':'synthetic notification helper',
    'docs/native-connection.md':'synthetic connection help',
    'docs/provider-interactions.md':'synthetic feature help' };
  const sourceFiles = {};
  for (const [path, content] of Object.entries(sources)) {
    const file = join(app, path); mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, content);
    if (path !== omitted && (path !== 'scripts/machine-run.py' || runnerInManifest)) sourceFiles[path] = hash(content);
  }
  writeFileSync(join(runtime, 'build-manifest.json'), JSON.stringify({ platform, architecture: process.arch, deviceQuic, sourceFiles, sourceSHA256: hash(JSON.stringify(sourceFiles)), nodeSHA256: hash('synthetic runtime') }));
  return { root, runtime, app, binaryName, quicName, context: { appOutDir: root, electronPlatformName: platform } };
}

test('packaged runtime rejects extra files and directories before running its binary', async t => {
  for (const kind of ['file', 'directory']) {
    const f = fixture(t), entry = join(f.runtime, 'unexpected-state');
    if (kind === 'file') writeFileSync(entry, 'synthetic private-like fixture'); else mkdirSync(entry);
    await assert.rejects(verifyPackage(f.context), /runtime.*unexpected entry/i);
  }
});

test('packaged runtime rejects a linked required file before reading or executing it', async t => {
  const f = fixture(t), target = join(f.root, 'external-synthetic-file');
  writeFileSync(target, 'synthetic external bytes'); rmSync(join(f.runtime, f.binaryName));
  linkSync(target, join(f.runtime, f.binaryName));
  await assert.rejects(verifyPackage(f.context), /runtime.*unlinked regular files/i);
});

test('packaged runtime rejects a symlinked directory without following it', async t => {
  const f = fixture(t), actual = join(f.root, 'empty-runtime'); mkdirSync(actual);
  rmSync(f.runtime, { recursive: true });
  symlinkSync(actual, f.runtime, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(verifyPackage(f.context), /runtime.*real directory/i);
});

test('packaged manifest must cover the shared machine runner', async t => {
  const f = fixture(t, { runnerInManifest: false });
  await assert.rejects(verifyPackage(f.context), /manifest.*machine runner/i);
});

test('modified machine runner fails the packaged source hash before runtime execution', async t => {
  const f = fixture(t); writeFileSync(join(f.app, 'scripts/machine-run.py'), 'changed synthetic runner');
  await assert.rejects(verifyPackage(f.context), /Packaged source changed.*machine-run.py/);
});


test('runtime allowlist supports each target and rejects incomplete or mixed-platform contents', t => {
  const { assertRuntimeContents } = require('../scripts/package-contents.cjs');
  const root = mkdtempSync(join(tmpdir(), 'as-runtime-allowlist-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const platform of ['win32', 'linux', 'darwin']) {
    const path = join(root, platform); mkdirSync(path);
    assert.doesNotThrow(() => assertRuntimeContents(path, platform, { complete: false }));
    assert.throws(() => assertRuntimeContents(path, platform), /missing required files/);
    for (const name of [platform === 'win32' ? 'node.exe' : 'node', 'NODE-LICENSE.txt', 'build-manifest.json',
      platform === 'win32' ? 'device-quic.exe' : 'device-quic', 'DEVICE-QUIC-LICENSES.txt']) writeFileSync(join(path, name), 'synthetic');
    assert.doesNotThrow(() => assertRuntimeContents(path, platform));
    assert.throws(() => assertRuntimeContents(path, platform === 'win32' ? 'linux' : 'win32'), /unexpected entry/);
  }
});

test('packaging requires the matching QUIC helper, its version and all notices before launching it', async t => {
  for (const component of ['helper', 'license']) {
    const absent = fixture(t), name = component === 'helper' ? absent.quicName : 'DEVICE-QUIC-LICENSES.txt';
    rmSync(join(absent.runtime, name));
    await assert.rejects(verifyPackage(absent.context), /runtime.*missing required files/i);
    const corrupt = fixture(t);
    writeFileSync(join(corrupt.runtime, name), 'stale artifact from a previous update');
    await assert.rejects(verifyPackage(corrupt.context), /QUIC.*manifest/i);
  }
  const stale = fixture(t);
  const path = join(stale.runtime, 'build-manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.deviceQuic.protocol = 'agentspaces-device-quic/0';
  writeFileSync(path, JSON.stringify(manifest));
  await assert.rejects(verifyPackage(stale.context), /QUIC.*manifest/i);
});

test('preparation refuses leftover state before copying or following any runtime files', { skip: !['win32', 'linux'].includes(process.platform) || process.arch !== 'x64' || process.versions.node.split('.')[0] !== '24' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'as-prepare-runtime-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts')); mkdirSync(join(root, 'build', 'runtime'), { recursive: true });
  for (const name of ['prepare-package.mjs', 'package-contents.cjs']) copyFileSync(fileURLToPath(new URL('../scripts/' + name, import.meta.url)), join(root, 'scripts', name));
  // Synthetic import stubs keep this test independent of native addon builds.
  for (const [name, module] of [['@agentspaces/client', 'index.js'], ['node-pty', 'index.js'], ['@modelcontextprotocol/sdk', 'server/mcp.js']]) {
    const directory = join(root, 'node_modules', name); mkdirSync(join(directory, module, '..'), { recursive: true });
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name, type: 'module', exports: module === 'index.js' ? './index.js' : { './server/mcp.js': './server/mcp.js' } }));
    writeFileSync(join(directory, module), 'export {};');
  }
  const forbidden = join(root, 'build', 'runtime', 'unexpected-state');
  writeFileSync(forbidden, 'SYNTHETIC CONTENT MUST BE PRESERVED');
  const preload = join(root, 'guard.mjs');
  writeFileSync(preload, "import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module'; fs.copyFileSync=()=>{throw Error('unexpected_runtime_copy')}; syncBuiltinESMExports(); globalThis.fetch=()=>{throw Error('unexpected_network')};");
  const run = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(root, 'scripts', 'prepare-package.mjs')], { cwd: root, encoding: 'utf8', timeout: 10000 });
  assert.equal(run.status, 1); assert.match(run.stderr, /runtime.*unexpected entry/i);
  assert.doesNotMatch(run.stderr, /unexpected_runtime_copy|unexpected_network/);
  assert.equal(readFileSync(forbidden, 'utf8'), 'SYNTHETIC CONTENT MUST BE PRESERVED');
});

test('review client and participant setup scripts are shipped, covered by the manifest and verified before launch', async t => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const preparation = readFileSync(new URL('../scripts/prepare-package.mjs', import.meta.url), 'utf8');
  for (const name of ['scripts/business-agent.mjs','scripts/pair-review-client.mjs','scripts/antigravity-mcp.mjs','scripts/install-router.mjs','scripts/install-antigravity-participant.mjs','scripts/pair-antigravity-participant.mjs']) {
    assert.ok(pkg.build.files.includes(name), name);
    assert.ok(preparation.includes(JSON.stringify(name)), name);
    const missing = fixture(t, { omitted:name });
    await assert.rejects(verifyPackage(missing.context), /manifest.*review client/i);
    const changed = fixture(t);
    writeFileSync(join(changed.app, name), 'modified adapter');
    await assert.rejects(verifyPackage(changed.context), /Packaged source changed/);
  }
});

test('the offline setup guide must be in the source inventory and match the package', async t => {
  const name = 'ui/setup-guide.txt';
  const missing = fixture(t, { omitted: name });
  await assert.rejects(verifyPackage(missing.context), /manifest.*setup guide/i);
  const changed = fixture(t);
  writeFileSync(join(changed.app, name), 'changed setup instructions');
  await assert.rejects(verifyPackage(changed.context), /Packaged source changed.*setup-guide/);
});

test('installers include Grok and Antigravity helpers and reject missing or changed copies', async t => {
  const pkg = require('../package.json');
  for (const name of ['scripts/install-grok.mjs', 'scripts/install-antigravity-queue.mjs',
    'scripts/antigravity-queue.mjs', 'docs/native-connection.md', 'docs/provider-interactions.md']) {
    assert.ok(pkg.build.files.includes(name), name);
    const missing = fixture(t, { omitted:name });
    await assert.rejects(verifyPackage(missing.context), /manifest.*provider/i);
    const altered = fixture(t);
    writeFileSync(join(altered.app,name), 'modified provider helper');
    await assert.rejects(verifyPackage(altered.context), /Packaged source changed/);
  }
});

test('Grok help can be read before pairing without accessing a device or provider', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/install-grok.mjs', import.meta.url)), '--help'],
    { env: { ...process.env, AGENTSPACES_STATE:'', GROK_HOME:'' }, encoding:'utf8', timeout:10000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /AGENTSPACES_STATE/);
  assert.match(result.stdout, /Linux/);
});

test('native connector presentations match the application version', () => {
  const {version} = require('../package.json');
  for (const name of ['native-bootstrap-mcp', 'native-managed-entry', 'native', 'mcp', 'claude-channel']) {
    const text=readFileSync(new URL('../app/' + name + '.mjs', import.meta.url),'utf8');
    assert.ok(text.includes(version), name);
  }
});

test('recovery installer, adapter and guide are included and checked before any launch', async t => {
  for (const name of ['app/relay-recovery.mjs','scripts/start-relay.ps1','docs/native-quic.md']) {
    if (!name.startsWith('app/')) assert.ok(require('../package.json').build.files.includes(name),name);
    const missing = fixture(t,{ omitted:name });
    await assert.rejects(verifyPackage(missing.context),/manifest.*recovery/i);
    const changed = fixture(t);
    writeFileSync(join(changed.app,name),'altered');
    await assert.rejects(verifyPackage(changed.context),/Packaged source changed/);
  }
});
