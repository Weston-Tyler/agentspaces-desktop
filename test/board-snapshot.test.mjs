import test from 'node:test';import assert from 'node:assert/strict';
import {cbor} from '@agentspaces/client';
import {encodeBoardSnapshot} from '../app/board-snapshot.mjs';
test('large board arrays and receipt maps round-trip with unchanged wire bytes',()=>{
 const item={id:'entry',fields:{index:19,value:new Uint8Array([7,8])}};
 const rows=Array.from({length:24000},()=>item),value={version:1,receipts:{},replica:{rows}};
 const persisted=encodeBoardSnapshot(value);const restored=cbor.loads(persisted);assert.equal(restored.replica.rows.length,rows.length);
 assert.deepEqual(cbor.dumps(restored.replica.rows.at(-1)),cbor.dumps(item));
 for(const n of [0,23,24,255,256,2000]){const sample={rows:rows.slice(0,n)};assert.deepEqual(Buffer.from(encodeBoardSnapshot(sample)),Buffer.from(cbor.dumps(sample)));}
 const map=Object.fromEntries(rows.map((x,i)=>['key'+i,x]));assert.equal(Object.keys(cbor.loads(encodeBoardSnapshot(map))).length,rows.length);
});
