import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createNativeBootstrap } from '../app/native-bootstrap-mcp.mjs';

function fixture(t, device) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'setup-helper-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'device.json');
  writeFileSync(path, JSON.stringify({ address: 'http://127.0.0.1:1', ...device }), { mode: 0o600 });
  return path;
}

test('the offline help request is short, safe to copy and covers both connection types', () => {
  const guide = readFileSync(new URL('../ui/setup-guide.txt', import.meta.url), 'utf8');
  assert.ok(guide.length < 1800);
  for (const expected of ['ensure_native_connection', 'agentspaces_connection_status', 'Antigravity', 'Gemini', 'Connections', 'wake', 'passwords']) {
    assert.ok(guide.includes(expected), expected);
  }
  assert.doesNotMatch(guide, /https?:\/\/|\/home\/|[a-f\d]{64}/i);
});

for (const provider of ['codex', 'antigravity']) {
  test(provider + ' advertises setup help without registering or sending a message', async t => {
    const configPath = fixture(t, { schemaVersion: 1, host: 'fixture', provider, authority: '127.0.0.1:1', token: 'a'.repeat(64) });
    let requests = 0;
    const { server } = await createNativeBootstrap({ configPath, requestImpl: async () => { requests++; } });
    const [local, remote] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'setup-test', version: '1' });
    t.after(async () => { await client.close(); await server.close(); });
    await server.connect(local);
    await client.connect(remote);
    const help = client.getInstructions();
    assert.match(help, /setup/i);
    assert.match(help, /ensure_native_connection/);
    assert.match(help, /wake/i);
    if (provider === 'antigravity') assert.match(help, /idle/i);
    assert.equal(requests, 0);
  });
}

test('an agent paired only for reviews gets setup help within its existing three tools', async t => {
  const path = fixture(t, { token: 'agreview_' + 'b'.repeat(64) });
  const client = new Client({ name: 'setup-test', version: '1' });
  const script = fileURLToPath(new URL('../scripts/antigravity-mcp.mjs', import.meta.url));
  const transport = new StdioClientTransport({ command: process.execPath, args: [script, path], stderr: 'pipe' });
  t.after(() => client.close());
  await client.connect(transport);
  assert.match(client.getInstructions(), /agentspaces_connection_status/);
  assert.doesNotMatch(client.getInstructions(), /ensure_native_connection|register_native_source/);
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name),
    ['agentspaces_connection_status', 'list_shared_handoffs', 'return_handoff_answer']);
});
