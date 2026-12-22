import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { protectStateDirectory } from '../app/state-security.mjs';

const installer = fileURLToPath(new URL('../scripts/install-antigravity-participant.mjs', import.meta.url));
const server = 'agentspaces-participant';
const platform = { skip: !['linux','win32'].includes(process.platform) };
const parse = path => JSON.parse(readFileSync(path));
function fixture(t) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "as-participant's setup-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const appDir = join(home, 'app'), state = join(home, 'private'), config = join(state, 'device.json');
  const dir = join(home, '.gemini', 'config'), mcp = join(dir, 'mcp_config.json'), hooks = join(dir, 'hooks.json');
  protectStateDirectory(state);
  const device = {
    schemaVersion: 1, provider: 'antigravity', host: 'local',
    token: randomBytes(32).toString('hex'), address: 'http://127.0.0.1:1', authority: '127.0.0.1:1',
    nativeExecutable: join(home,'agy'),
  };
  writeFileSync(config, JSON.stringify(device), { mode: 0o600 });
  writeFileSync(join(state, 'hook-key.pem'), generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  mkdirSync(appDir);
  writeFileSync(join(appDir, 'native-bootstrap-mcp.mjs'), 'throw Error("Do not start the connector")');
  writeFileSync(join(appDir, 'antigravity-hook.mjs'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.AGENTSPACES_HOST_CONFIG;
  const run = (...args) => {
    const result = spawnSync(process.execPath, [installer, '--config', config, '--app-dir', appDir, ...args],
      { env, encoding: 'utf8', timeout: 30000 });
    assert(![device.token, 'sample-review-secret', 'PRIVATE KEY'].some(text => (result.stdout + result.stderr).includes(text)));
    return result;
  };
  return { appDir, home, dir, state, hooks, mcp, device, config, run };
}

test('default preview does not create settings, explicit setup preserves review tools and other hooks', platform, t => {
  const f = fixture(t);
  const preview = f.run();
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).dryRun, true);
  assert(!existsSync(f.dir));
  mkdirSync(f.dir, { recursive: true });
  const reviews = { command: 'fake', env: { REVIEW_KEY: 'sample-review-secret' }, disabledTools: ['blocked'] };
  const other = { enabled: false, Stop: [{ command: 'do-nothing' }] };
  const prior = [JSON.stringify({ mcpServers: { 'agentspaces-reviews': reviews }, other: 42 }), JSON.stringify({ other })];
  writeFileSync(f.mcp, prior[0]); writeFileSync(f.hooks, prior[1]);
  const done = f.run('--install');
  assert.equal(done.status, 0, done.stderr);
  const installed = parse(f.mcp), group = parse(f.hooks)[server];
  assert.deepEqual(installed.mcpServers['agentspaces-reviews'], reviews);
  assert.equal(installed.other, 42);
  assert.deepEqual(parse(f.hooks).other, other);
  assert.deepEqual(installed.mcpServers[server], { command: process.execPath, args: [join(f.appDir,'native-bootstrap-mcp.mjs'), '--config', f.config] });
  const matcher = new RegExp(group.PreToolUse[0].matcher);
  for (const tool of ['call_mcp_tool','mcp_agentspaces-participant_ensure_native_connection','mcp_agentspaces_participant_message_agents']) assert(matcher.test(tool));
  for (const tool of ['run_command','mcp_agentspaces-reviews_return_handoff_answer','call_mcp_tool_other']) assert(!matcher.test(tool));
  const handler = group.PreToolUse[0].hooks[0];
  assert.deepEqual(Object.keys(handler).sort(), ['command','timeout','type']);
  const invoked = spawnSync(handler.command, { shell: true, encoding: 'utf8', timeout: 10000 });
  assert.equal(invoked.status, 0, invoked.stderr);
  assert.deepEqual(JSON.parse(invoked.stdout), ['--config', f.config]);
  const backups = readdirSync(f.state).filter(n => n.endsWith('.backup'));
  assert.deepEqual(backups.map(n => readFileSync(join(f.state,n),'utf8')).sort(), prior.sort());
  for (const path of [f.hooks, f.mcp, ...backups.map(n => join(f.state,n))]) {
    if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);
    assert(!readFileSync(path,'utf8').includes(f.device.token));
  }
  const stamp = statSync(f.hooks).mtimeMs;
  const retry = f.run('--install');
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(statSync(f.hooks).mtimeMs, stamp);
  assert.equal(readdirSync(f.state).filter(n => n.endsWith('.backup')).length, 2);
});

test('explicit eager loading affects three setup tools and grants no extra permissions', platform, t => {
  const f = fixture(t);
  const result = f.run('--install','--eager');
  assert.equal(result.status, 0, result.stderr);
  const entry = parse(f.mcp).mcpServers[server];
  assert.deepEqual(Object.keys(entry).sort(), ['args','command','tools']);
  assert.deepEqual(entry.tools, {
    ensure_native_connection:{eager:true}, register_native_source:{eager:true}, describe_agent_capabilities:{eager:true},
  });
});

test('a colliding hook, an invalid document or a different provider refuses both writes', platform, t => {
  const f = fixture(t);
  mkdirSync(f.dir, { recursive:true });
  const conflict = JSON.stringify({ [server]: { enabled:false, PreToolUse:[] } });
  for (const text of [conflict, 'null', '{broken']) {
    writeFileSync(f.hooks, text);
    assert.equal(f.run('--install').status, 1);
    assert(!existsSync(f.mcp));
    assert.equal(readFileSync(f.hooks,'utf8'), text);
  }
  writeFileSync(f.hooks, '{}');
  writeFileSync(f.config, JSON.stringify({ ...f.device, provider:'claude' }));
  assert.equal(f.run('--install').status, 1);
  assert(!existsSync(f.mcp));
  assert.equal(readFileSync(f.hooks,'utf8'), '{}');
});

test('a linked configuration directory is never followed', platform, t => {
  const f = fixture(t), target = join(f.home, 'other');
  mkdirSync(target); mkdirSync(join(f.home,'.gemini'));
  symlinkSync(target, f.dir, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(f.run('--install').status, 1);
  assert.deepEqual(readdirSync(target), []);
});

test('inbox delivery is explicit and does not replace an existing hook or disabled server', platform, t => {
  const f = fixture(t);
  const initial = f.run('--install');
  assert.equal(initial.status, 0, initial.stderr);
  const original = parse(f.hooks)[server];
  assert(!Object.hasOwn(original, 'PreInvocation'));
  const before = readFileSync(f.mcp, 'utf8');
  const disabled = parse(f.mcp);
  disabled.mcpServers[server].disabled = true;
  writeFileSync(f.mcp, JSON.stringify(disabled));
  assert.equal(f.run('--install', '--inbox').status, 1);
  assert.deepEqual(parse(f.hooks)[server], original);
  assert.deepEqual(parse(f.mcp), disabled);
  writeFileSync(f.mcp, before);
  const enabled = f.run('--install','--inbox');
  assert.equal(enabled.status, 0, enabled.stderr);
  const group = parse(f.hooks)[server];
  assert.deepEqual(group.PreInvocation, [{...original.PreToolUse[0].hooks[0],timeout:10}]);
  assert.equal(group.PreToolUse[0].hooks[0].timeout,process.platform==='win32'?25:10);
  assert.deepEqual(group.PreToolUse, original.PreToolUse);
  assert.equal(readFileSync(f.mcp, 'utf8'), before);
  assert.equal(f.run('--install').status, 0);
  assert.deepEqual(parse(f.hooks)[server], group);
  assert.equal(f.run('--install', '--no-inbox').status, 0);
  assert.deepEqual(parse(f.hooks)[server], original);
});

test('unqualified hosts are refused before reading operator files', { skip: !platform.skip }, () => {
  const result = spawnSync(process.execPath, [installer, '--install'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Linux and Windows/);
});

test('an explicit update only replaces known launchers and retains inbox and tool preferences', platform, t=>{
  const f=fixture(t);
  assert.equal(f.run('--install','--inbox','--eager').status,0);
  const next=join(f.home,'new-version');
  mkdirSync(next);
  for(const file of ['native-bootstrap-mcp.mjs','antigravity-hook.mjs']) writeFileSync(join(next,file),'// fixture');
  const update=(old,...options)=>spawnSync(process.execPath,[installer,'--config',f.config,'--app-dir',next,'--previous-app-dir',old,...options],
    {env:{...process.env,HOME:f.home,USERPROFILE:f.home},encoding:'utf8',timeout:30000});
  const initial=readFileSync(f.hooks,'utf8');
  assert.equal(update(next,'--install').status,1);
  assert.equal(update(f.appDir).status,0);
  assert.equal(readFileSync(f.hooks,'utf8'),initial);
  assert.equal(update(f.appDir,'--install').status,0);
  assert.equal(parse(f.mcp).mcpServers[server].args[0],join(next,'native-bootstrap-mcp.mjs'));
  assert.ok(parse(f.mcp).mcpServers[server].tools.ensure_native_connection.eager);
  assert.ok(parse(f.hooks)[server].PreInvocation[0].command.includes('new-version'));
  const altered=parse(f.hooks);
  altered[server].PreToolUse[0].hooks[0].command='owner customization';
  writeFileSync(f.hooks,JSON.stringify(altered));
  assert.equal(update(next,'--install').status,1);
  assert.deepEqual(parse(f.hooks),altered);
});

test('direct room tools survive an update without changing permission rules', platform, t=>{
  const f=fixture(t);
  assert.equal(f.run('--eager','--install').status,0);
  const upgraded=f.run('--room-tools','--install');
  assert.equal(upgraded.status,0,upgraded.stderr);
  const installed=parse(f.mcp).mcpServers[server];
  assert.deepEqual(Object.keys(installed).sort(),['args','command','tools']);
  const names=['ensure_native_connection','register_native_source','describe_agent_capabilities',
    'discover_group_discussions','discover_joinable_discussions','join_group_discussion',
    'create_group_discussion','read_native_inbox','read_group_discussion',
    'contribute_to_discussion','message_agent_thread'];
  assert.deepEqual(installed.tools,Object.fromEntries(names.map(n=>[n,{eager:true}])));
  assert.equal(JSON.parse(f.run('--install').stdout).status,'current');
  assert.equal(f.run('--room-tools','--no-eager').status,1);
  assert.equal(f.run('--no-eager','--install').status,0);
  assert.ok(!parse(f.mcp).mcpServers[server].tools);
});
