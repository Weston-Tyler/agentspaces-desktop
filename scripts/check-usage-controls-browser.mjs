// Isolated owner dialog, local HTTP, no provider traffic.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../app/store.mjs';
import {Engine} from '../app/engine.mjs';
import {FabricAdapter} from '../app/fabric.mjs';
import {startServer} from '../app/server.mjs';
import {changeUsageControls} from '../app/usage-controls.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core');
const root=mkdtempSync(join(tmpdir(),'as-usage-'));
let browser,server;
try{
  const make=()=>new Engine(new Store(root),new FabricAdapter({stateRoot:root}));
  const engine=make();
  server=await startServer({root,port:0,engine,backgroundNative:false});
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  const page=await browser.newPage({viewport:{width:1160,height:820}});
  const errors=[],calls=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(/\/api\/(ask\/answer|agent\/message|headless\/launch)/.test(r.url()))calls.push(r.url());});
  page.setDefaultTimeout(5000);
  await page.goto(server.address);
  await page.locator('button[data-page="usage"]').first().click();
  const panel=page.getByRole('region',{name:'Daily model limits'});
  await panel.waitFor();
  const badge=panel.getByRole('status'),save=panel.getByRole('button',{name:'Save limits'});
  const total=panel.getByLabel('All calls',{exact:true});
  assert.equal(await total.inputValue(),'');
  await total.fill('5');
  await panel.getByLabel('API calls',{exact:true}).fill('0');
  await panel.getByLabel('Output tokens',{exact:true}).fill('8000');
  await save.click();
  await badge.filter({hasText:'saved'}).waitFor();
  assert.deepEqual(make().snapshot().usageControls.settings,{dailyCalls:5,dailyPaidCalls:0,dailyOutputTokens:8000});
  changeUsageControls(engine,{dailyCalls:2});
  await total.fill('15');await save.click();
  await badge.filter({hasText:'changed'}).waitFor();
  assert.equal(engine.snapshot().usageControls.settings.dailyCalls,2);
  await page.setViewportSize({width:390,height:840});
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.deepEqual(calls,[]);assert.deepEqual(errors,[]);
  console.log('Saved limits, pause, restart, concurrent edit, mobile width and zero provider calls passed.');
}finally{
  await browser?.close();await server?.close();
  rmSync(root,{recursive:true,force:true});
}
