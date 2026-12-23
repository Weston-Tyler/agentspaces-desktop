import test from 'node:test';
import assert from 'node:assert/strict';
import {connectionOverview} from '../app/connection-overview.mjs';
import {readSurface,networkSurface} from '../ui/space-surface.js';
test('coverage counts all permitted sources, live grants, stale devices and excludes blocked history',()=>{
 const catalog=Array.from({length:213},(_,n)=>({id:String(n),provider:'codex',title:'Selected '+n,host:'a',
   account:'owner',scopeId:'project',project:'example',nativeThreadId:'test-'+n}));
 const identity=n=>({...catalog[n],sessionId:String(n)});
 const e={catalog,workspace:{sessionAllowed:s=>s.id!=='6'},permissions:s=>({enrolled:true,share:s.id!=='5',retrieve:true,content:s.id!=='7'}),
   nativeWakeReadiness:()=>({status:'native-route-available',transportConnected:false}),
   store:{data:{connectors:{ok:identity(2),wrong:{...identity(4),account:'other'},moved:identity(8)},
     nativeSourceBindings:[{identity:identity(2),connectorKey:'ok'},{identity:identity(3),connectorKey:'not-current'},
       {identity:identity(4),connectorKey:'wrong'},{identity:{...identity(8),host:'b'},connectorKey:'moved'}]}}};
 const x=connectionOverview(e,{});assert.equal(x.total,210);assert.equal(x.registered,1);assert.equal(x.items.length,20);
 assert.equal(connectionOverview(e,{query:'Selected 212'}).items[0].id,'212');
 assert.equal(connectionOverview(e,{offset:200}).items.length,10);
 assert.equal(connectionOverview(e,{filter:'registered'}).items.length,1);
 assert.throws(()=>connectionOverview(e,{offset:-1}));
});
test('text-only surface round trip and active, cyclic or deceptive payload rejection',()=>{
 const data=networkSurface({total:7,registered:5});
 assert.match(readSurface(data).join(' '),/7/);
 const bad=change=>{const x=structuredClone(data);change(x[1].updateComponents.components);assert.throws(()=>readSurface(x))};
 bad(c=>c[0].children.push('root'));bad(c=>c[1].url='https://fake.test');bad(c=>c[1].component='Button');
 bad(c=>c[1].text='Trick\u202e');bad(c=>c.push({...c[1]}));bad(c=>c[1].text={path:'/secret'});
});
test('directory separates pending first use, older connectors, stale registrations and missing setup without waking a thread',()=>{
 const catalog=Array.from({length:7},(_,n)=>({id:'s'+n,nativeThreadId:'id'+n,account:'owner',scopeId:'scope',project:'project',
   host:'host',provider:n===2?'claude':'codex',title:'Thread',updatedAt:n===5?'invalid':'2026-07-01T00:00:00Z'}));
 const identity=n=>({...catalog[n],sessionId:'s'+n});
 const devices={one:{role:'native-registration-only',host:'host',provider:'codex',scopeId:'scope',account:'owner'},
   old:{role:'native-registration-only',host:'host',provider:'claude',scopeId:'different',account:'owner'}};
 const store={data:{connectors:{first:identity(0),legacy:identity(1),wrong:{...identity(5),account:'other'}},nativeRegistrationDevices:devices,
   nativeSourceBindings:{ready:{connectorKey:'first',identity:identity(0)},stale:{connectorKey:'gone',identity:identity(3)}}}};
 const seen=[],engine={catalog,store,workspace:{index:{recentMetadataObservedAt:'2026-07-02T00:00:00Z',stale:true},sessionAllowed:()=>true},
   permissions:s=>({share:s.id!=='s6',enrolled:true,content:true,retrieve:true}),nativeWakeReadiness:id=>{seen.push(id);return {status:'native-route-available',transportConnected:false};}};
 const view=connectionOverview(engine);
 assert.deepEqual(view.items.map(x=>x.registration),['registered','connector-only','setup-required','needs-reverification','awaiting-native-use','awaiting-native-use']);
 assert.deepEqual(seen,['s0']);assert.deepEqual(view.registrationCounts,{registered:1,'connector-only':1,'setup-required':1,'needs-reverification':1,'awaiting-native-use':2});
 assert.equal(view.items[5].lastActivity,null);assert.equal(view.items[0].lastActivity,'2026-07-01T00:00:00.000Z');
 assert.equal(view.catalogStale,true);assert.equal(view.catalogObservedAt,'2026-07-02T00:00:00.000Z');
 assert.equal(connectionOverview(engine,{filter:'setup'}).items.length,5);
 assert.equal(connectionOverview(engine,{filter:'setup-required'}).items[0].provider,'claude');
 delete devices.one;assert.equal(connectionOverview(engine).registrationCounts['setup-required'],3);
});
test('read-only route check is exact, authorized, no bulk activation, revalidates after I/O',async()=>{
 const {inspectConnection}=await import('../app/connection-overview.mjs');
 const s={id:'visible',provider:'codex',host:'local',nativeThreadId:'one',scopeId:'scope',account:'a',project:'p'};
 const data={nativeSourceBindings:[{identity:{...s,sessionId:s.id},connectorKey:'current'}],connectors:{current:{...s,sessionId:s.id}}};
 let permitted=true,checks=0;
 const engine={catalog:[s],workspace:{sessionAllowed:()=>true},permissions:()=>({content:true,share:permitted,enrolled:true,retrieve:true}),store:{data}};
 const inspect=async id=>{checks++;assert.equal(id,s.id);return {state:'busy',reason:'No wake'}};
 await assert.rejects(inspectConnection(engine,{id:'other'},inspect));assert.equal(checks,0);
 assert.equal((await inspectConnection(engine,{id:s.id},inspect)).state,'busy');
 await assert.rejects(inspectConnection(engine,{id:s.id},async id=>{permitted=false;return inspect(id)}));
 await assert.rejects(inspectConnection(engine,{id:s.id},inspect));assert.equal(checks,2);
});

test('Connections shows the difference between an inbox, an armed listener and an unchecked route',async()=>{
 const {threadDeliveryLabel}=await import('../ui/ecosystem.js');
 const registered={registered:true,connected:false};
 assert.equal(threadDeliveryLabel({...registered,route:'native-inbox-pull',provider:'antigravity'}),'Inbox only');
 assert.equal(threadDeliveryLabel({...registered,route:'native-inbox-pull',provider:'grok'}),'Inbox · optional monitor');
 assert.equal(threadDeliveryLabel({...registered,route:'native-hook-armed',connected:true}),'Listening for messages');
 assert.equal(threadDeliveryLabel({...registered,route:'waiting-for-native-hook'}),'Waiting for next turn');
 assert.equal(threadDeliveryLabel({...registered,route:'native-route-available'}),'Check delivery');
 assert.equal(threadDeliveryLabel({...registered,route:'unverified'}),'Check delivery');
 assert.equal(threadDeliveryLabel({registration:'setup-required',connected:true}),'Needs setup');
});
