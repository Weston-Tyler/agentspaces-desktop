import test from 'node:test';
import assert from 'node:assert/strict';
import { qualifiedNativeVersion, nativeCompatibility, nativeAdapterCompatible, nativeReadAdapterCompatible, observedVersion, reviewedLoginVersion, codexDaemonCapabilities } from '../app/native-versions.mjs';

test('exact version comparison keeps reviewed releases separate from unknown prereleases', () => {
  assert.equal(qualifiedNativeVersion('remote', 'codex', 'codex-cli 0.162.0'), true);
  assert.equal(qualifiedNativeVersion('remote', 'codex', 'codex-cli 0.162.0-unreviewed'), false);
  assert.equal(qualifiedNativeVersion('remote', 'codex', 'codex-cli 0.161.0'), true);
  assert.equal(reviewedLoginVersion('codex','codex-cli 0.173.0-unreviewed'),false);
  assert.equal(reviewedLoginVersion('codex','codex-cli 0.173.0'),true);
  assert.equal(reviewedLoginVersion('claude','2.1.316 (Claude Code)'),true);
  assert.equal(reviewedLoginVersion('claude','2.1.316-rc1'),false);
  assert.equal(observedVersion('codex/0.161.0 (Linux)'), '0.161.0');
});

test('a compatible native update is admitted by contract without relabeling its version as reviewed', async () => {
  const value = await nativeCompatibility('remote', 'codex', 'codex-cli 0.999.0', { protocolCheck: async () => ({ compatible: true, status: 'protocol-compatible', contractHash: 'synthetic' }) });
  assert.equal(value.versionMatches, false); assert.equal(value.protocolCompatible, true); assert.equal(nativeAdapterCompatible(value), true);
});

test('breaking contracts refuse even a familiar version while an unavailable check only falls back to reviewed versions', async () => {
  const incompatible = await nativeCompatibility('remote', 'codex', 'codex-cli 0.162.0', { protocolCheck: async () => ({ compatible: false, status: 'protocol-incompatible' }) });
  assert.equal(incompatible.versionMatches, true); assert.equal(nativeAdapterCompatible(incompatible), false);
  const options = { protocolCheck: async () => ({ compatible: false, status: 'protocol-probe-unavailable' }) };
  assert.equal(nativeAdapterCompatible(await nativeCompatibility('remote', 'codex', '0.162.0', options)), true);
  assert.equal(nativeAdapterCompatible(await nativeCompatibility('remote', 'codex', '0.999.0', options)), false);
});

test('Claude metadata uses its read SDK interface independently of native execution release qualification',async()=>{
 const verdict=await nativeCompatibility('remote','claude','Claude Code 2.999.0');const tool={provider:'claude',installed:true,...verdict};
 assert.equal(tool.versionMatches,false);assert.equal(nativeAdapterCompatible(tool),false);assert.equal(nativeReadAdapterCompatible(tool),true);
 assert.equal(nativeReadAdapterCompatible({...tool,installed:false}),false);assert.equal(nativeReadAdapterCompatible({...tool,readAdapterCompatible:false}),false);
 const broken={provider:'codex',installed:true,...await nativeCompatibility('remote','codex','0.999.0',{protocolCheck:async()=>({compatible:false,status:'protocol-incompatible'})})};
 assert.equal(nativeReadAdapterCompatible(broken),false);assert.equal(nativeAdapterCompatible(broken),false);
});


test('an unfamiliar daemon uses its own verified contract across a CLI upgrade', async () => {
  const tool = {version:'codex-cli 0.167.0',adapterCompatible:true,protocol:{steering:{compatible:true},sideChat:{compatible:true}}};
  let calls=0;
  const protocolCheck=async(host,options)=>{
    calls++;
    assert.equal(host,'remote');
    assert.equal(options.runningDaemon,true);
    return {version:options.version,compatible:false,loadedQueue:options.version==='0.901.0',sideChat:{compatible:false}};
  };
  assert.deepEqual(await codexDaemonCapabilities('remote',tool,'agent/0.901.0',{protocolCheck}),{
    version:'0.901.0',cliVersion:'0.167.0',source:'running-daemon-contract',queue:true,coldResume:false,steering:false,sideChat:false,
  });
  for(const daemon of ['agent/0.901.0-unknown',undefined]){
    const caps=await codexDaemonCapabilities('remote',tool,daemon,{protocolCheck});
    assert.equal(caps.queue,false);assert.equal(caps.steering,false);assert.equal(caps.sideChat,false);
  }
  assert.equal((await codexDaemonCapabilities('remote',tool,'agent/0.167.0',{protocolCheck})).source,'matching-cli');
  assert.equal((await codexDaemonCapabilities('remote',{version:'0.166.0',protocol:{compatible:false}},'agent/0.166.0',{protocolCheck})).queue,false);
  assert.equal(calls,2);
});

test('native adapter canary rejects stale, malformed or absent contracts without losing MCP access', async () => {
  for (const protocolCheck of [
    async () => ({ version:'0.700.0',compatible:true,loadedQueue:true,steering:{compatible:true} }),
    async () => ({ compatible:'true',status:'protocol-compatible' }),
    async () => { throw Error('private probe failure'); },
    async () => null,
  ]) {
    const observed=await nativeCompatibility('local','codex','0.900.0',{protocolCheck});
    assert.equal(nativeAdapterCompatible(observed),false);
    assert.equal(observed.fallback,'mcp-only');
    assert.ok(!JSON.stringify(observed).includes('private probe'));
    const caps=await codexDaemonCapabilities('local',{version:'0.800.0'},'codex/0.900.0',{protocolCheck});
    assert.equal(caps.queue || caps.steering || caps.sideChat || caps.coldResume,false);
  }
  assert.equal(nativeAdapterCompatible({installed:false,versionMatches:true}),false);
  assert.equal(nativeAdapterCompatible({adapterCompatible:'true',versionMatches:true}),false);
  const stale={version:'0.900.0',adapterCompatible:true,protocol:{version:'0.899.0',compatible:true,loadedQueue:true}};
  assert.equal((await codexDaemonCapabilities('local',stale,'codex/0.900.0',{protocolCheck:async()=>null})).queue,false);
});
