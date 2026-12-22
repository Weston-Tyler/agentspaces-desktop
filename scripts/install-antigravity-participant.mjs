// Owner-run, local only. Antigravity App, CLI and IDE share the same global
// MCP and hook files. Do not change workspace trust or alter any review client.
// https://antigravity.google/docs/mcp/ and https://antigravity.google/docs/hooks/
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { assertPrivateAntigravityPaths } from '../app/antigravity-hook.mjs';
import { assertUnlinkedParents } from '../app/native-connections.mjs';
import { readDeviceConfig } from '../app/native-session-hook.mjs';
import { protectStateDirectory } from '../app/state-security.mjs';

const usage = [
  'node scripts/install-antigravity-participant.mjs --config ABSOLUTE/device.json [--app-dir ABSOLUTE/app] [--inbox] [--eager] [--install]',
  'Preview only unless --install is supplied. Requires a private Antigravity participant device and its hook key.',
  'Adds a separate local MCP server and PreToolUse hook. --eager preloads three connection tools.',
  '--inbox adds a PreInvocation check on native turns. Use --no-inbox or --no-eager to undo either preference.',
  'No existing chat is started or restarted. This does not test a live conversation.',
].join('\n');
const name = 'agentspaces-participant';
const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
const fail = message => { throw Object.assign(Error(message), { safe: true }); };
const win = process.platform === 'win32';
const privateWrite = { flag: 'wx', mode: 0o600 };

function hookCommand(args) {
  // The documented handler is a shell command, unlike the MCP argv array.
  if (args.some(value => /[\x00-\x1f\x7f]/.test(value))) fail('Unsupported control character in a launch path.');
  if (win) {
    // Avoid cmd stripping the outer quotes around a path containing spaces.
    if (args.some(value => /["%!^&|<>]/.test(value))) fail('Choose a Windows path without shell metacharacters.');
    return 'cmd.exe /d /c call ' + args.map(value => '"' + value + '"').join(' ');
  }
  return args.map(value => "'" + value.replaceAll("'", "'\\''") + "'").join(' ');
}

function snapshot(path) {
  assertUnlinkedParents(dirname(path));
  let stat;
  try { stat = lstatSync(path); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024 ||
      (!win && (stat.uid !== process.getuid() || (stat.mode & 0o022)))) {
    fail('Settings must be regular, owner-controlled files under 1 MiB. Linked files are refused.');
  }
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const current = fstatSync(fd);
    if (stat.dev !== current.dev || stat.ino !== current.ino || stat.nlink !== current.nlink || stat.size !== current.size)
      fail('Settings changed during setup. Preview again.');
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

function plan(dir, file, base, extra, choice, nested = false) {
  const path = join(dir, file), before = snapshot(path);
  const raw = before === null ? '{}' : new TextDecoder('utf-8', { fatal: true }).decode(before);
  const doc = JSON.parse(raw);
  if (!record(doc)) fail('Expected a settings object. Existing files were preserved.');
  if (nested && !Object.hasOwn(doc, 'mcpServers')) doc.mcpServers = {};
  const scope = nested ? doc.mcpServers : doc;
  if (!record(scope)) fail('Expected an MCP servers object. Existing files were preserved.');
  const withExtra = { ...base, ...extra };
  const desired = choice ? withExtra : base;
  if (Object.hasOwn(scope, name)) {
    // A rerun can toggle only an explicitly selected option on the exact
    // generated entry. Preserve disabled servers and local customizations.
    if (!isDeepStrictEqual(scope[name], base) && !isDeepStrictEqual(scope[name], withExtra))
      fail('An existing agentspaces-participant entry differs. Review it before installing.');
    if (choice === undefined || isDeepStrictEqual(scope[name], desired)) return null;
  }
  scope[name] = desired;
  return { file, path, before, after: Buffer.from(JSON.stringify(doc, null, 2) + '\n') };
}

function install(changes, dir, state) {
  assertUnlinkedParents(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertUnlinkedParents(dir);
  const temp = mkdtempSync(join(dir, '.agentspaces-'));
  const written = [];
  try {
    // Stage on the destination filesystem with private permissions, including
    // inherited Windows ACLs. Keep exact originals only in private device state.
    protectStateDirectory(temp);
    for (const { file, before, after } of changes) {
      if (before) writeFileSync(join(state, file + '.' + randomUUID() + '.backup'), before, privateWrite);
      writeFileSync(join(temp, file), after, privateWrite);
    }
    for (const row of changes) {
      const { file, path, before } = row;
      if (!isDeepStrictEqual(snapshot(path), before)) fail('Settings changed during setup. Preview again.');
      renameSync(join(temp, file), path);
      written.push(row);
    }
    assertPrivateAntigravityPaths(changes.map(row => row.path));
  } catch (error) {
    // Never roll back over a concurrent user edit.
    for (const { file, path, before, after } of written.reverse()) {
      if (!snapshot(path)?.equals(after)) continue;
      if (before === null) rmSync(path);
      else {
        writeFileSync(join(temp, file), before, privateWrite);
        renameSync(join(temp, file), path);
      }
    }
    throw error;
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

async function main() {
  const { values } = parseArgs({ allowNegative: true, options: {
    config: { type:'string' }, 'app-dir': { type:'string' }, help: { type:'boolean' },
    eager: { type:'boolean' }, inbox: { type:'boolean' }, install: { type:'boolean' },
  } });
  if (values.help) { console.log(usage); return; }
  if (!win && process.platform !== 'linux') fail('Native Antigravity participant setup currently supports Linux and Windows.');
  const app = values['app-dir'] ?? fileURLToPath(new URL('../app/', import.meta.url));
  if (!values.config || !isAbsolute(values.config) || basename(values.config) !== 'device.json' || !isAbsolute(app))
    fail(usage);
  const config = resolve(values.config), state = dirname(config), key = join(state, 'hook-key.pem');
  assertPrivateAntigravityPaths([state, config, key]);
  const device = await readDeviceConfig(config);
  if (device.provider !== 'antigravity' || !device.nativeExecutable || !lstatSync(key).isFile())
    fail('Use the device issued for Antigravity on this computer.');
  const entry = join(app, 'native-bootstrap-mcp.mjs'), hook = join(app, 'antigravity-hook.mjs');
  assertUnlinkedParents(app);
  if (!lstatSync(entry).isFile() || !lstatSync(hook).isFile()) fail('Use a complete local application directory.');
  const participant = { command: process.execPath, args: [entry, '--config', config] };
  const tools = {
    ensure_native_connection: { eager:true }, register_native_source: { eager:true }, describe_agent_capabilities: { eager:true },
  };
  const group = { PreToolUse: [{
    matcher: '^(call_mcp_tool|mcp_agentspaces[-_]participant_[a-zA-Z0-9_]+)$',
    hooks: [{ type: 'command', command: hookCommand([process.execPath, hook, '--config', config]), timeout: 10 }],
  }] };
  const dir = join(homedir(), '.gemini', 'config');
  // Always validate both documents before editing either one. Install the hook first.
  const changes = [
    plan(dir, 'hooks.json', group, { PreInvocation: group.PreToolUse[0].hooks }, values.inbox),
    plan(dir, 'mcp_config.json', participant, { tools }, values.eager, true),
  ].filter(Boolean);
  if (changes.length && values.install) install(changes, dir, state);
  console.log(JSON.stringify({
    dryRun: !values.install, server: name, files: changes.map(row => row.file),
    status: !changes.length ? 'current' : values.install ? 'installed' : 'available',
    nativeSessionsRestarted: false, liveConnectionVerified: false,
  }));
}

main().catch(error => {
  console.error(error?.safe ? error.message : 'Setup incomplete. Check the private device, hook key, application directory and Antigravity settings.');
  process.exitCode = 1;
});
