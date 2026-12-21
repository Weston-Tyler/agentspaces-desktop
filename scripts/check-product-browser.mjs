// Disposable two-project acceptance run. Never attach to an installed companion.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../app/store.mjs';
import {Engine} from '../app/engine.mjs';
import {FabricAdapter} from '../app/fabric.mjs';
import {startServer} from '../app/server.mjs';
import {loadWorkspaceFixture} from '../app/workspace-fixture.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core');
import {initializeRelay,openRelay} from '../app/local-relay.mjs';
import {loadOrCreateIdentity} from '../app/agentspaces-node.mjs';

const root=mkdtempSync(join(tmpdir(),'as-product-test-')), stateRoot=join(root,'state');
let app,relay,browser,fixtureRoot;
try {
  const engine=new Engine(new Store(stateRoot),new FabricAdapter({stateRoot}));
  await loadWorkspaceFixture(engine);
  fixtureRoot=engine.workspace.index.profile.roots.local[0];
  const identity=loadOrCreateIdentity(join(stateRoot,'fabric-keys'));
  initializeRelay(join(root,'hub'),[identity.peerId]);
  relay=await openRelay(join(root,'hub'));
  app=await startServer({root:stateRoot,port:0,engine});
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN});
  const page=await browser.newPage({viewport:{width:1280,height:920}});
  page.setDefaultTimeout(6000);
  const errors=[],unexpected=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{
    if (!r.url().startsWith(app.address+'/')||/\/api\/(ask\/answer|agent\/message|agent\/broadcast|headless\/launch)/.test(r.url()))
      unexpected.push(r.url());
  });
  await page.goto(app.address+'/?view=coordinator');
  await page.getByRole('heading',{name:'Portfolio brief'}).waitFor();
  await page.keyboard.press('Control+k');
  await page.locator('#jump-query').fill('approvals');
  await page.keyboard.press('Enter');
  await page.locator('body[data-view=decisions]').waitFor();
  await page.setViewportSize({width:375,height:740});
  await page.locator('#nav-open').click();
  await page.locator('#navigation.shown').waitFor();
  assert.ok(await page.locator('main').evaluate(m=>m.inert));
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#nav-open').evaluate(b=>b===document.activeElement));
  await page.locator('#nav-open').click();
  await page.locator('#jump-open').click();
  await page.locator('#jump-query').fill('settings');
  await page.locator('#jump-items button').first().click();
  await page.locator('#fabric-form').waitFor();
  assert.equal(await page.locator('main').evaluate(m=>m.inert),false);
  const form=page.locator('#fabric-form');
  await form.locator('[name=scheme]').selectOption('tls');
  for (const name of ['port','groupId','seedPeerId','signedFounding'])
    await form.locator('[name='+name+']').fill(String(relay.connection[name]));
  const reply=page.waitForResponse(r=>r.url().endsWith('/api/fabric/connect'));
  await form.getByRole('button',{name:'Connect local seed'}).click();
  const result=await reply;
  assert.equal(result.status(),200,await result.text());
  await page.waitForFunction(()=>!!document.querySelector('body[data-view=settings]'));
  for(let i=0;i<80&&!relay.members().length;i++)await page.waitForTimeout(40);
  assert.deepEqual(relay.members(),[identity.peerId]);
  await page.locator('#nav-open').click();
  await page.locator('#navigation .nav-more summary').click();
  await page.locator('nav button[data-page=help]').click();
  await page.locator('.help-link[data-page=network]').click();
  await page.locator('body[data-view=network]').waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  console.log('PASS keyboard search, drawer focus, mobile help, signed first connection, allowlisted membership and no external requests');
} finally {
  await browser?.close();await app?.close();relay?.close();
  if(fixtureRoot)rmSync(fixtureRoot,{recursive:true,force:true});rmSync(root,{recursive:true,force:true});
}
