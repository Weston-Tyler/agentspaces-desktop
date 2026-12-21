import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {loadOrCreateIdentity} from '../app/agentspaces-node.mjs';
import {FabricAdapter,TYPES} from '../app/fabric.mjs';
import {initializeRelay,openRelay} from '../app/local-relay.mjs';

test('private loopback relay retains pinned membership and founding across restart without Java', {timeout:18000},async t=>{
 const root=mkdtempSync(join(tmpdir(),'as-relay-'));
 const relay=join(root,'hub');
 const clients=['a','b','other'].map(name=>new FabricAdapter({stateRoot:join(root,name)}));
 const ids=clients.map(c=>loadOrCreateIdentity(join(c.stateRoot,'fabric-keys')).peerId);
 let server;
 t.after(()=>{clients.forEach(c=>c.close());server?.close();rmSync(root,{recursive:true,force:true})});
 await assert.rejects(openRelay(relay),/initialize/);
 initializeRelay(relay,ids.slice(0,2));
 assert.throws(()=>initializeRelay(relay,ids),/exist/);
 let before;
 for(let attempt=0;attempt<2;attempt++){
   server=await openRelay(relay);
   const config=server.connection;
   assert.equal(config.host,'127.0.0.1');
   if (before) assert.deepEqual([config.groupId,config.seedPeerId],[before.groupId,before.seedPeerId]);
   before=config;
   await assert.rejects(clients[0].connect({...config,seedPeerId:ids[1]}));
   await Promise.all(clients.map(c=>c.connect(config).catch(e=>{if(c!==clients[2])throw e})));
   const until=async fn=>{for(let i=0;i<80;i++){if(fn())return;await wait(40)}assert.fail('Timed out waiting for signed relay traffic')};
   await until(()=>server.members().length===2);
   assert.deepEqual(server.members().sort(),ids.slice(0,2).sort());
   const space='desktop-fixture-context';
   const entry=clients[0].write(space,TYPES.finding,{fixture:true,attempt},'test-owner');
   await until(()=>clients[1].read(space,TYPES.finding).some(r=>r.entryId===entry));
   clients.forEach(c=>c.close());server.close();server=null;
 }
 const file=join(relay,'group.json'),founding=readFileSync(file);
 writeFileSync(file,'{}');
 await assert.rejects(openRelay(relay),/invalid/i);
 writeFileSync(file,founding);
 rmSync(join(relay,'keys','peer.key'));
 await assert.rejects(openRelay(relay),/missing/i);
 assert.deepEqual(readFileSync(file),founding);
});
