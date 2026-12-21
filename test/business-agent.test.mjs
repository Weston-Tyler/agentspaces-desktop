import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,realpath,readFile,stat,chmod,symlink,mkdir} from 'node:fs/promises';
import {Readable,Writable} from 'node:stream';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {openBusinessAgent,pairBusinessAgent,serveBusinessAgent} from '../scripts/business-agent.mjs';

const origin='https://pilot.example.test:8443',code='once_'+ 'a'.repeat(64),token='test_'+ 'b'.repeat(64);
async function setup(t) {
  const directory=await realpath(await mkdtemp(join(tmpdir(),'business-agent-')));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const spaceId=randomUUID(),agentId=randomUUID(),company='Studio',otherCompany='Partner',title='Design review';
  const message={id:randomUUID(),state:'released',text:'A published sample',agent:false,company:otherCompany,at:Date.now()};
  const messages=[message,{...message,id:randomUUID(),state:'pending',company,text:'Our draft'},
    {...message,id:randomUUID(),state:'declined',text:'Their private draft'}];
  const calls=[];
  const draft={id:randomUUID(),state:'pending'};
  const inbox={id:spaceId,company,title,otherCompany,purpose:'Test the review flow',messages};
  const fetchImpl=async(url,opts)=>{
    const headers=new Headers(opts.headers);
    assert.equal(url,origin+'/business-api');assert.equal(opts.method,'POST');assert.equal(opts.redirect,'error');
    assert.equal(headers.get('X-AgentSpaces-Business'),'1');
    const body=JSON.parse(opts.body);calls.push(body);
    if(body.action==='exchange'){
      assert.equal(headers.get('Authorization'),null);assert.equal(body.code,code);assert.match(body.verifier,/^[A-Za-z0-9+/]{122}==$/);assert.deepEqual(Object.keys(body),['action','code','verifier']);
      return Response.json({spaceId,agentId,company,title,token});
    }
    assert.equal(headers.get('Authorization'),'Bearer '+token);
    if(body.action==='inbox')return Response.json(inbox);
    assert.equal(body.action,'draft');
    return Response.json(draft);
  };
  const args={origin,label:'Example assistant',directory,code,fetchImpl};
  const pair=async()=>{
    const result=await pairBusinessAgent(args);
    assert.doesNotMatch(JSON.stringify(result),new RegExp(code+'|'+token));
    const [server]=Object.values(result.mcpServers);
    const file=server.args.at(-1);
    return {file,client:await openBusinessAgent({file,fetchImpl})};
  };
  return {pair,args,directory,calls,fetchImpl,message,messages,inbox,draft};
}

test('pair once, verify a signed, idempotent local draft without disclosing its delivery ID',async t=>{
  const f=await setup(t),{file,client}=await f.pair();
  if(process.platform!=='win32')assert.equal((await stat(file)).mode&0o777,0o600);
  const stored=await readFile(file,'utf8');assert(!stored.includes(code));assert(stored.includes(token));
  await assert.rejects(pairBusinessAgent(f.args));assert.equal(f.calls.length,1);
  f.message.text='Long message '.repeat(200);
  const summary=await client.call('business_inbox',{});
  assert.equal(summary.messages.length,1);
  assert(!JSON.stringify(summary).includes('Their private draft'));
  assert(!JSON.stringify(summary).includes(f.message.text));
  assert.equal((await client.call('business_read',{id:f.message.id})).text,f.message.text);
  await assert.rejects(client.call('business_read',{id:f.messages[2].id}));
  const draft={text:'A response for the owner',replyTo:f.message.id,deliveryId:randomUUID()};
  const result=await client.call('business_draft',draft);
  assert.equal(result.state,'awaiting-local-review');assert.equal(result.uploaded,false);
  assert.deepEqual(await client.call('business_draft',draft),result);
  await assert.rejects(client.call('business_draft',{...draft,text:'Another answer'}));
  const contents=await readFile(join(f.directory,result.file),'utf8');
  const [record,proof]=JSON.parse(contents);
  assert.equal(record[5],'SUMMARY_ONLY');assert.equal(record[7],draft.text);assert.equal(record[8],draft.replyTo);
  assert(!contents.includes(token));assert(!contents.includes(draft.deliveryId));
  const {createPublicKey,verify}=await import('node:crypto');
  const key=createPublicKey({key:Buffer.from(f.calls[0].verifier,'base64'),format:'der',type:'spki'});
  assert.ok(verify('sha256',Buffer.from(JSON.stringify(record)),{key,dsaEncoding:'ieee-p1363'},Buffer.from(proof,'base64')));
  const change=await client.call('business_draft',{deliveryId:randomUUID(),text:'@@ -1 +1 @@\n-red\n+blue',classification:'SHARED_JV',kind:'diff'});
  assert.equal(change.classification,'SHARED_JV');
  assert.deepEqual(f.calls.map(x=>x.action),['exchange','inbox','inbox','inbox']);
});

test('wrong scope, unexpected fields, authority changes and redirects never cross the pairing',async t=>{
  const f=await setup(t);
  for(const value of ['http://example.test','https://user@example.test','https://example.test/path','https://example.test?other','https://example.test/#test','https://example.test/../'])
    await assert.rejects(pairBusinessAgent({...f.args,origin:value}));
  assert.equal(f.calls.length,0);
  const {client,file}=await f.pair();
  for(const [name,args] of [['business_release',{}],['business_inbox',{company:'Elsewhere'}],['business_read',{id:'wrong'}],
    ['business_draft',{text:'Hi',deliveryId:randomUUID(),agent:'Owner'}],['business_draft',{text:'Hi',deliveryId:randomUUID(),action:'release'}],
    ['business_draft',{text:' ',deliveryId:randomUUID()}],['business_draft',{text:'x'.repeat(3001),deliveryId:randomUUID()}],
    ['business_draft',{text:'test',deliveryId:'short'}],['business_draft',{text:'test',deliveryId:randomUUID(),replyTo:'wrong'}]])
    await assert.rejects(client.call(name,args));
  assert.equal(f.calls.length,1);
  const wrong=await openBusinessAgent({file,fetchImpl:async()=>Response.json({...f.inbox,company:'Different company'})});
  await assert.rejects(wrong.call('business_inbox',{}));
  const mismatch=await openBusinessAgent({file,fetchImpl:async()=>Response.json({...f.inbox,id:randomUUID()})});
  await assert.rejects(mismatch.call('business_inbox',{}));
  const redirected=await openBusinessAgent({file,fetchImpl:async()=>Response.redirect('https://wrong.example.test',307)});
  await assert.rejects(redirected.call('business_inbox',{}));
  if(process.platform!=='win32'){
    await chmod(file,0o644);
    await assert.rejects(openBusinessAgent({file,fetchImpl:f.fetchImpl}));
  }
});

test('stdio exposes only inbox, read and draft, with no secret in provider errors',async t=>{
  const f=await setup(t),{file}=await f.pair();
  const requests=[
    {method:'initialize',params:{protocolVersion:'2025-06-18'}},{method:'tools/list'},
    {method:'tools/call',params:{name:'business_inbox',arguments:{}}},
    {method:'tools/call',params:{name:'business_draft',arguments:{deliveryId:randomUUID(),text:'Check this'}}},
    {method:'tools/call',params:{name:'business_release',arguments:{}}},
  ].map((msg,id)=>JSON.stringify({...msg,id,jsonrpc:'2.0'})+'\n');
  const input=Readable.from(requests);let buffer='';
  const output=new Writable({write(chunk,enc,cb){buffer+=chunk.toString();cb()}});
  let drafts=0;
  await serveBusinessAgent({file,input,output,fetchImpl:async(url,opts)=>{
    if(JSON.parse(opts.body).action==='draft'){drafts++;throw Error('private '+token);}
    return f.fetchImpl(url,opts);
  }});
  assert.equal(drafts,0);assert.doesNotMatch(buffer,new RegExp(token+'|'+code+'|Their private draft'));
  const rows=buffer.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(rows[0].result.protocolVersion,'2025-06-18');
  assert.deepEqual(rows[1].result.tools.map(x=>x.name),['business_inbox','business_read','business_draft']);
  assert.equal(JSON.parse(rows[2].result.content[0].text).messages.length,1);
  assert.equal(JSON.parse(rows[3].result.content[0].text).uploaded,false);
  assert(rows[4].error||rows[4].result.isError);
});

test('pairing rejects linked folders, tracked locations and codes supplied on the command line',async t=>{
  const f=await setup(t);
  const run=promisify(execFile);
  const script='scripts/business-agent.mjs';
  const help=await run(process.execPath,[script,'--help']);
  assert.match(help.stdout,/stdin/i);
  await assert.rejects(run(process.execPath,[script,'pair','--code',code,'--origin',origin,'--label','Demo']),e=>!e.stderr.includes(code)&&!e.stdout.includes(code));
  if(process.platform!=='win32'){
    const target=join(f.directory,'link');await symlink(f.directory,target);
    await assert.rejects(pairBusinessAgent({...f.args,directory:target}));
  }
  await mkdir(join(f.directory,'.git'));
  await assert.rejects(pairBusinessAgent(f.args));
  await assert.rejects(pairBusinessAgent({...f.args,directory:join(f.directory,'nested','private')}),/outside Git/);
  assert.equal(f.calls.length,0);
});

test('Windows checks literal paths and refuses widened pairing permissions without repairing a user file',
  {skip:process.platform!=='win32'},async t=>{
    const f=await setup(t);
    f.args.directory=join(f.directory,"Studio’s [owner] 'review'");
    const {file}=await f.pair();
    const run=promisify(execFile);
    await run('icacls.exe',[file,'/grant','*S-1-1-0:R'],{windowsHide:true});
    for(let i=0;i<2;i++)
      await assert.rejects(openBusinessAgent({file,fetchImpl:f.fetchImpl}),/ownership and permissions/);
    assert.equal(f.calls.length,1);
  });

test('before a partner joins, unchanged polling has no message payload and no background work',async t=>{
  const f=await setup(t),{client}=await f.pair();
  f.inbox.otherCompany=null;f.inbox.messages=[f.messages[1]];
  const initial=await client.call('business_inbox');
  assert.equal(initial.otherCompany,null);assert.equal(initial.changed,true);assert.match(initial.revision,/^[a-f0-9]{64}$/);
  const quiet=await client.call('business_inbox',{ifRevision:initial.revision});
  assert.equal(quiet.changed,false);assert.deepEqual(quiet.messages,[]);
  assert.doesNotMatch(JSON.stringify(quiet),/Our draft/);
  f.inbox.messages[0].state='released';
  const changed=await client.call('business_inbox',{ifRevision:initial.revision});
  assert.equal(changed.changed,true);assert.notEqual(changed.revision,initial.revision);
  assert.equal(changed.messages.length,1);
  await assert.rejects(client.call('business_inbox',{ifRevision:'x'}));
  assert.equal(f.calls.length,4);
});

test('bounded 200-message Unicode inbox paginates server history without a full room dump',async t=>{
  const f=await setup(t),{client,file}=await f.pair();
  f.inbox.messages=Array.from({length:200},(_,i)=>({...f.message,id:randomUUID(),at:Date.now()+i,text:'紅'.repeat(3000)}));
  const page=await client.call('business_inbox',{limit:5,offset:25});
  assert.equal(page.nextOffset,30);assert.equal(page.total,200);assert.equal(page.messages.length,5);
  assert(page.messages.every(m=>m.truncated&&m.preview.length<=160&&!m.text));
  f.inbox.messages.push({...f.message,id:randomUUID()});
  await assert.rejects(client.call('business_inbox'));
  const huge=await openBusinessAgent({file,fetchImpl:async()=>Response.json({...f.inbox,messages:[],unused:'x'.repeat(3*1024*1024)})});
  await assert.rejects(huge.call('business_inbox'));
});

test('standalone CLI consumes its code from stdin and generated stdio command can be launched again',async t=>{
  const {spawn}=await import('node:child_process');
  const {writeFile}=await import('node:fs/promises');
  const {pathToFileURL}=await import('node:url');
  const f=await setup(t),mock=join(f.directory,'fixture.mjs');
  await writeFile(mock,`
    const pair={spaceId:'${f.inbox.id}',agentId:'${randomUUID()}',company:'Studio',title:'Design review',token:'test_'+'b'.repeat(64)};
    globalThis.fetch=async(url,options)=>{
      const body=JSON.parse(options.body);
      if(url!=='${origin}/business-api'||options.redirect!=='error')throw Error('Invalid destination');
      if(body.action==='exchange'&&body.code==='once_'+'a'.repeat(64))return Response.json(pair);
      if(body.action==='inbox'&&options.headers.Authorization==='Bearer '+pair.token)
        return Response.json({id:pair.spaceId,company:pair.company,title:pair.title,purpose:'Private pilot',otherCompany:null,messages:[]});
      throw Error('Unexpected request');
    };
  `);
  const run=async(args,input='')=>{
    const proc=spawn(process.execPath,['--import',pathToFileURL(mock).href,...args],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    const done=new Promise((resolve,reject)=>{proc.once('close',resolve);proc.once('error',reject)});
    let stdout='',stderr='';
    proc.stdout.on('data',chunk=>stdout+=chunk);proc.stderr.on('data',chunk=>stderr+=chunk);proc.stdin.end(input);
    assert.equal(await done,0,stderr);
    assert.doesNotMatch(stdout+stderr,new RegExp(token+'|'+code));
    return stdout;
  };
  const script='scripts/business-agent.mjs';
  const result=JSON.parse(await run([script,'pair','--origin',origin,'--label','Demo','--directory',f.directory],code+'\n'));
  const [config]=Object.values(result.mcpServers);
  assert.deepEqual(JSON.parse(await run([script,'config','--file',config.args.at(-1)])),result);
  const output=await run(config.args,[
    {jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25'}},
    {jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'business_inbox',arguments:{}}}
  ].map(x=>JSON.stringify(x)).join('\n')+'\n');
  const receipt=JSON.parse(output.trim().split('\n')[1]);
  assert.equal(JSON.parse(receipt.result.content[0].text).id,f.inbox.id);
});

test('a local-only draft, unapproved content or shared source never causes an upload', async t=>{
  const f=await setup(t),{client}=await f.pair();
  const draft={text:'Do we need 4 mm?',deliveryId:randomUUID()};
  for(const args of [
    {classification:'LOCAL_ONLY'},{kind:'file'},{classification:'SHARED_JV'},
    {text:'Our email is person@example.invalid'},{text:'CUI // controlled'},
    {text:'api_key = example-secret'},{text:'PROPRIETARY – private design'},
    {text:'See /home/test/project'},{text:'Bearer abcdefghijklmnop'},
    {text:'See this file\u200b now'},{text:'A'.repeat(801)},
    {text:'const secret = 123;\nfunction test() {}'},
  ]) await assert.rejects(client.call('business_draft',{...draft,...args}));
  assert.equal(f.calls.length,1);
});
