import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkspaceMap} from '../app/workspace-map.mjs';
import {COMPANION_SOURCE_HOST} from '../app/remote-host.mjs';

test('explicit participant setup survives a concurrent scan without enabling history discovery',async t=>{
 const root=mkdtempSync(join(tmpdir(),'as-inbox-catalog-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const host=COMPANION_SOURCE_HOST;
 const profile={id:'scope',account:'owner',hosts:[host],providers:['codex'],active:true,policy:'local-retrieval',indexFiles:false,exclusions:{},roots:{}};
 const engine={store:{root,data:{projects:{},grants:{}},audit(){}},catalog:[],cache:new Map(),tools:[],
   nativeFactory:()=>assert.fail('inbox providers do not expose transcript adapters')};
 const map=new WorkspaceMap(engine);map.index={schema:1,profile,nodes:[],edges:[],sessions:[]};
 engine.probe=async()=>{profile.providers.push('antigravity');};
 await map.scan(profile,{catalogOnly:true});
 assert.deepEqual(map.index.profile.providers,['codex','antigravity']);
 engine.tools=[{host,provider:'antigravity',adapterCompatible:true}];
 await map.scan(map.index.profile,{recentOnly:true,catalogOnly:true});
 assert.equal(map.index.errors.some(row=>row.provider==='antigravity'),false);
 await map.scan({...map.index.profile,providers:['codex']},{recentOnly:true,catalogOnly:true});
 assert.deepEqual(map.index.profile.providers,['codex']);
});
test('recent refresh observes one native metadata page without probing, models, file scans, scope changes or losing older rows',async()=>{
 const root=mkdtempSync(join(tmpdir(),'as-recent-lanes-'));let reads=0;
 try{
 const profile={id:'scope',account:'owner',hosts:['local'],providers:['codex'],active:true,policy:'local-retrieval',indexFiles:false,exclusions:{},roots:{}};
 const previous={id:'codex@local:prior',nativeThreadId:'prior',host:'local',provider:'codex',scopeId:'scope',account:'owner',cwd:root,status:'unknown',sourceVersion:'prior',title:'Older lane'};
 const engine={store:{root,data:{projects:{},grants:{}},audit(){}},catalog:[previous],cache:new Map(),tools:[{host:'local',provider:'codex',adapterCompatible:true}],clock:()=>Date.now(),probe:()=>{throw Error('No probe in quick refresh');},nativeFactory:()=>({open:async()=>{},close(){},discover:async()=>{reads++;return {sessions:[{nativeThreadId:'new',cwd:root,title:'New filter lane',sourceVersion:'1794070000',status:'unknown'}],nextCursor:'more-native-rows'};}})};
 const map=new WorkspaceMap(engine);map.index={schema:1,profile,nodes:[],edges:[],sessions:[previous],cursors:{full:'resume-full-inventory'},filesystemCursors:{local:null}};
 assert.equal(map.refreshRecent().status,'refreshing');assert.equal(map.refreshRecent().status,'refreshing');await map.recentRefreshPromise;
 assert.equal(reads,1);assert.equal(map.index.sessions.length,2);assert.ok(map.index.sessions.find(x=>x.title==='New filter lane'));assert.equal(map.index.cursors.full,'resume-full-inventory');assert.equal(map.refreshRecent().status,'observed');assert.equal(reads,1);assert.deepEqual(map.index.profile,profile);assert.deepEqual(engine.store.data.grants,{});
 }finally{rmSync(root,{recursive:true,force:true});}
});
