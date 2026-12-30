import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshManagedStartup } from '../app/router-startup.mjs';

const primary = { liveDiscovery: true, port: 43127 };
const attached = { attached: true };

test('the production companion and attached Desktop refresh only their own managed guide', () => {
  for (const mode of [primary, attached]) {
    let calls = 0;
    const result = refreshManagedStartup(mode, {
      env: { AGENTSPACES_DESKTOP_RUNTIME: 'synthetic-runtime' },
      refresh(...args) {
        calls++;
        assert.deepEqual(args, [], 'an attached service cannot supply a local target or contents');
        return { status: 'updated' };
      },
    });
    assert.equal(calls, 1);
    assert.equal(result.status, 'updated');
  }
});

test('fixtures, isolated pilots, preflight and test runs never inspect the user guide', () => {
  let calls = 0;
  const refresh = () => { calls++; return { status: 'updated' }; };
  for (const overrides of [
    { port: 0 }, { allowDemo: true }, { provided: true }, { fixture: true },
    { liveDiscovery: false }, { port: 0, liveDiscovery: false, provided: true },
  ]) {
    refreshManagedStartup({ ...primary, ...overrides }, { env: {}, refresh });
  }
  for (const key of ['NODE_TEST_CONTEXT', 'AGENTSPACES_QA_SCREENSHOT', 'AGENTSPACES_CLIENT_CHECK', 'AGENTSPACES_DESKTOP_STATE']) {
    for (const mode of [primary, attached]) {
      refreshManagedStartup(mode, { env: { [key]: 'isolated' }, refresh });
    }
  }
  assert.equal(calls, 0);
});

test('a declined refresh never blocks startup or records private errors', () => {
  for (const refresh of [
    () => ({ status: 'preserved', reason: 'private file details' }),
    () => { throw Error('private file details'); },
  ]) {
    const warnings = [];
    const result = refreshManagedStartup(primary, { env: {}, refresh, warn: message => warnings.push(message) });
    assert.deepEqual(result, { status: 'preserved' });
    assert.equal(warnings.length, 1);
    assert.doesNotMatch(JSON.stringify(warnings), /private file details/);
  }
});

test('current and absent guides are silent at startup', () => {
  for (const status of ['not-installed', 'current']) {
    const result = refreshManagedStartup(attached, {
      env: {}, refresh: () => ({ status }), warn: () => assert.fail('no warning expected'),
    });
    assert.deepEqual(result, { status });
  }
});

test('only live companion startup runs local relay maintenance, independently of the guide', () => {
  let calls = 0;
  const options = {env:{}, recover:()=>{calls++;}, refresh:()=>({status:'preserved'}), warn:()=>{}};
  for (const mode of [attached,primary]) {
    refreshManagedStartup(mode,options);
    refreshManagedStartup(mode,{...options,env:{AGENTSPACES_DESKTOP_STATE:'isolated'}});
  }
  refreshManagedStartup({...primary,port:0},options);
  refreshManagedStartup({...primary,provided:true},options);
  assert.equal(calls,2);
});
