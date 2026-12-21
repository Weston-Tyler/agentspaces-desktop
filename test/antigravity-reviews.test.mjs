import test from 'node:test';import assert from 'node:assert/strict';
import {issue,targets,exchange,device} from '../app/antigravity-reviews.mjs';
test('device can only see explicit handoffs in its current profile',async()=>{
 const e={store:{data:{},save(){}},workspace:{index:{profile:{active:true,id:'test',account:'owner'}}},clock:()=>0};
 const t=issue(e,'test');assert.equal(targets(e).length,1);assert.ok(device(e,t));assert.deepEqual(await exchange(e,t,'list',{}),{reviews:[]});
 assert.equal((await exchange(e,t,'status',{})).threadRegistered,false);
 await assert.rejects(exchange(e,'bad','list',{}));await assert.rejects(exchange(e,t,'admin',{}));
 e.workspace.index.profile.id='other';assert.equal(device(e,t),null);
});
