import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createNativeBootstrap} from '../app/native-bootstrap-mcp.mjs';

const threadId='00000000-0000-4000-8000-000000000001', peer='00000000-0000-4000-8000-000000000002';
const sessionId='antigravity@local:'+peer, deliveryId='fixture-schedule-001';
const message={text:'Check the timing.',nativeTurnId:'unreported',deliveryId,destination:'main'};
const discussionId='00000000-0000-4000-8000-000000000003';
const roomErrors = new Map([
  ['peer_discussion_ambiguous',/discussionId/],
  ['peer_discussion_requires_contribution',/contribute_to_discussion/],
  ['peer_discussion_no_longer_eligible',/discover_group_discussions/],
]);
const notBefore='2027-02-12T23:45:00Z';

async function fixture(t,native) {
  const client = new Client({name:'test-coordination',version:'1'});
  const calls=[];
  const reply=(path,body)=>{calls.push({path,body});return {ok:true};};
  if (native) {
    const root=mkdtempSync(join(realpathSync(tmpdir()),'as-coordination-mcp-'));
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    const configPath=join(root,'device.json');
    writeFileSync(configPath,JSON.stringify({schemaVersion:1,address:'http://127.0.0.1:45111',
      authority:'127.0.0.1:45111',token:'a'.repeat(64),provider:'codex',host:'local'}),{mode:0o600});
    const {server}=await createNativeBootstrap({configPath,requestImpl:async(config,path,body)=>{
      if(path==='/api/native/register')return {participantConfig:{nativeThreadId:threadId,sessionId:'codex@local:'+threadId,
        token:'b'.repeat(64),host:'local',provider:'codex'}};
      assert.equal(config.token,'b'.repeat(64));
      if(body.sessionId==='hidden')throw Object.assign(new Error('private diagnostic'),{code:'wake_budget_unavailable'});
      if(body.deliveryId==='too-far-ahead')throw Object.assign(new Error('private diagnostic'),{code:'peer_schedule_time_invalid'});
      if(body.deliveryId==='result-unknown')throw Object.assign(new Error('private diagnostic'),{code:'scoped_transport_timeout'});
      if(roomErrors.has(body.title))throw Object.assign(new Error('private diagnostic'),{code:body.title});
      return reply(path,body);
    }});
    const [clientTransport,serverTransport]=InMemoryTransport.createLinkedPair();
    t.after(()=>server.close());
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  } else {
    const http=createServer(async(req,res)=>{
      const chunks=[];
      for await(const chunk of req)chunks.push(chunk);
      assert.equal(req.headers.authorization,'Bearer fixture-participant');
      res.setHeader('Content-Type','application/json');
      const body=JSON.parse(Buffer.concat(chunks).toString());
      if(roomErrors.has(body.title)) {
        res.writeHead(400);
        return res.end(JSON.stringify({code:body.title,error:'private diagnostic'}));
      }
      res.end(JSON.stringify(reply(req.url,body)));
    });
    await new Promise(done=>http.listen(0,'127.0.0.1',done));
    t.after(()=>new Promise(done=>http.close(done)));
    await client.connect(new StdioClientTransport({command:process.execPath,args:[resolve('app/mcp.mjs')],
      env:{AGENTSPACES_URL:'http://127.0.0.1:'+http.address().port,AGENTSPACES_CONNECTOR_TOKEN:'fixture-participant'}}));
  }
  t.after(()=>client.close());
  const tools=(await client.listTools()).tools;
  const call=(name,args)=>client.callTool({name,arguments:args,_meta:{threadId}});
  return {calls,call,tool:name=>tools.find(t=>t.name===name)};
}

for(const native of [false,true])test((native?'native':'fixed')+' MCP validates scheduled sends, budgets and lane metadata before forwarding',async t=>{
  const {tool,call,calls}=await fixture(t,native);
  for(const [name,readOnly] of [['read_wake_budget',true],['manage_scheduled_message',false],['change_lane_profile',false]]) {
    assert.equal(tool(name)?.annotations.readOnlyHint,readOnly,name);
    assert.equal(tool(name).inputSchema.additionalProperties,false);
  }
  assert.equal(tool('message_agent_thread').inputSchema.properties.notBefore.type,'string');
  assert.match(tool('message_agent_thread').description,/willStartTurn/);
  for(const name of ['message_agents','contribute_to_discussion']) {
    assert.equal(tool(name).inputSchema.properties.notBefore,undefined);
    assert.equal(tool(name).inputSchema.additionalProperties,false);
  }
  for(const [name,path,body] of [
    ['read_wake_budget','/api/agent/wake-budget',{}],
    ['read_wake_budget','/api/agent/wake-budget',{sessionId}],
    ['change_lane_profile','/api/lanes/profile',{title:'Dispatch',branch:'fix/clock',topics:['timing'],head:'87AAAA4'}],
    ['change_lane_profile','/api/lanes/profile',{title:null,branch:null,topics:[],head:null}],
    ['message_agent_thread','/api/agent/message',{...message,sessionId,notBefore}],
    ['message_agent_thread','/api/agent/message',{...message,nativeThreadId:peer,notBefore:'2027-02-12T23:45:00.100Z'}],
    ['manage_scheduled_message','/api/agent/scheduled',{deliveryId}],
    ['manage_scheduled_message','/api/agent/scheduled',{deliveryId,cancel:true}],
    ['message_agents','/api/agent/broadcast',{...message,sessionIds:[sessionId]}],
    ['contribute_to_discussion','/api/discussions/contribute',{...message,id:peer}],
  ]) {
    assert.ok(!(await call(name,body)).isError,name);
    assert.deepEqual(calls.pop(),{path,body});
  }
  for(const [name,body] of [
    ['read_wake_budget',{sessionId:'  '}],['read_wake_budget',{dailyLimit:1}],
    ['manage_scheduled_message',{deliveryId,cancel:1}],['manage_scheduled_message',{deliveryId,cancel:true,sessionId}],
    ['change_lane_profile',{}],['change_lane_profile',{sessionId,title:'forged'}],
    ['change_lane_profile',{topics:Array(13).fill('a')}],['change_lane_profile',{head:'invalid'}],
    ['change_lane_profile',{title:'line\nbreak'}],['change_lane_profile',{branch:'  '}],
    ['message_agent_thread',{...message,sessionId,notBefore,destination:'side'}],
    ['message_agent_thread',{...message,sessionId,notBefore,destination:undefined}],
    ['message_agent_thread',{...message,sessionId,notBefore:'2027-02-31T12:00:00Z'}],
    ['message_agent_thread',{...message,sessionId,notBefore:'2027-02-12T12:00:00'}],
    ['message_agent_thread',{...message,sessionId,notBefor:notBefore}],
    ['message_agents',{...message,sessionIds:[sessionId],notBefore}],
    ['contribute_to_discussion',{...message,id:peer,notBefore}],
  ]) {
    assert.equal((await call(name,body)).isError,true,name);
    assert.deepEqual(calls,[],'Invalid arguments must never become an immediate send');
  }
  if(native) {
    const hidden=await call('read_wake_budget',{sessionId:'hidden'});
    assert.match(hidden.content[0].text,/list_agent_lanes/);
    assert.doesNotMatch(hidden.content[0].text,/private diagnostic/);
    const late=await call('message_agent_thread',{...message,sessionId,notBefore,deliveryId:'too-far-ahead'});
    assert.equal(late.isError,true);
    assert.match(late.content[0].text,/seven days/);
    const uncertain=await call('manage_scheduled_message',{deliveryId:'result-unknown',cancel:true});
    assert.match(uncertain.content[0].text,/manage_scheduled_message/);
    assert.doesNotMatch(uncertain.content[0].text,/private diagnostic/);
  }
});

for(const native of [false,true])test((native?'native':'fixed')+' MCP preserves direct room selectors, validates them before sending and explains room conflicts',async t=>{
  const {tool,call,calls}=await fixture(t,native);
  const name='message_agent_thread';
  assert.equal(tool(name).inputSchema.properties.discussionId?.format,'uuid');
  assert.match(tool(name).description,/discussionId/);
  assert.match(tool(name).description,/exact title/i);
  for (const body of [
    {...message,sessionId,discussionId},
    {...message,nativeThreadId:peer,discussionId,title:'Original pair',notBefore},
    {...message,sessionId,title:'Original pair'},
  ]) {
    assert.ok(!(await call(name,body)).isError);
    assert.deepEqual(calls.pop(),{path:'/api/agent/message',body});
  }
  for (const fields of [{discussionId:null},{discussionId:'room'},{discussionId:''},{id:discussionId},{title:'   '}]) {
    assert.equal((await call(name,{...message,sessionId,...fields})).isError,true);
    assert.deepEqual(calls,[]);
  }
  for(const [title,hint] of roomErrors) {
    const denied=await call(name,{...message,sessionId,title});
    assert.equal(denied.isError,true);
    assert.match(denied.content[0].text,new RegExp(title));
    assert.match(denied.content[0].text,hint);
    assert.doesNotMatch(denied.content[0].text,/private diagnostic/);
  }
});
