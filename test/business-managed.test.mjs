import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash,sign} from 'node:crypto';
import {mkdtemp,realpath,rm,readFile,writeFile,readdir,mkdir,link,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {makeKeys,messageContext,sealContent} from '../app/business-sealed.mjs';
import {createManagedPairing,openBusinessAgent,listManagedDrafts,exportManagedDraft} from '../scripts/business-agent.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const origin='https://company.example.test:8443',company='Design',otherCompany='Manufacturing';
const title='Owner-only title',purpose='Private purpose',token='fixture_'+ 'h'.repeat(64);
async function fixture(t){
  const directory=await realpath(await mkdtemp(join(tmpdir(),'managed-space-')));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const [a,b,writer]=await Promise.all([makeKeys(),makeKeys(),makeKeys()]);
  const agentId=randomUUID(),spaceId=randomUUID(),author=randomUUID();
  const owners=[a.public.verify,b.public.verify];
  const credential=spaceId+'.'+'t'.repeat(64),code=['as3',credential,...owners].join(':');
  const calls=[],inbox={encrypted:true,id:spaceId,agentId,company,otherCompany,title,purpose,messages:[]};
  let reader;
  const publish=async (classification='SUMMARY_ONLY')=>{
    const kind=classification==='SUMMARY_ONLY'?'summary':'interface';
    const text=kind==='summary'?'The partner released a short summary.':'Joint sample stays hidden.';
    const reference=hash(randomUUID()),verifier=writer.public.verify;
    const body=['agentspaces-business-draft-v1',origin,spaceId,author,reference,classification,kind,text,null,Date.now()];
    const signature=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},writer.signer,Buffer.from(JSON.stringify(body)));
    const raw=JSON.stringify([body,Buffer.from(signature).toString('base64')]);
    const row={id:randomUUID(),phase:'released',state:'released',company:otherCompany,agentId:author,proposer:'partner',
      at:Date.now(),replyTo:null,reference,classification,kind,verifier,epoch:1,digest:hash(raw)};
    row.sealed=await sealContent(kind==='summary'?b:a,messageContext(origin,spaceId,row),{[agentId]:{read:reader}},raw);
    inbox.messages.push(row);
    return row;
  };
  const fetchImpl=async(url,options)=>{
    assert.equal(url,origin+'/business-api');assert.equal(options.redirect,'error');
    const data=JSON.parse(options.body);calls.push(data);
    if(data.action==='exchange'){
      assert.equal(data.code,credential);
      reader=data.reader;
      return Response.json({agentId,spaceId,company,title,token,encrypted:true,owners});
    }
    assert.deepEqual(data,{action:'inbox'});
    assert.equal(options.headers.Authorization,'Bearer '+token);
    return Response.json(inbox);
  };
  const options={directory,origin,label:'One company',code,fetchImpl};
  const open=async()=>{
    const pair=await createManagedPairing(options);
    const access={...pair,managed:true,origin,fetchImpl};
    return {...access,client:await openBusinessAgent(access)};
  };
  return {directory,calls,options,open,publish,inbox,spaceId,agentId};
}
test('managed owner pinning is encrypted only, HTTPS and private outside version control',async t=>{
  const f=await fixture(t);
  for(const patch of [{code:'x'.repeat(64)},{origin:'http://example.test'},{origin:origin+'/other'},{origin:'https://me@company.example.test'},
    {code:f.options.code.slice(0,-122)+'x'.repeat(122)},{directory:undefined}])
    await assert.rejects(createManagedPairing({...f.options,...patch}));
  await mkdir(join(f.directory,'.git'));
  await assert.rejects(createManagedPairing(f.options));
  assert.equal(f.calls.length,0);
});
test('managed access pins one encrypted space and shows only authorized summaries, without the project brief',async t=>{
  const f=await fixture(t),access=await f.open();
  const {client,file}=access;
  assert.equal(access.agentId,f.agentId);assert.equal(access.spaceId,f.spaceId);assert.equal(access.company,company);
  await assert.rejects(openBusinessAgent({file,fetchImpl:f.options.fetchImpl}));
  for(const p of [{agentId:randomUUID()},{company:otherCompany},{spaceId:randomUUID()},{origin:'https://elsewhere.example'}])
    await assert.rejects(openBusinessAgent({...access,...p}));
  const message=await f.publish(),joint=await f.publish('SHARED_JV');
  const box=await client.call('business_inbox');
  assert.equal(box.total,1);assert.equal(box.messages[0].id,message.id);
  assert.doesNotMatch(JSON.stringify(box),/Joint sample|Owner-only|Private purpose|fixture_|device\.json|sealed/);
  await assert.rejects(client.call('business_read',{id:joint.id}));
  const view=await client.call('business_read',{id:message.id});
  assert.equal(view.authority,'none');assert.equal(view.text,'The partner released a short summary.');
  assert.equal((await client.call('business_inbox',{ifRevision:box.revision})).changed,false);
  message.sealed.proof+='a';
  await assert.rejects(client.call('business_read',{id:message.id}));
});
test('draft and exact export require current membership and the same visible reply, with no uploads',async t=>{
  const f=await fixture(t),access=await f.open(),{client}=access;
  const message=await f.publish();
  const args={deliveryId:randomUUID(),replyTo:message.id,text:'Please check the width.'};
  for(const patch of [{replyTo:undefined},{replyTo:randomUUID()},{classification:'SHARED_JV',kind:'interface'},{text:'password = abc'}])
    await assert.rejects(client.call('business_draft',{...args,...patch}));
  const receipt=await client.call('business_draft',args);
  assert.equal(receipt.uploaded,false);assert.equal(receipt.reference,hash(args.deliveryId));
  assert.doesNotMatch(JSON.stringify(receipt),/draft-|device\.json|fixture_|agent-|Please check/);
  assert.deepEqual(await client.call('business_draft',args),receipt);
  await assert.rejects(client.call('business_draft',{...args,text:'Updated.'}));
  const drafts=await listManagedDrafts(access);
  assert.equal(drafts.length,1);assert.equal(drafts[0].text,args.text);assert.equal(drafts[0].sha256,receipt.sha256);
  const request={...access,reference:receipt.reference,sha256:receipt.sha256};
  const ready=await exportManagedDraft(request);
  assert.equal(ready.name,'draft-'+receipt.reference+'.json');
  assert.equal(hash(ready.contents),receipt.sha256);
  assert.equal(await readFile(join(dirname(access.file),ready.name),'utf8'),ready.contents);
  await assert.rejects(exportManagedDraft({...request,sha256:'0'.repeat(64)}));
  await assert.rejects(exportManagedDraft({...request,reference:'../device'}));
  for(const patch of [{agentId:randomUUID()},{id:randomUUID()},{otherCompany:'Another firm'},{otherCompany:null},{active:false},{messages:[]}]){
    const original={...f.inbox};Object.assign(f.inbox,patch);
    await assert.rejects(client.call('business_draft',args));
    await assert.rejects(exportManagedDraft(request));
    for(const key of Object.keys(patch))delete f.inbox[key];Object.assign(f.inbox,original);
  }
  assert.equal(f.calls.filter(x=>x.action==='exchange').length,1);
  assert.ok(f.calls.every(x=>['inbox','exchange'].includes(x.action)));
});
test('local review refuses expired or altered proofs, linked files and newly tracked folders',async t=>{
  const f=await fixture(t),access=await f.open(),message=await f.publish();
  const receipt=await access.client.call('business_draft',{deliveryId:randomUUID(),replyTo:message.id,text:'One response.'});
  const folder=dirname(access.file),path=join(folder,'draft-'+receipt.reference+'.json');
  const original=await readFile(path,'utf8');
  const [statement,proof]=JSON.parse(original);
  const key=Buffer.from(JSON.parse(await readFile(access.file,'utf8')).privateKey,'base64');
  statement[9]-=86400001;
  const expired=JSON.stringify([statement,sign('sha256',Buffer.from(JSON.stringify(statement)),{key,format:'der',type:'pkcs8',dsaEncoding:'ieee-p1363'}).toString('base64')]);
  const blocked=async raw=>{
    assert.deepEqual(await listManagedDrafts(access),[]);
    await assert.rejects(exportManagedDraft({...access,reference:receipt.reference,sha256:hash(raw)}));
  };
  for(const raw of [expired,original+' ',original.replace('One response.','Tampered.'),original.replace(proof,'invalid')]){
    await writeFile(path,raw);await blocked(raw);
  }
  await writeFile(path,original);
  const other=join(folder,'copy.json');await link(path,other);await blocked(original);
  await rm(path);
  if(process.platform!=='win32'){await symlink(other,path);await blocked(original);}
  await mkdir(join(f.directory,'.git'));await assert.rejects(listManagedDrafts(access));
  assert.ok((await readdir(folder)).includes('device.json'));
});
test('a revoked exact thread cannot leave a local draft during the membership check',async t=>{
  const f=await fixture(t),access=await f.open(),message=await f.publish();
  let active=true;
  const client=await openBusinessAgent({...access,assertActive:()=>{if(!active)throw Error('Missing local access');},
    fetchImpl:async(...params)=>{active=false;return f.options.fetchImpl(...params);}});
  await assert.rejects(client.call('business_draft',{deliveryId:randomUUID(),replyTo:message.id,text:'No late write.'}));
  assert.deepEqual(await readdir(dirname(access.file)),['device.json']);
});
test('offline review lists at most fifty signed drafts in signed-time order', {skip:process.platform==='win32'},async t=>{
  const f=await fixture(t),access=await f.open(),message=await f.publish();
  const folder=dirname(access.file);
  const key=Buffer.from(JSON.parse(await readFile(access.file,'utf8')).privateKey,'base64');
  const now=Date.now(),before=f.calls.length;
  for(let i=0;i<53;i++){
    const reference=hash('list-'+i);
    const body=['agentspaces-business-draft-v1',origin,f.spaceId,f.agentId,reference,'SUMMARY_ONLY','summary','Response '+i,message.id,now-i*1000];
    const signature=sign('sha256',Buffer.from(JSON.stringify(body)),{key,format:'der',type:'pkcs8',dsaEncoding:'ieee-p1363'}).toString('base64');
    await writeFile(join(folder,'draft-'+reference+'.json'),JSON.stringify([body,signature]),{mode:0o600});
  }
  const rows=await listManagedDrafts(access);
  assert.equal(rows.length,50);assert.equal(rows[0].at,now);assert.equal(rows.at(-1).at,now-49000);
  assert.deepEqual(Object.keys(rows[0]).sort(),['at','classification','kind','reference','replyTo','sha256','text']);
  assert.equal(f.calls.length,before);
});

test('only the local owner can open a summary exchange and the exact signed question remains private',async t=>{
  const {stageOwnerQuestion}=await import('../scripts/business-agent.mjs');
  const f=await fixture(t),access=await f.open();
  const input={text:'Can you check the assembly?',deliveryId:randomUUID()};
  const request={...access,...input,assertActive:()=>true};
  await assert.rejects(access.client.call('business_draft',input));
  await assert.rejects(access.client.call('business_draft',{...input,replyTo:null}));
  await assert.rejects(access.client.call('business_draft',{...input,owner:true}));
  await assert.rejects(access.client.call('stageOwnerQuestion',input));
  for(const options of [{assertActive:undefined},{assertActive:()=>false},{replyTo:randomUUID()},
    {kind:'diff'},{classification:'SHARED_JV'},{text:'Confidential: do not distribute.'}])
    await assert.rejects(stageOwnerQuestion({...request,...options}));
  const receipt=await stageOwnerQuestion(request);
  assert.equal(receipt.state,'awaiting-local-review');
  assert.equal(receipt.replyTo,null);assert.equal(receipt.uploaded,false);
  assert.equal(receipt.ownerReviewRequired,true);assert.equal(receipt.classification,'SUMMARY_ONLY');
  assert.equal(receipt.kind,'summary');assert.equal(receipt.reference,hash(input.deliveryId));
  assert.deepEqual(await stageOwnerQuestion(request),receipt);
  await assert.rejects(stageOwnerQuestion({...request,text:'Different content.'}));
  const [draft]=await listManagedDrafts(access);
  assert.equal(draft.replyTo,null);assert.equal(draft.text,input.text);
  const params={...access,reference:draft.reference,sha256:draft.sha256};
  const {contents}=await exportManagedDraft(params);
  assert.equal(hash(contents),receipt.sha256);
  assert.equal(JSON.parse(contents)[0][8],null);
  assert.doesNotMatch(contents,/fixture_|device\.json|privateKey/);
  const row=await f.publish();
  await assert.rejects(access.client.call('business_draft',{...input,replyTo:row.id}));
  for(const patch of [{active:false},{otherCompany:null},{expiresAt:Date.now()-1000},{revoked:true}]){
    const snapshot={...f.inbox};Object.assign(f.inbox,patch);
    await assert.rejects(stageOwnerQuestion({...request,deliveryId:randomUUID()}));
    await assert.rejects(exportManagedDraft(params));
    for(const key of Object.keys(patch))delete f.inbox[key];Object.assign(f.inbox,snapshot);
  }
  assert.equal((await listManagedDrafts(access)).length,1);
  assert.ok(f.calls.every(x=>['inbox','exchange'].includes(x.action)));
});
