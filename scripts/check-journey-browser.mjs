// Exercise the same controls an owner uses. No provider, native thread or live
// companion. Only the first HTTP response is replaced, after the real commit.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Engine} from '../app/engine.mjs';
import {Store} from '../app/store.mjs';
import {FabricAdapter} from '../app/fabric.mjs';
import {loadWorkspaceFixture} from '../app/workspace-fixture.mjs';
import {startServer} from '../app/server.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core');
const root=mkdtempSync(join(tmpdir(),'as-owner-return-'));
const task='Check the payment retry';
const question='How long should the checkout remember an order?';
const decision='Choose the duplicate payment window';
const answer='Retain the order key until the checkout session expires.';
const head='a'.repeat(40);
const evidence='Retry suite passed 120 of 120. Offline checks only.';
const report='# Checkout trial\nOne charge after 120 attempts.\n<em>Customer note</em>';
const digest=createHash('sha256').update(report).digest('hex');
const failures=[],writes=[];
let browser,app,engine,fixtureRoot,page,context;
const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true});
const text=(label,scope=page)=>scope.getByText(label,{exact:true});
const card=title=>page.locator('section.work-board-item').filter({has:page.getByRole('heading',{name:title,exact:true})});
const open=title=>page.locator('summary').filter({hasText:title}).click();
const fill=async (fields,scope=page)=>{
  for(const [name,value] of Object.entries(fields))await scope.getByLabel(name,{exact:true}).fill(value);
};
const board=async()=>{
  await page.locator('nav [data-page=board]').click();
  await page.getByRole('heading',{name:'Project briefing'}).waitFor();
};
const entry=()=>{
  const {items}=engine.workBoard.view(null,{limit:200});
  assert.equal(items.length,1,'A retry must not create a second work item');
  return items[0];
};

async function visit(){
  // Drop cookies, local storage, app objects and the HTTP listener. Only the
  // companion's on-disk records can carry a decision into the next visit.
  await context?.close();
  await app?.close();
  engine=new Engine(new Store(root),new FabricAdapter({stateRoot:root}),{
    nativeFactory(){throw Error('Unexpected native interaction');}
  });
  if(!fixtureRoot){
    await loadWorkspaceFixture(engine);
    fixtureRoot=engine.workspace.index.profile.roots.local[0];
  }
  app=await startServer({root,port:0,engine,backgroundNative:false,desktopDiscovery:false});
  assert.match(app.address,/^http:\/\/127\.0\.0\.1:\d+$/);
  context=await browser.newContext({serviceWorkers:'block',viewport:{width:1220,height:830}});
  page=await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror',e=>failures.push(e.message));
  await context.route('**/*',async route=>{
    const request=route.request(),{origin,pathname}=new URL(request.url());
    if(origin!==app.address||/^\/api\/(?:ask\/answer|agent\/|headless\/|native\/|approvals\/answer)/.test(pathname)){
      failures.push('Unexpected external or provider request to '+pathname);
      return route.abort();
    }
    if(['/api/work-board/change','/api/decisions/change','/api/artifacts/create'].includes(pathname)){
      const data=request.postDataJSON();
      writes.push({path:pathname,...data});
      if(writes.length===1&&data.action==='create'){
        const committed=await route.fetch({maxRedirects:0});
        if(!committed.ok())failures.push('The first create did not reach the board');
        await committed.dispose();
        return route.fulfill({status:503,json:{error:'Synthetic lost acknowledgement.'}});
      }
    }
    return route.continue();
  });
  await page.goto(app.address+'/?view=coordinator');
  await page.getByRole('heading',{name:'Portfolio brief'}).waitFor();
}

try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||process.env.CHROMIUM_BIN});
  await visit();
  await board();
  await open('Create work item');
  await fill({'Title':task,'Brief and acceptance checks':'Prove one charge after duplicate attempts.',
    'Repository':'checkout','Exact base revision':'b'.repeat(40),'Allowed files or paths (one per line)':'src/checkout'});
  await button('Create work item').click();
  await page.locator('#notice').filter({hasText:'Synthetic lost acknowledgement.'}).waitFor();
  assert.deepEqual(failures,[]);
  const id=entry().entryId;
  assert.equal(writes.length,1,'Unknown outcome cannot cause an automatic second write');
  await button('Create work item').click();
  await button('Claim for 15 minutes',card(task)).waitFor();
  assert.equal(writes.length,2);
  assert.ok(writes[0].deliveryId);
  assert.deepEqual(writes[0],writes[1],'Manual retry must retain the original operation and ID');
  assert.equal(entry().entryId,id);
  await button('Claim for 15 minutes',card(task)).click();
  await button('Renew my claim for 15 minutes',card(task)).waitFor();
  const holder=entry().holder;
  assert.ok(holder);

  await open('Attach report');
  await fill({'Report label, e.g. report.md':'checkout.md','Report text (16 KiB UTF-8 maximum)':report},card(task));
  await button('Save report',card(task)).click();
  await card(task).getByRole('button',{name:/^checkout\.md v1/}).waitFor();
  await button('Review decision inbox').click();
  await open('Ask for a decision');
  await fill({'Title':decision,'Question and relevant evidence':question,'Options (one per line)':'Five minutes\nOne checkout session',
    'Recommended option number':'2','Blocked work item IDs (one per line)':id});
  await button('Ask for a decision').click();
  await text('open',card(decision)).waitFor();
  await text('Blocked work: '+id,card(decision)).waitFor();

  await visit();
  await text(decision+' · 1 request').waitFor();
  await board();
  assert.equal(entry().holder,holder);
  assert.equal(entry().entryId,id);
  await text(decision+' · 1 affected item').waitFor();
  await button('Review decision inbox').click();
  await text(question,card(decision)).waitFor();
  await text('2. One checkout session (recommended)',card(decision)).waitFor();
  await open('Record your answer');
  await fill({'Selected option ID':'2','Reason and scope of decision':answer},card(decision));
  await button('Record your answer',card(decision)).click();
  await text('answered: 2 — '+answer,card(decision)).waitFor();
  await board();
  await text('No open decision explicitly linked to these visible items.').waitFor();
  assert.equal(entry().status,'claimed','Answering a decision cannot complete the work');
  await open('Record progress or completion');
  await fill({'Progress / result':'Retry verified','Branch':'fix/retry','Exact head':head,'Tests, evidence and limitations':evidence},card(task));
  await button('Complete with evidence',card(task)).click();
  await text('completed',card(task)).waitFor();

  await visit();
  await board();
  await text('completed',card(task)).waitFor();
  assert.equal(entry().entryId,id);
  assert.equal(entry().results.length,1);
  await card(task).getByText(evidence,{exact:false}).waitFor();
  assert.ok((await card(task).innerText()).includes('fix/retry @ '+head));
  await card(task).getByRole('button',{name:/^checkout\.md v1/}).click();
  const returned=card(task).locator('pre').filter({hasText:digest});
  await returned.waitFor();
  assert.ok((await returned.textContent()).endsWith('\n\n'+report));
  assert.equal(await returned.locator('em').count(),0,'Source-authored markup must be shown as text');
  await button('Review decision inbox').click();
  await text('answered: 2 — '+answer,card(decision)).waitFor();
  assert.equal(await card(decision).locator('summary').count(),0,'A resolved request cannot be answered twice');
  assert.deepEqual(writes.map(w=>w.action??w.path),['create','create','claim','/api/artifacts/create','decision_create','decision_answer','complete']);
  assert.deepEqual(failures,[]);
  console.log('PASS one manual retry, one work item, linked owner decision, exact result and safe report after two companion restarts.');
}finally{
  await browser?.close();
  await app?.close();
  if(fixtureRoot)rmSync(fixtureRoot,{recursive:true,force:true});
  rmSync(root,{recursive:true,force:true});
}
