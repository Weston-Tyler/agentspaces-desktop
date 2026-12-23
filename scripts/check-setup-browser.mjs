// Real loopback server, disposable profile, fake provider binaries/installers.
// No access to native conversations, account login, API keys or running Desktop.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../app/store.mjs';
import {Engine} from '../app/engine.mjs';
import {FabricAdapter} from '../app/fabric.mjs';
import {startServer} from '../app/server.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core');
const root=mkdtempSync(join(tmpdir(),'as-setup-browser-')), calls=[],errors=[],requests=[];
let installed=[],fail=true,app,browser;
async function start(){
  const engine=new Engine(new Store(root),new FabricAdapter({stateRoot:root}));
  engine.probe=async host=>{
    assert.equal(host,'local');
    return engine.tools=['codex','claude'].map(provider=>({provider,host,installed:installed.includes(provider),readAdapterCompatible:true}));
  };
  engine.nativeFactory=()=>({async open(){},async discover(){return {sessions:[],cursor:null};},close(){}});
  await engine.probe('local');
  app=await startServer({root,engine,port:0,desktopDiscovery:true,backgroundNative:false,
    localAntigravity:{testPlatform:'win32',localAntigravityStatus:()=>({status:installed.includes('antigravity')?'available':'missing',available:installed.includes('antigravity'),surfaces:installed.includes('antigravity')?['cli','app']:[]})},
    automaticInstallLocal:async({config})=>{
      calls.push(config.provider);
      if(fail)throw Error('PRIVATE');
      return {status:'native-config-installed'};
    }});
  await app.desktopDiscovery.promise;
}
try{
  await start();
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  const page=await browser.newPage({viewport:{width:1220,height:830}});
  page.setDefaultTimeout(4500);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.method()==='POST')requests.push(new URL(r.url()).pathname);});
  const button=name=>page.getByRole('button',{name,exact:true});
  const heading=name=>page.getByRole('heading',{name,exact:true}).waitFor();
  const capture=async name=>{if(process.env.SETUP_SCREENSHOTS)await page.screenshot({path:join(process.env.SETUP_SCREENSHOTS,name+'.png'),fullPage:true});};
  await page.goto(app.address);
  await heading('Choose your first app.');
  await page.getByText('Install Codex',{exact:true}).waitFor();
  assert.equal(await page.getByRole('link',{name:'Install Antigravity',exact:true}).getAttribute('href'),'https://antigravity.google/docs/getting-started/');
  await capture('no-tools');
  assert.equal(await page.getByText('Connect another computer').count(),0);
  const local=await browser.newPage({userAgent:'Desktop AgentSpacesLocal/1'});
  await local.goto(app.address);
  const link=local.getByRole('link',{name:'Connect another computer'});
  assert.equal(await link.getAttribute('href'),'agentspaces://connect/');
  assert.equal(await link.getAttribute('target'),'_blank');
  await local.close();
  const viewer=await browser.newPage({userAgent:'Desktop AgentSpacesRemote/1'});
  viewer.setDefaultTimeout(5000);
  viewer.on('pageerror',e=>errors.push(e.message));
  await viewer.goto(app.address);
  await viewer.getByText('Remote workspace',{exact:true}).waitFor({state:'attached'});
  assert.equal(await viewer.locator('#navigation [data-page=setup], #navigation [data-page=native]').count(),0);
  assert.equal(await viewer.getByText('Set up an app',{exact:true}).count(),0);
  assert.equal(await viewer.locator('body').getAttribute('data-view'),'coordinator');
  await viewer.locator('#jump-open').click();
  await viewer.locator('#jump-query').fill('terminal');
  assert.equal(await viewer.locator('#jump-items button').count(),0);
  await viewer.close();
  await button('Maybe later').click();
  await heading('Start when you’re ready.');
  assert.doesNotMatch(await page.locator('#view').innerText(),/local-retrieval/);
  await page.reload();
  await heading('Start when you’re ready.');
  await button('Set up an app').click();
  await heading('Choose your first app.');
  installed=['claude','codex','antigravity'];
  await button('Check again').click();
  await button('Set up Claude Code').waitFor();
  await capture('choose');
  for (const width of [360,720,920,1220]){
    await page.setViewportSize({width,height:width===720?540:830});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overflow at '+width);
    if(width===360)await capture('narrow');
  }
  await button('Set up Antigravity App & CLI').click();
  await page.getByText(/Idle chats stay asleep/).waitFor();
  await button('Back').click();
  await button('Set up Claude Code').click();
  await heading('Connect Claude Code.');
  await capture('consent');
  assert.deepEqual(calls,[]);
  await button('Allow and connect').click();
  await page.getByText(/couldn’t finish/).waitFor();
  assert.deepEqual(calls,['claude']);
  fail=false;
  await button('Try again').click();
  await heading('One last check.');
  await capture('confirm');
  await page.reload();
  await heading('One last check.');
  await button('Check for chats').click();
  await page.getByText(/waiting for a chat/i).waitFor();
  await button('Help from my agent').click();
  await page.getByLabel('Instructions for your agent').waitFor();
  assert.match(await page.getByLabel('Instructions for your agent').inputValue(),/Help me set up AgentSpaces/);
  await button('Back').click();
  // Model a new source registration while the user is in the other app.
  // Only the final status read is synthetic. Never inject a live source.
  await page.route('**/api/desktop/setup',async route=>{
    assert.deepEqual(route.request().postDataJSON(),{action:'status'});
    const response=await route.fetch(),data=await response.json();
    data.apps.find(a=>a.provider==='claude').registered=1;
    await route.fulfill({response,json:data});
  },{times:1});
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await heading('Your chat is registered.');
  await page.getByText(/Check each chat to see whether it’s listening/).waitFor();
  await capture('registered');
  await button('Open workspace').click();
  await heading('Portfolio brief');
  await page.reload();
  await heading('Portfolio brief');
  await page.locator("#navigation .nav-more summary").click();
  await page.locator('#navigation [data-page=setup]').click();
  await heading('Connect another app.');
  await button('Maybe later').click();
  await heading('Portfolio brief');
  await page.goto(app.address+'/?view=network');
  await heading('Connections');
  await app.close();app=null;await start();
  await page.goto(app.address);
  await heading('Portfolio brief');
  assert.deepEqual(calls,['claude','claude']);
  assert.equal(app.engine.modelCalls,0);
  assert.deepEqual(errors,[]);
  assert.deepEqual(requests.filter(p=>/ask\/answer|agent\/message|agent\/broadcast|headless\/launch|desktop\/connect-all/.test(p)),[]);
  console.log('Passed fresh launch, install links, redetection, four widths, consent, failed install, retry, agent help, verification, relaunch, skip, deep link, companion restart. No model calls.');
}finally{
  await browser?.close();await app?.close();rmSync(root,{recursive:true,force:true});
}
