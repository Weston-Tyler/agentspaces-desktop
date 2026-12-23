// Browser-only federation fixtures. All Business operations are intercepted.
// No live code, signing key, company project, provider account or public endpoint.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeKeys,messageContext,sealContent} from '../app/business-sealed.mjs';
import {createManagedPairing,openBusinessAgent,stageOwnerQuestion,listManagedDrafts,exportManagedDraft} from './business-agent.mjs';
import {Store} from '../app/store.mjs';
import {Engine} from '../app/engine.mjs';
import {FabricAdapter} from '../app/fabric.mjs';
import {loadWorkspaceFixture} from '../app/workspace-fixture.mjs';
import {startServer} from '../app/server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core');
const fixtureParent=process.env.SETUP_SCREENSHOTS||tmpdir();
mkdirSync(fixtureParent,{recursive:true,mode:0o700});
const root=realpathSync(mkdtempSync(join(fixtureParent,'as-federation-ui-')));
const digest=value=>createHash('sha256').update(value).digest('hex');
// Use the real local pairing, signature and export helpers. The two test
// companies and their HTTPS replies exist only in this process.
async function serviceFixture(grant){
  const {origin,title,company,label}=grant;
  const [owner,partner,author]=await Promise.all([makeKeys(),makeKeys(),makeKeys()]);
  const owners=[owner.public.verify,partner.public.verify];
  const spaceId=randomUUID(),agentId=randomUUID(),partnerId=randomUUID(),otherCompany='North Paper';
  const credential=spaceId+'.'+digest(randomUUID()),code=['as3',credential,...owners].join(':');
  const messages=[];
  let reader;
  const fetchImpl=async(url,options)=>{
    assert.equal(url,origin+'/business-api');
    const data=JSON.parse(options.body);
    if(data.action==='exchange'){
      assert.equal(data.code,credential);
      reader=data.reader;
      return Response.json({agentId,spaceId,company,title,token:digest(agentId),encrypted:true,owners});
    }
    assert.deepEqual(data,{action:'inbox'});
    return Response.json({id:spaceId,encrypted:true,agentId,company,otherCompany,messages});
  };
  async function pair(){
    const saved=await createManagedPairing({origin,label,code,directory:join(root,'private-pair'),fetchImpl});
    return {...saved,managed:true,origin,fetchImpl};
  }
  async function reply(access,text){
    const reference=digest(randomUUID()),at=Date.now();
    const statement=['agentspaces-business-draft-v1',origin,spaceId,partnerId,reference,'SUMMARY_ONLY','summary','Does the insert fit?',null,at];
    const signature=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},author.signer,Buffer.from(JSON.stringify(statement)));
    const raw=JSON.stringify([statement,Buffer.from(signature).toString('base64')]);
    const row={id:randomUUID(),phase:'released',state:'released',company:otherCompany,agentId:partnerId,proposer:'partner',
      at,replyTo:null,reference,classification:'SUMMARY_ONLY',kind:'summary',verifier:author.public.verify,epoch:1,digest:digest(raw)};
    row.sealed=await sealContent(partner,messageContext(origin,spaceId,row),{[agentId]:{read:reader}},raw);
    messages.push(row);
    const agent=await openBusinessAgent(access);
    const receipt=await agent.call('business_draft',{deliveryId:randomUUID(),replyTo:row.id,text});
    const draft=(await listManagedDrafts(access)).find(row=>row.replyTo!==null);
    assert.equal(receipt.sha256,draft.sha256);
    return draft;
  }
  return {code,pair,reply};
}
let app,browser,workspace;
try{
  const engine=new Engine(new Store(root),new FabricAdapter({stateRoot:root}));
  await loadWorkspaceFixture(engine);workspace=engine.workspace.index.profile.roots.local[0];
  app=await startServer({root,engine,port:0,backgroundNative:false});
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||process.env.CHROMIUM_BIN});
  const page=await browser.newPage({viewport:{width:1320,height:930}});
  page.setDefaultTimeout(4800);
  const errors=[],unexpected=[],actions=[],downloads=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('download',d=>downloads.push(d));
  const origin='https://business.example.org';
  const source={id:'demo-agent-a',title:'Packaging review',provider:'Codex'};
  const grant={id:'g1',sourceId:source.id,label:'Insert approval',origin,company:'Fieldwork',title:'Carton fit review',mode:'reply',
    expiresAt:Date.now()+604800000,createdAt:Date.now(),active:true,status:'active'};
  const list={sources:[source,{id:'demo-agent-b',title:'Measurements',provider:'Claude'}],grants:[],partial:false};
  const text='The revised insert fits the 40 mm sample. Can you confirm the production tolerance?';
  const {code,pair,reply}=await serviceFixture(grant);
  const question='Which insert fits the revised carton?';
  let draft,access,contents,opening;
  let stale=true;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==app.address||/\/api\/(ask|agent|headless)\//.test(url.pathname)){
      unexpected.push(url.origin+' '+url.pathname);return route.abort();
    }
    if(url.pathname!=='/api/ecosystem/federation')return route.continue();
    const data=req.postDataJSON();
    actions.push(data);
    switch(data.action){
      case 'list':return route.fulfill({json:list});
      case 'pair':
        assert.equal(data.code,code);
        access=await pair();
        list.grants=[grant];return route.fulfill({json:list});
      case 'inspect':return route.fulfill({json:{company:grant.company,title:grant.title,otherCompany:'North Paper',total:0,revision:'b'.repeat(64)}});
      case 'question':{
        assert.equal(data.id,grant.id);
        assert.equal(data.text,question);
        assert.match(data.deliveryId,/^[a-f0-9-]{36}$/);
        const receipt=await stageOwnerQuestion({...access,text:data.text,deliveryId:data.deliveryId,assertActive:()=>grant.active});
        assert.equal(receipt.uploaded,false);assert.equal(receipt.replyTo,null);
        const drafts=await listManagedDrafts(access);
        assert.equal(drafts.length,1);
        assert.equal(drafts[0].reference,digest(data.deliveryId));
        if(!opening){
          opening=drafts[0];
          // The host saved the file, but the browser lost the acknowledgement.
          return route.fulfill({status:503,json:{error:'Response lost'}});
        }
        assert.deepEqual(drafts[0],opening);
        return route.fulfill({json:{drafts}});
      }
      case 'drafts':
        draft??=await reply(access,text);
        return route.fulfill({json:{drafts:await listManagedDrafts(access)}});
      case 'export':{
        const file=await exportManagedDraft({...access,sha256:data.sha256,reference:data.reference});
        contents=file.contents;
        return route.fulfill({json:{name:file.name,contents:stale&&data.reference===draft?.reference?contents+' ':contents}});
      }
      case 'revoke':grant.active=false;grant.status='revoked';return route.fulfill({json:list});
      default:unexpected.push(data.action);return route.abort();
    }
  });
  const box=page.getByRole('region',{name:'Business projects'});
  const btn=name=>box.getByRole('button',{name,exact:true});
  const click=name=>btn(name).click();
  const field=name=>box.getByLabel(name,{exact:true});
  const shot=async name=>{
    await page.evaluate(()=>document.fonts.ready);
    assert.ok(await box.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(process.env.SETUP_SCREENSHOTS)await box.screenshot({path:join(process.env.SETUP_SCREENSHOTS,'business-'+name+'.png')});
  };
  await page.goto(app.address+'/?view=partners');
  await btn('Pair a thread').waitFor();
  await page.getByText('Private guest preview',{exact:true}).waitFor();
  assert.deepEqual(actions,[{action:'list'}]);
  await shot('empty');
  await click('Pair a thread');
  assert.equal(await field('Permission').inputValue(),'read');
  assert.equal(await field('Access in days').inputValue(),'7');
  assert.equal(await field('Project thread').inputValue(),'');
  await field('Project thread').selectOption(source.id);
  await field('Local label').fill(grant.label);
  await field('Permission').selectOption('reply');
  await field('Business site').fill(origin+'/wrong-path');
  await click('Review access');
  await box.getByRole('alert').waitFor();
  assert.equal(actions.length,1);
  await field('Business site').fill(origin);
  await shot('editor');
  await click('Review access');
  assert.equal(await btn('Pair this thread').isDisabled(),true);
  await box.getByText(source.id,{exact:true}).waitFor();
  await field('One-time pairing code').fill('unsupported-code');
  await box.getByRole('checkbox',{name:/I verified/}).check();
  await click('Pair this thread');
  assert.equal(actions.length,1);
  assert.equal(await field('One-time pairing code').inputValue(),'');
  assert.equal(await btn('Pair this thread').isDisabled(),true);
  await field('One-time pairing code').fill(code);
  await box.getByRole('checkbox',{name:/I verified/}).check();
  await click('Pair this thread');
  await btn('Check project').waitFor();
  assert.deepEqual(actions[1],{action:'pair',origin,sourceId:source.id,mode:'reply',label:grant.label,days:7,code});
  assert.equal(await page.evaluate(value=>document.body.innerText.includes(value)||JSON.stringify(localStorage).includes(value)||JSON.stringify(sessionStorage).includes(value),code),false);
  await click('Check project');
  await box.getByText(/North Paper/).waitFor();
  await shot('paired');
  await click('Write a question');
  assert.equal(await btn('Create local draft').isDisabled(),true);
  await field('Your question').fill(question);
  await shot('question');
  assert.equal(actions.at(-1).action,'inspect');
  await click('Create local draft');
  await box.getByRole('alert').waitFor();
  assert.equal(await field('Your question').inputValue(),question);
  assert.equal(actions.filter(row=>row.action==='question').length,1);
  await click('Create local draft');
  await box.getByText(/Your opening question ·/).waitFor();
  assert.deepEqual(actions.at(-1),actions.at(-2));
  await click('Review draft');
  await box.getByText('You · Opening question',{exact:true}).waitFor();
  await box.getByText(question,{exact:true}).waitFor();
  await shot('opening');
  assert.equal(downloads.length,0);
  assert.equal(await btn('Save signed file').isDisabled(),true);
  await box.getByRole('checkbox',{name:/I reviewed/}).check();
  const firstFile=page.waitForEvent('download');
  await click('Save signed file');
  assert.equal(digest(readFileSync(await (await firstFile).path())),opening.sha256);
  await box.getByText(/Nothing was published/).waitFor();
  downloads.length=0;
  await click('Back to projects');
  await click('Review drafts');
  const reviewReply=()=>box.locator('.biz-draft').filter({hasText:/Thread reply/}).getByRole('button',{name:'Review draft'}).click();
  await reviewReply();
  await box.getByText(text,{exact:true}).waitFor();
  assert.equal(await btn('Save signed file').isDisabled(),true);
  await shot('review');
  await page.setViewportSize({width:390,height:820});
  await shot('narrow');
  await page.setViewportSize({width:1320,height:930});
  await box.getByRole('checkbox',{name:/I reviewed/}).check();
  await click('Save signed file');
  await box.getByRole('alert').waitFor();
  assert.equal(downloads.length,0);
  assert.equal(await btn('Save signed file').isDisabled(),true);
  stale=false;
  await click('Refresh drafts');
  await reviewReply();
  assert.equal(await btn('Save signed file').isDisabled(),true);
  await box.getByRole('checkbox',{name:/I reviewed/}).check();
  const download=page.waitForEvent('download');
  await click('Save signed file');
  const file=await download;
  assert.equal(readFileSync(await file.path(),'utf8'),contents);
  assert.equal(file.suggestedFilename(),'draft-'+draft.reference+'.json');
  assert.deepEqual(actions.at(-1),{action:'export',id:grant.id,reference:draft.reference,sha256:draft.sha256});
  await box.getByText(/Nothing was published/).waitFor();
  await click('Back to projects');
  await click('Revoke');
  assert.equal(grant.active,true);
  await click('Revoke on this computer');
  await box.getByText('Revoked',{exact:true}).waitFor();
  assert.equal(await btn('Review drafts').count(),0);
  assert.equal(await btn('Write a question').count(),0);
  assert.equal(await btn('Check project').count(),0);
  assert.deepEqual(actions.map(x=>x.action),['list','pair','inspect','question','question','export','drafts','export','drafts','export','revoke']);
  list.grants=[{...grant,active:true,status:'active',mode:'read',title:'<a href="https://invalid.example/">Untrusted text</a>'}];
  list.partial=true;
  await click('Refresh access');
  await box.getByText(/Untrusted text/).waitFor();
  assert.equal(await box.locator('a').count(),0);
  assert.equal(await btn('Review drafts').count(),0);
  assert.equal(await btn('Write a question').count(),0);
  assert.equal(await btn('Check project').count(),1);
  await box.getByText(/This list is partial/).waitFor();
  list.sources=[];list.grants=[];
  await click('Refresh access');
  await box.getByText(/No eligible thread/).waitFor();
  assert.equal(await btn('Pair a thread').count(),0);
  assert.deepEqual(actions.slice(-2),[{action:'list'},{action:'list'}]);
  assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  console.log('PASS · isolated Business pairing, exact scope, no automatic service checks, owner opening question, exact retry, draft review, stale rejection, exact download, revocation, narrow layout.');
}finally{
  await browser?.close();await app?.close();
  if(workspace)rmSync(workspace,{recursive:true,force:true});
  rmSync(root,{recursive:true,force:true});
}
