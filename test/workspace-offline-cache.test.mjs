import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {WorkspaceMap} from '../app/workspace-map.mjs';
test('offline or partial discovery retains dated metadata, but never old activity or withdrawn scope',async()=>{
 const root=mkdtempSync(join(tmpdir(),'as-offline-cache-'));
 try {
 const source={id:'claude@local:11111111-1111-4111-8111-111111111111',nativeThreadId:'11111111-1111-4111-8111-111111111111',host:'local',provider:'claude',account:'owner',scopeId:'scope-offline',cwd:join(root,'project'),title:'Prior discovery',sourceVersion:'prior-revision',status:'busy'};
 const profile={id:'scope-offline',hosts:['local'],providers:['claude'],account:'owner',active:true,policy:'local-retrieval',indexFiles:false,roots:{},exclusions:{}};
 const engine={store:{root,data:{projects:{},grants:{[source.id]:{share:false}}},audit(){}},cache:new Map(),catalog:[],tools:[],probe:async()=>{}};
 const map=new WorkspaceMap(engine);map.index={schema:1,profile,nodes:[],edges:[],sessions:[source]};
 await map.scan(profile,{catalogOnly:true});
 assert.equal(map.index.sessions.length,1);assert.equal(map.index.sessions[0].id,source.id);assert.equal(map.index.sessions[0].status,'unknown');assert.equal(map.index.sessions[0].metadataStale,true);assert.equal(map.index.stale,true);assert.equal(engine.store.data.grants[source.id].share,false);
 await map.scan({...profile,exclusions:{local:[source.cwd]}},{catalogOnly:true});
 assert.equal(map.index.sessions.length,0);
 }finally{rmSync(root,{recursive:true,force:true});}
});
