import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { recoverManagedRelay } from '../app/relay-recovery.mjs';

function installation(t) {
  const home = mkdtempSync(join(tmpdir(), 'relay recovery '));
  t.after(() => rmSync(home, {recursive:true, force:true}));
  const root = join(home, 'resources', 'app');
  const env = { LOCALAPPDATA:home, SystemRoot:join(home, 'Windows') };
  const file = 'scripts/start-relay.ps1';
  const source = join(root,file);
  const privateLauncher = join(home, 'AgentSpacesFabric','native-relay','start-relay.ps1');
  const manifest = join(root,'../runtime/build-manifest.json');
  for (const path of [source, privateLauncher, manifest]) mkdirSync(dirname(path), {recursive:true});
  writeFileSync(source, 'trusted package');
  const hash = createHash('sha256').update('trusted package').digest('hex');
  writeFileSync(manifest, JSON.stringify({platform:'win32',sourceFiles:{[file]:hash}}));
  const calls = [], warnings = [];
  const exec = async (...args) => { calls.push(args); return {stdout:'relay-recovery: repaired\r\n'}; };
  const options = {platform:'win32', env, root, exec, warn:message=>warnings.push(message)};
  return { options, privateLauncher, source, calls, warnings };
}

test('only packaged Windows startup with an existing launcher checks the schedule', async t => {
  const {options,privateLauncher,source,calls} = installation(t);
  assert.equal(await recoverManagedRelay(options),'skipped');
  writeFileSync(privateLauncher,'never run the private copy as an installer');
  for (const override of [{platform:'linux'}, {env:{}}, {root:dirname(options.root)}])
    assert.equal(await recoverManagedRelay({...options,...override}),'skipped');
  assert.equal(calls.length,0);
  assert.equal(await recoverManagedRelay(options),'repaired');
  assert.equal(calls.length,1);
  const [program, args, settings] = calls[0];
  assert.equal(program,join(options.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'));
  assert.deepEqual(args,['-NoLogo','-NoProfile','-NonInteractive','-File',source,'-InstallRecovery']);
  assert.equal(settings.windowsHide,true);
  assert.equal(settings.shell,false);
});

test('altered or denied recovery fails privately and never launches an unverified installer', async t => {
  const {options,privateLauncher,source,calls,warnings} = installation(t);
  writeFileSync(privateLauncher,'existing');
  assert.equal(await recoverManagedRelay({...options,exec:async()=>{throw Error('sensitive paths');}}),'failed');
  writeFileSync(source,'altered');
  assert.equal(await recoverManagedRelay(options),'failed');
  assert.equal(calls.length,0);
  assert.equal(warnings.length,2);
  assert.doesNotMatch(warnings.join(' '),/sensitive|existing|altered|relay recovery /);
});
