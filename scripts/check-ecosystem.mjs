// Disposable owner board and browser. Never join native sessions or attach to a running companion.
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Engine} from '../app/engine.mjs';
import {Store} from '../app/store.mjs';
import {FabricAdapter} from '../app/fabric.mjs';
import {startServer} from '../app/server.mjs';
import {loadWorkspaceFixture} from '../app/workspace-fixture.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core');
const root=mkdtempSync(join(tmpdir(),'eco-check-'));
let browser,app,workspace;
try{
 const e=new Engine(new Store(root),new FabricAdapter({stateRoot:root}));await loadWorkspaceFixture(e);workspace=e.workspace.index.profile.roots.local[0];
 app=await startServer({root,engine:e,port:0,backgroundNative:false});
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN});
 const ctx=await browser.newContext({viewport:{width:1360,height:980}});
 const page=await ctx.newPage(),errors=[],external=[];
 const observe=p=>{p.setDefaultTimeout(5000);p.on('pageerror',e=>errors.push(e.message));p.on('request',r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).hostname!=='127.0.0.1')external.push(r.url())})};
 observe(page);
 const button=(p,name)=>p.getByRole('button',{name,exact:true}).click();
 const click=name=>button(page,name);
 const shot=async name=>{if(process.env.ECO_SCREENSHOTS)await page.screenshot({path:join(process.env.ECO_SCREENSHOTS,name+'.png'),fullPage:true})};
 try{
  await page.goto(app.address+'/?view=network');
  await click('Wake limits');
  await page.getByLabel('Queue quietly and enforce these limits').check();
  await page.getByLabel('Per thread per day').fill('2');
  await click('Save wake limits');await page.getByText('Wake limits saved.').waitFor();
  await page.reload();await click('Wake limits');
  assert.equal(await page.getByLabel('Per thread per day').inputValue(),'2');
  await page.getByText('No eligible messages are waiting.').waitFor();
  // No real sessions. Exercise the review and cancel/confirm path against one
  // simulated held receipt. The real owner endpoints run in feature-delivery.
  const approval={id:'room',messageId:'message',requestId:'request',key:'key'};
  const item={approval,from:{title:'API review',alias:'claude1'},to:{title:'Retry tests',alias:'codex1'},
    text:'<button>Untrusted question</button>',room:'Checkout',destination:'main',reason:'Quiet interval',at:new Date().toISOString()};
  const attempts=[];
  await page.route('**/api/ecosystem/held-wakes',r=>r.fulfill({json:attempts.length?
    {total:0,items:[]}:{total:1,items:[item]}}));
  await page.route('**/api/ecosystem/allow-wake',r=>{
    attempts.push(r.request().postDataJSON());
    return r.fulfill({json:{state:'pending',policy:{enabled:true,reserved:1,suppressed:1,remaining:23}}});
  });
  await click('Refresh held messages');
  await page.locator('.eco-held summary').click();
  assert.equal(await page.locator('.eco-held blockquote').textContent(),item.text);
  assert.equal(await page.locator('.eco-held blockquote button').count(),0);
  page.once('dialog',d=>d.dismiss());
  await click('Allow one wake');
  assert.equal(attempts.length,0);
  await shot('wake-limits');
  page.once('dialog',d=>d.accept());
  await click('Allow one wake');
  await page.getByText(/Notification pending/).waitFor();
  assert.deepEqual(attempts,[approval]);
  assert.equal(await page.getByLabel('Per thread per day').inputValue(),'2');
  assert.equal(await page.locator('.eco-held details').count(),0);
  await click('Interoperability');
  const download=page.waitForEvent('download');await click('Download A2UI JSON');
  const f=await download;await page.getByLabel('Choose JSON').setInputFiles(await f.path());
  await page.locator('.eco article').getByText('AgentSpaces connection report').waitFor();
  await click('Partner spaces');
  await page.getByLabel('Space name').fill('Northwind · Interface review');
  await page.getByLabel('Shared purpose').fill('Review the public field names and flag unresolved changes.');
  await click('Create private space');
  await page.getByLabel('Guest label').fill('Review team');
  await page.getByLabel('Permission',{exact:true}).selectOption('contributor');await click('Create guest preview');
  const url=await page.getByText('Open guest preview').getAttribute('href');
  const guest=await browser.newPage({viewport:{width:390,height:820}});observe(guest);await guest.goto(url);
  await button(guest,'Join space');await guest.getByLabel('Message for review').fill('Does the sample include a timestamp?');
  await button(guest,'Submit for review');await guest.locator('#receipts article').waitFor();
  await click('Refresh receipts');await page.getByText('Does the sample include a timestamp?').waitFor();
  await shot('partner-space');await click('Publish to all guests');
  await page.getByText('No confirmed views').waitFor();await guest.reload();await button(guest,'Mark seen');
  await guest.locator('#feed small').getByText(/Seen/).waitFor();
  await click('Refresh receipts');await page.getByText(/Marked seen by Review team/).waitFor();
  await page.setViewportSize({width:390,height:820});await shot('partner-small');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await click('Revoke access');await page.getByText(/contributor · revoked/).waitFor();
  await guest.reload();await guest.locator('[role=status]').filter({hasText:/access|unavailable|expired/i}).waitFor();
  await click('Synced folders');await page.getByText('Follow a synced project').waitFor();
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log('PASS persisted limits, A2UI file, owner and guest review, seen receipt, revocation, small screen and no external requests');
 }catch(err){console.error(errors,(await page.locator('.eco').innerText().catch(()=>'' )).slice(0,800));throw err}
}finally{await browser?.close();await app?.close();rmSync(root,{recursive:true,force:true});if(workspace)rmSync(workspace,{recursive:true,force:true})}
