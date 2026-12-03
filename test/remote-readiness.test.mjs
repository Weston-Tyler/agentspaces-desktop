import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRemoteReadiness } from '../app/remote-readiness.mjs';
test('remote check is confined to the configured alias and returns no addresses or credentials',async()=>{
 const calls=[];const out=await checkRemoteReadiness(async(cmd,args)=>{calls.push([cmd,args]);return cmd==='tailscale'?'100.64.0.1':'v24.0.0';});
 assert.equal(out.sshNode,'ready');assert.equal(out.tailscale,'local-address-present');assert.equal(calls[1][1].at(-1),'node --version');
 assert.ok(calls[1][1].includes('StrictHostKeyChecking=yes'));assert.doesNotMatch(JSON.stringify(out),/100\.64/);
});
test('SSH can work without Tailscale and failures never claim a missing model',async()=>{
 const run=async(cmd)=>{if(cmd==='tailscale')throw Error();return 'unrelated output';};
 assert.deepEqual(await checkRemoteReadiness(run),{tailscale:'unconfirmed',sshNode:'unexpected-node-response'});
 const result=await checkRemoteReadiness(async()=>{throw Object.assign(Error('private debug text'),{code:255});});
 assert.equal(result.sshNode,'ssh-unavailable');assert.ok(!JSON.stringify(result).includes('private'));
});
test('known SSH failures have actionable labels and raw stderr never leaves the probe',async()=>{
 for(const [stderr,state] of [['Could not resolve hostname private.example','name-unresolved'],['Host key verification failed.','host-key-unverified'],['Permission denied (publickey).','ssh-auth-denied']]){
   const result=await checkRemoteReadiness(async()=>{throw Object.assign(Error('failed'),{code:255,stderr});});
   assert.equal(result.sshNode,state);assert.ok(!JSON.stringify(result).includes('private.example'));
 }
});
