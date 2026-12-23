import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { execFileSync } from 'node:child_process';
import { addNativeToolPaths } from '../app/native-tool-path.mjs';
import { nativePathPrelude } from '../app/native-execution.mjs';

test('Finder and Linux desktop launches append installed tools without overriding a preferred binary', t => {
  const home = mkdtempSync(join(tmpdir(), 'as-gui-tools-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const local = join(home, '.local', 'bin');
  mkdirSync(local, { recursive: true });
  for (const [platform, brew, other] of [
    ['darwin', '/opt/homebrew/bin', '/home/linuxbrew/.linuxbrew/bin'],
    ['linux', '/home/linuxbrew/.linuxbrew/bin', '/opt/homebrew/bin'],
  ]) {
    const inherited = ['/preferred/bin', '/usr/local/bin'].join(delimiter);
    const environment = { PATH: inherited };
    const stat = path => ({isDirectory: () => [local, brew, other, '/usr/local/bin'].includes(path)});
    const run = () => addNativeToolPaths({platform, home, environment, stat});
    const added = run();
    assert.ok(added.includes(local));
    assert.ok(added.includes(brew));
    assert.ok(!added.includes(other));
    assert.deepEqual(environment.PATH.split(delimiter), ['/preferred/bin', '/usr/local/bin', ...added]);
    const once = environment.PATH;
    assert.deepEqual(run(), []);
    assert.equal(environment.PATH, once);
  }
});

test('unsupported, absent or file-like tool folders never create a PATH entry', t => {
  const home = mkdtempSync(join(tmpdir(), 'as-missing-tools-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.local'));
  writeFileSync(join(home, '.local', 'bin'), 'ordinary file');
  const environment = {};
  assert.deepEqual(addNativeToolPaths({platform:'unqualified', home, environment}), []);
  for (const platform of ['darwin', 'linux']) {
    const paths = addNativeToolPaths({platform, home, environment});
    assert.ok(!paths.includes(join(home, '.local', 'bin')));
    assert.ok(!paths.includes(''));
    assert.ok(!paths.includes('.'));
    assert.ok(!environment.PATH?.startsWith(delimiter));
    assert.ok(!environment.PATH?.endsWith(delimiter));
  }
});

test('the serialized native launcher keeps its imports self-contained and never sources a shell profile', {
  skip: !['linux','darwin'].includes(process.platform)
}, t => {
  const home = mkdtempSync(join(tmpdir(), 'as-gui-path-'));
  t.after(() => rmSync(home, {recursive: true, force: true}));
  const local = join(home, '.local', 'bin');
  mkdirSync(local, {recursive:true});
  writeFileSync(join(home, '.profile'), 'export PATH=/from/profile');
  const paths = execFileSync(process.execPath, ['--input-type=module', '-e', nativePathPrelude + 'console.log(process.env.PATH)'],
    {encoding:'utf8', env:{ HOME:home, PATH:'/preferred/bin' }}).trim().split(delimiter);
  assert.equal(paths[0], '/preferred/bin');
  assert.ok(paths.includes(local));
  assert.ok(!paths.includes('/from/profile'));
});

test('a relative or multi-entry home never adds a working directory to the search path', () => {
  for (const home of ['.', 'relative', '/invalid' + delimiter + 'relative']) {
    const environment = {PATH:'/preferred/bin'};
    const stat = path => ({isDirectory:() => path.includes('.local')});
    assert.deepEqual(addNativeToolPaths({platform:'linux',home,environment,stat}), []);
    assert.equal(environment.PATH, '/preferred/bin');
  }
});

test('Windows rechecks keep selected app paths first and add newly installed tools only once', t => {
  const home = mkdtempSync(join(tmpdir(), 'as-windows-tools-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const local = join(home, '.local', 'bin');
  const npm = join(home, 'AppData', 'Roaming', 'npm');
  const codex = join(home, 'AppData', 'Local', 'OpenAI', 'Codex', 'bin', 'current');
  mkdirSync(local, {recursive:true});
  mkdirSync(join(home, 'AppData', 'Roaming'), {recursive:true});
  writeFileSync(npm, 'ordinary file');
  const environment = {Path:['existing-bin', local.toUpperCase() + '/'].join(delimiter)};
  const refresh = () => addNativeToolPaths({platform:'win32', home, environment});
  refresh();
  assert.deepEqual(environment.PATH.split(delimiter), [local, 'existing-bin']);
  mkdirSync(codex, {recursive:true});
  writeFileSync(join(codex, 'codex.exe'), 'synthetic only');
  refresh();
  const expected = [codex, local, 'existing-bin'].join(delimiter);
  assert.equal(environment.PATH, expected);
  for (let i = 0; i < 5; i++) refresh();
  assert.equal(environment.PATH, expected);
});
