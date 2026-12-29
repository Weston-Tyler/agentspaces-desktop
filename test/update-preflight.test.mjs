import { createHash } from 'node:crypto';
import { Engine } from '../app/engine.mjs';
import { cbor } from '@agentspaces/client';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../app/store.mjs';
import { candidateFingerprint, preflightUpdate } from '../app/update-preflight.mjs';
test('staged candidate boots a private state copy without touching live settings or runtime', async t => {
  const root=mkdtempSync(join(tmpdir(),'as-update-state-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const store=new Store(root);
  store.data.askReceipts={historical:{dispatchCounted:true,status:'completed'}};
  store.save();writeFileSync(join(root,'runtime.json'),'{"sentinel":"live-runtime"}');
  const before=readFileSync(store.path,'utf8');
  const proof=await preflightUpdate({stateRoot:root});
  assert.equal(proof.passed,true);assert.match(proof.candidate,/^[a-f0-9]{64}$/);assert.equal(proof.modelCalls,0);
  assert.equal(readFileSync(store.path,'utf8'),before);assert.equal(readFileSync(join(root,'runtime.json'),'utf8'),'{"sentinel":"live-runtime"}');
});
test('incompatible schema and unrelated state files fail before live service changes', async t => {
  const root=mkdtempSync(join(tmpdir(),'as-update-invalid-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,'settings.json'),'{"schema":999}');
  await assert.rejects(preflightUpdate({stateRoot:root}),/schema/);
  writeFileSync(join(root,'diagnostic.log'),'unrelated');
  await assert.rejects(preflightUpdate({stateRoot:root}),/unrelated files/);
  assert.equal(readFileSync(join(root,'settings.json'),'utf8'),'{"schema":999}');
});

test('private-copy preflight verifies work claims and receipts and refuses silently dropped claims',async t=>{
 const root=mkdtempSync(join(tmpdir(),'as-update-claims-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const engine=new Engine(new Store(root),{diagnostics:()=>({})});t.after(()=>engine.workBoard.close());
 engine.store.save();
 engine.workspace.index={profile:{id:'fixture-scope',account:'fixture',active:true,policy:'local-retrieval'}};
 const item=await engine.workBoard.mutate({action:'create',deliveryId:'preflight-create-001',title:'Fixture',brief:'Synthetic migration',repository:'https://example.invalid/repo',base:'a'.repeat(40),allowedFiles:'src/'},null);
 await engine.workBoard.mutate({action:'claim',entryId:item.entryId,deliveryId:'preflight-claim-001'},null);
 const before=readFileSync(engine.workBoard.path),proof=await preflightUpdate({stateRoot:root});
 assert.deepEqual(proof.workReplica,{present:true,entries:1,claims:1,revocations:0,receipts:2});
 assert.deepEqual(readFileSync(engine.workBoard.path),before);
 const corrupt=cbor.loads(before);corrupt.replica.claims[item.entryId].claim.holder='forged/worker';
 writeFileSync(engine.workBoard.path,cbor.dumps(corrupt));
 await assert.rejects(preflightUpdate({stateRoot:root}),/preflight_replica_claim_not_retained/);
 assert.deepEqual(readFileSync(engine.workBoard.path),Buffer.from(cbor.dumps(corrupt)));
});

const helperName=process.platform==='win32'?'device-quic.exe':'device-quic';
function candidate(t){
 const dir=mkdtempSync(join(tmpdir(),'as-candidate-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const root=join(dir,'app');
 for(const path of ['app','scripts','ui'])mkdirSync(join(root,path),{recursive:true});
 writeFileSync(join(root,'package.json'),'{}');
 return {root,dir};
}

test('source preflight fingerprints Go sources and the optional helper without executing it', t=>{
 const {root,dir}=candidate(t);
 writeFileSync(join(root,'package-lock.json'),'{}');
 const before=candidateFingerprint(root);
 const module=join(root,'transport','device-quic'),runtime=join(root,'build','runtime');
 mkdirSync(module,{recursive:true});mkdirSync(runtime,{recursive:true});
 const main=join(module,'main.go'),helper=join(runtime,helperName),marker=join(dir,'executed');
 writeFileSync(main,'package main');
 const source=candidateFingerprint(root);
 assert.notEqual(before,source);
 writeFileSync(main,'package main\nfunc main() {}');
 const changed=candidateFingerprint(root);
 assert.notEqual(source,changed);
 writeFileSync(helper,'#!/bin/sh\ntouch "'+marker+'"\n',{mode:0o700});
 const built=candidateFingerprint(root);
 assert.notEqual(changed,built);
 writeFileSync(helper,'updated binary');
 assert.notEqual(built,candidateFingerprint(root));
 assert.equal(existsSync(marker),false);
 rmSync(helper);
 assert.equal(candidateFingerprint(root),changed);
 const outside=join(dir,'outside');mkdirSync(outside);
 rmSync(module,{recursive:true});
 symlinkSync(outside,module,process.platform==='win32'?'junction':'dir');
 assert.throws(()=>candidateFingerprint(root),/preflight_linked/);
});

test('packaged preflight checks the helper protocol and notices and binds final installed bytes', t=>{
 const {root,dir}=candidate(t);
 const runtime=join(dir,'runtime'),bin=join(runtime,helperName),licenses=join(runtime,'DEVICE-QUIC-LICENSES.txt');
 mkdirSync(runtime);
 const manifest=join(runtime,'build-manifest.json'),protocol='agentspaces-device-quic/1';
 const hash=data=>createHash('sha256').update(data).digest('hex');
 const file='sample helper '+protocol, notices='Synthetic license';
 const info={protocol,binarySHA256:hash(file),licensesSHA256:hash(notices)};
 const save=deviceQuic=>writeFileSync(manifest,JSON.stringify({schema:1,platform:process.platform,architecture:process.arch,deviceQuic}));
 save();
 assert.doesNotThrow(()=>candidateFingerprint(root),'older versions lack a bundled helper');
 writeFileSync(join(root,'app','device-quic.mjs'),'synthetic adapter');
 assert.throws(()=>candidateFingerprint(root),/preflight_quic/);
 save(info);
 assert.throws(()=>candidateFingerprint(root),/preflight_quic/);
 writeFileSync(bin,file,{mode:0o755});
 assert.throws(()=>candidateFingerprint(root),/preflight_quic/);
 writeFileSync(licenses,notices);
 const before=candidateFingerprint(root);
 save({...info,protocol:'agentspaces-device-quic/0'});
 assert.throws(()=>candidateFingerprint(root),/preflight_quic/);
 const oldBinary='sample helper agentspaces-device-quic/0';
 writeFileSync(bin,oldBinary);
 save({...info,binarySHA256:hash(oldBinary)});
 assert.throws(()=>candidateFingerprint(root),/preflight_quic/);
 writeFileSync(bin,file);
 save(info);
 writeFileSync(licenses,'stale notices');
 assert.throws(()=>candidateFingerprint(root),/preflight_quic/);
 writeFileSync(licenses,notices);
 writeFileSync(bin,file+' signature');
 if(process.platform==='linux')assert.throws(()=>candidateFingerprint(root),/preflight_quic/);
 else assert.notEqual(candidateFingerprint(root),before,'signing changes the bytes of final binaries');
 linkSync(bin,join(dir,'linked'));
 assert.throws(()=>candidateFingerprint(root),/preflight_linked/);
});
