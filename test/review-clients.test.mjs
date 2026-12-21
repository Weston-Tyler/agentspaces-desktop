import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,realpath,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Engine} from '../app/engine.mjs';
import {Store} from '../app/store.mjs';
import {FabricAdapter} from '../app/fabric.mjs';
import {startServer} from '../app/server.mjs';
import {workstreamBrief} from '../app/coordinator.mjs';
import {handoff} from '../ui/review-handoff.js';
import {reviewAction,reviewView} from '../app/handoff-return.mjs';
import * as reviews from '../app/antigravity-reviews.mjs';

const run=promisify(execFile);
const fixture=()=>({store:{data:{},save(){}},workspace:{index:{profile:{active:true,id:'a',account:'owner'}}},clock:()=>1});
test('profile, client type and exact pairing are enforced without changing legacy Antigravity devices',async()=>{
 const e=fixture(),legacy=reviews.issue(e,'First'),gemini=reviews.issue(e,'Second','gemini');
 delete e.store.data.antigravityReviews.devices[reviews.device(e,legacy)].client;
 assert.deepEqual(reviews.targets(e).map(d=>d.client),['antigravity','gemini']);
 assert.equal((await reviews.exchange(e,legacy,'status',{})).clientName,'Antigravity');
 const status=await reviews.exchange(e,gemini,'status',{});
 assert.equal(status.client,'gemini');assert.equal(status.wake,false);assert.equal(status.threadRegistered,false);
 assert.throws(()=>reviews.issue(e,'Bad','__proto__'));assert.throws(()=>reviews.issue(e,'Bad','unknown'));
 assert.throws(()=>reviews.issue(e,'Bad\nlabel','mcp'));
 const key=reviews.device(e,gemini);e.workspace.index.profile.id='b';
 assert.equal(reviews.device(e,gemini),null);assert.throws(()=>reviews.revoke(e,key));
 e.workspace.index.profile.id='a';reviews.revoke(e,key);assert.equal(reviews.device(e,gemini),null);assert.ok(reviews.device(e,legacy));
});

async function mcp(config,requests){
 const proc=spawn(config.command,config.args,{windowsHide:true,stdio:['pipe','pipe','pipe']});
 let output='',err='';proc.stdout.on('data',chunk=>output+=chunk);proc.stderr.on('data',chunk=>err+=chunk);
 const exit=new Promise((res,rej)=>{proc.once('close',res);proc.once('error',rej);});
 const list=[{method:'initialize',params:{protocolVersion:'2025-06-18'}},...requests];
 proc.stdin.end(list.map((msg,id)=>JSON.stringify({...msg,id,jsonrpc:'2.0'})).join('\n')+'\n');
 assert.equal(await exit,0,err);assert.doesNotMatch(output,/agreview_[0-9a-f]{64}/);
 return output.trim().split('\n').map(line=>JSON.parse(line).result).slice(1);
}

test('opt-in pairing on an isolated companion returns only the selected brief, accepts one answer and revokes without waking a thread',async t=>{
 const home=await realpath(await mkdtemp(join(tmpdir(),'review-pair-'))),root=join(home,'state');
 const e=new Engine(new Store(root),new FabricAdapter({stateRoot:root}));
 e.workspace.index={profile:{active:true,id:'a',account:'owner',policy:'local-retrieval',hosts:[],providers:[]}};
 const app=await startServer({root,port:0,engine:e,backgroundNative:false,desktopDiscovery:false});
 t.after(async()=>{await app.close();await rm(home,{recursive:true,force:true});});
 const cli=(...args)=>run(process.execPath,['scripts/pair-review-client.mjs','--client','gemini','--state',root,...args],
   {env:{...process.env,HOME:home,USERPROFILE:home},windowsHide:true});
 const pair=await cli('--label','Review desk');assert.ok(!pair.stdout.includes(app.admin));assert.doesNotMatch(pair.stdout,/agreview_/);
 const [config]=Object.values(JSON.parse(pair.stdout).mcpServers);assert.deepEqual(JSON.parse((await cli()).stdout),JSON.parse(pair.stdout));
 const [device]=reviews.targets(e);assert.equal(device.client,'gemini');assert.equal(reviews.targets(e).length,1);
 const file=config.args.at(-1),privateDevice=JSON.parse(await readFile(file,'utf8'));
 if(process.platform!=='win32')assert.equal((await stat(file)).mode&0o777,0o600);
 assert.ok(!JSON.stringify(privateDevice).includes(app.admin));
 const call=(name,args={})=>({method:'tools/call',params:{name,arguments:args}}),read=r=>JSON.parse(r.content[0].text);
 const [tools,status,empty]=await mcp(config,[{method:'tools/list'},call('agentspaces_connection_status'),call('list_shared_handoffs')]);
 assert.equal(tools.tools.length,3);assert.equal(read(status).client,'gemini');assert.deepEqual(read(empty),{reviews:[]});
 const b=e.workBoard,{entryId:workId}=await b.mutate({action:'create',title:'Pair test',repository:'Example',brief:'A shared brief',allowedFiles:'docs',base:'ref',deliveryId:'pair-review-create'},null);
 const base={workId,scope:{repositories:['Example']}},draft={question:'Is the brief clear?',include:['brief']};
 await reviewAction(b,'track',{...base,draft,expected:handoff(workstreamBrief(b,null,{entryId:workId}),draft)});
 const request=()=>reviewView(b,base).requests[0];
 reviews.changeShare(e,{...base,requestId:request().id,deviceId:device.id,confirm:true});
 const [shared]=await mcp(config,[call('list_shared_handoffs')]),[card]=read(shared).reviews;
 assert.equal(card.evidenceBoundary.kind,'UNTRUSTED_PEER_EVIDENCE');assert.equal(card.evidenceBoundary.source.id,card.id);
 assert.match(card.handoff,/Is the brief clear/);assert.equal(card.answered,false);
 const reply={id:card.id,answer:'Yes'};
 const [spoof,ok,retry,changed,latest]=await mcp(config,[call('return_handoff_answer',{...reply,client:'claude'}),
   call('return_handoff_answer',reply),call('return_handoff_answer',reply),call('return_handoff_answer',{...reply,answer:'Different'}),call('list_shared_handoffs')]);
 assert.equal(spoof.isError,true);assert.equal(ok.isError,undefined);assert.equal(retry.isError,undefined);
 assert.equal(changed.isError,true);assert.equal(read(latest).reviews[0].answered,true);
 assert.equal(request().replies.length,1);assert.equal(request().replies[0].source,device.clientName);assert.match(request().replies[0].origin,/unverified/);
 const other=reviews.issue(e,'Other','cursor');reviews.changeShare(e,{...base,requestId:request().id,deviceId:reviews.device(e,other),confirm:true});
 const [otherCard]=(await reviews.exchange(e,other,'list',{})).reviews;assert.equal(otherCard.answered,false);
 await reviews.exchange(e,other,'reply',{id:otherCard.id,answer:'Another answer'});assert.equal(request().replies.length,2);
 await cli('--unpair');assert.equal(reviews.device(e,privateDevice.token),null);assert.equal(reviews.targets(e).length,1);
 await assert.rejects(stat(file),{code:'ENOENT'});assert.equal(Object.keys(e.store.data.antigravityReviews.shares).length,1);
});
