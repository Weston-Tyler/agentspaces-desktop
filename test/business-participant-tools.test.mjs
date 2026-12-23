import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createNativeBootstrap } from '../app/native-bootstrap-mcp.mjs';
import { startClaudeChannel } from '../app/claude-channel.mjs';
import { routerText } from '../app/router-install.mjs';

const threadId='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000002';
const messageId='00000000-0000-4000-8000-000000000003',revision='a'.repeat(64);
const scopedToken='b'.repeat(64), draft={id,deliveryId:'example-draft-001',replyTo:messageId,text:'Reviewed summary'};
const actions={business_connections:'list',business_inbox:'inbox',business_read:'read',business_draft:'draft'};
class FixtureSocket extends EventEmitter { terminate() {} }

async function fixture(t,variant){
  const calls=[], client=new Client({name:'synthetic-business-client',version:'1'});
  t.after(()=>client.close());
  const reply=(path,body,authorization,method)=>{
    calls.push({path,body,authorization,method});
    return {kind:'UNTRUSTED_PEER_EVIDENCE',authority:'none',text:'<peer>'};
  };
  if(variant==='fixed-source'){
    const http=createServer(async(req,res)=>{
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify(reply(req.url,JSON.parse(Buffer.concat(chunks).toString()),req.headers.authorization,req.method)));
    });
    await new Promise(r=>http.listen(0,'127.0.0.1',r));
    t.after(()=>new Promise(r=>http.close(r)));
    await client.connect(new StdioClientTransport({command:process.execPath,args:[resolve('app/mcp.mjs')],
      env:{AGENTSPACES_URL:'http://127.0.0.1:'+http.address().port,AGENTSPACES_CONNECTOR_TOKEN:scopedToken}}));
  }else{
    const [clientTransport,serverTransport]=InMemoryTransport.createLinkedPair();
    if(variant==='native-bootstrap'){
      const root=await mkdtemp(join(await realpath(tmpdir()),'as-business-tools-'));
      t.after(()=>rm(root,{recursive:true,force:true}));
      const configPath=join(root,'device.json');
      await writeFile(configPath,JSON.stringify({schemaVersion:1,address:'http://127.0.0.1:45111',authority:'127.0.0.1:45111',token:'c'.repeat(64),host:'local',provider:'codex'}),{mode:0o600});
      const {server}=await createNativeBootstrap({configPath,requestImpl:async(config,path,body)=>{
        if(path==='/api/native/register'){
          assert.equal(body.nativeThreadId,threadId);
          return {participantConfig:{schema:1,token:scopedToken,nativeThreadId:threadId,sessionId:'codex@local:'+threadId,provider:'codex',host:'local'}};
        }
        return reply(path,body,'Bearer '+config.token,'POST');
      }});
      t.after(()=>server.close());await server.connect(serverTransport);
    }else{
      const channel=await startClaudeChannel({address:'http://127.0.0.1:45111',token:scopedToken,transport:serverTransport,WebSocketClass:FixtureSocket,
        fetchImpl:async(url,options)=>({ok:true,json:async()=>reply(new URL(url).pathname,JSON.parse(options.body),options.headers.Authorization,options.method)})});
      t.after(()=>channel.close());
    }
    await client.connect(clientTransport);
  }
  return {client,calls};
}

for(const variant of ['fixed-source','native-bootstrap','claude-channel']){
  test(variant+' exposes only bounded local Business reads and owner-reviewed summary drafts',async t=>{
    const {client,calls}=await fixture(t,variant);
    const tools=(await client.listTools()).tools.filter(tool=>tool.name.startsWith('business_'));
    assert.deepEqual(tools.map(tool=>tool.name).sort(),Object.keys(actions).sort());
    for(const tool of tools){
      assert.equal(tool.annotations.readOnlyHint,tool.name!=='business_draft');
      assert.equal(tool.annotations.openWorldHint,false);
      assert.equal(tool.inputSchema.additionalProperties,false);
      for(const field of ['action','token','provider','source','sessionId','classification','kind'])assert(!Object.hasOwn(tool.inputSchema.properties,field));
    }
    assert.equal(tools.find(tool=>tool.name==='business_draft').inputSchema.properties.text.maxLength,3000);
    const call=(name,args)=>client.callTool({name,arguments:args,_meta:{threadId}});
    for(const [name,args] of [['business_connections',{}],['business_inbox',{id,limit:20,offset:0,ifRevision:revision}],
      ['business_inbox',{id,offset:10000}],['business_read',{id,messageId}],['business_draft',draft]]){
      const result=await call(name,args);assert.equal(result.isError,undefined);
      assert.equal(JSON.parse(result.content[0].text).authority,'none');
      assert(!result.content[0].text.includes('<peer>'));assert(!result.content[0].text.includes(scopedToken));
      assert.deepEqual(calls.at(-1),{path:'/api/business/agent',body:{...args,action:actions[name]},authorization:'Bearer '+scopedToken,method:'POST'});
    }
    const before=calls.length;
    for(const [name,args] of [['business_connections',{id}],['business_inbox',{}],['business_inbox',{id:'foreign'}],
      ...[{limit:0},{limit:21},{offset:-1},{offset:10001},{offset:1,ifRevision:revision},{ifRevision:revision.toUpperCase()}].map(p=>['business_inbox',{id,...p}]),
      ['business_read',{id}],['business_read',{id,messageId:'anything'}],
      ...[{replyTo:'bad'},{text:' '},{text:'x'.repeat(3001)},{deliveryId:'x'.repeat(15)},{deliveryId:'x'.repeat(97)},{deliveryId:'*'.repeat(16)},
        {kind:'asset'},{classification:'SHARED'},{sessionId:'another'},{action:'release'}].map(p=>['business_draft',{...draft,...p}])]){
      assert.equal((await call(name,args)).isError,true,name);
    }
    if(variant==='native-bootstrap')assert.equal((await client.callTool({name:'business_connections',arguments:{}})).isError,true);
    assert.equal(calls.length,before,'no malformed, forged or unbound request reached the service');
  });
}

test('installed guide explains the local grant and internal review boundary',()=>{
  const guide=routerText();for(const name of Object.keys(actions))assert(guide.includes(name));
  assert.match(guide,/SUMMARY_ONLY/);assert.match(guide,/owner review/i);
});
