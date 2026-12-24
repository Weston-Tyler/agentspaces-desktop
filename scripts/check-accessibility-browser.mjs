// Keyboard-only first launch against a disposable companion. The app detector is
// synthetic. Opening a help screen must never grant access or contact a provider.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Engine} from '../app/engine.mjs';
import {Store} from '../app/store.mjs';
import {FabricAdapter} from '../app/fabric.mjs';
import {startServer} from '../app/server.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core');
const root=mkdtempSync(join(tmpdir(),'as-keyboard-'));
const errors=[],actions=[];
let app,browser,page,cdp;
const press=key=>page.keyboard.press(key);
const button=name=>page.getByRole('button',{name,exact:true});
const focused=locator=>locator.evaluate(el=>el===document.activeElement);
async function expectFocus(locator){
  await locator.waitFor();
  assert.ok(await focused(locator),'Keyboard focus should be on '+locator);
}
async function tabTo(locator){
  await locator.waitFor();
  for(let i=0;i<16;i++){
    if(await focused(locator))return;
    await press('Tab');
  }
  assert.fail('Tab cannot reach '+locator);
}
async function step(title){
  await expectFocus(page.getByRole('heading',{name:title,exact:true,level:1}));
}
async function checkScreen(screen,minControls){
  // Chromium computes names from the same labels exposed to assistive technology.
  const {nodes}=await cdp.send('Accessibility.getFullAXTree');
  const controls=nodes.filter(n=>!n.ignored&&/^(button|link|textbox|searchbox|combobox|checkbox|radio|DisclosureTriangle|dialog)$/.test(n.role.value));
  assert.ok(controls.length>=minControls,screen+' has too few controls exposed to assistive technology');
  assert.deepEqual(controls.filter(n=>!n.name?.value?.trim()).map(n=>n.role.value),[],screen+' contains unnamed controls');
  const layout=await page.evaluate(()=>{
    const modal=document.querySelector('dialog:modal');
    const visible=[...document.querySelectorAll('button,a[href],input,textarea,select,summary,dialog[open]')]
      .filter(el=>el.checkVisibility()&&!el.closest('[inert]')&&(!modal||modal.contains(el)));
    const outside=visible
      .filter(el=>{const box=el.getBoundingClientRect();return box.left< -1||box.right>innerWidth+1;})
      .map(el=>el.id||el.textContent.trim());
    return {overflow:document.documentElement.scrollWidth>innerWidth,outside,visible:visible.length};
  });
  assert.equal(layout.visible,controls.length,screen+' must expose every visible control');
  assert.deepEqual(layout.outside,[],screen+' must keep every control in bounds');
  assert.equal(layout.overflow,false,screen+' must reflow without horizontal scrolling');
}
try{
  const engine=new Engine(new Store(root),new FabricAdapter({stateRoot:root}),{
    nativeFactory:()=>({async open(){},async discover(){return {sessions:[],cursor:null};},close(){}})
  });
  engine.probe=async host=>engine.tools=['codex','claude'].map(provider=>({
    provider,host,installed:provider==='claude',readAdapterCompatible:true
  }));
  await engine.probe('local');
  app=await startServer({root,port:0,engine,desktopDiscovery:true,backgroundNative:false,
    localAntigravity:{testPlatform:'win32',localAntigravityStatus:()=>({status:'missing',available:false,surfaces:[]})},
    automaticInstallLocal:async()=>{errors.push('Unexpected install');throw Error('No consent');}});
  await app.desktopDiscovery.promise;
  assert.match(app.address,/^http:\/\/127\.0\.0\.1:\d+$/);
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||process.env.CHROMIUM_BIN});
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1280,height:820},reducedMotion:'reduce'});
  await context.routeWebSocket('**/*',socket=>{errors.push('Unexpected socket');return socket.close();});
  await context.route('**/*',route=>{
    const request=route.request(),{origin,pathname}=new URL(request.url());
    if(origin!==app.address||(!['GET','HEAD'].includes(request.method())&&pathname!=='/api/desktop/setup')){
      errors.push('Unexpected request '+pathname);
      return route.abort();
    }
    if(request.method()==='POST'){
      const {action}=request.postDataJSON();
      actions.push(action);
      if(!['status','later'].includes(action)){errors.push('Unexpected setup action '+action);return route.abort();}
    }
    return route.continue();
  });
  page=await context.newPage();
  cdp=await context.newCDPSession(page);
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(6500);
  await page.goto(app.address);
  await step('Choose your first app.');
  await checkScreen('First run',7);
  await page.getByRole('link',{name:'Install Codex',exact:true}).waitFor();
  // Magnify the actual UI and verify the change took effect before measuring.
  const intro=page.locator('.setup-intro');
  const before=(await intro.boundingBox()).height;
  await page.evaluate(()=>document.body.style.zoom='1.25');
  assert.ok((await intro.boundingBox()).height>=before*1.2);
  await checkScreen('First run at 125% zoom',7);
  await page.evaluate(()=>document.body.style.zoom='');
  await page.setViewportSize({width:320,height:640});
  await checkScreen('First run at 320px',7);
  await tabTo(button('Set up Claude Code'));
  await press('Enter');
  await step('Connect Claude Code.');
  await checkScreen('Consent at 320px',4);
  await press('Tab');
  await expectFocus(button('Allow and connect'));
  await press('Tab');
  await expectFocus(button('Back'));
  await press('Tab');
  await expectFocus(button('Help from my agent'));
  await press('Space');
  await step('Let your agent help.');
  const guide=page.getByRole('textbox',{name:'Instructions for your agent'});
  await guide.waitFor();
  await checkScreen('Help at 320px',4);
  await press('Tab');
  await expectFocus(guide);
  assert.ok(await guide.evaluate(field=>field.readOnly));
  assert.match(await guide.inputValue(),/Help me set up AgentSpaces/);
  await tabTo(button('Back'));
  await press('Enter');
  await step('Connect Claude Code.');
  await tabTo(button('Maybe later'));
  await press('Enter');
  await page.getByRole('heading',{name:'Start when you’re ready.'}).waitFor();
  await checkScreen('Workspace at 320px',4);
  const menu=button('Open navigation'),find=button('Find a page');
  await tabTo(menu);
  await press('Enter');
  await expectFocus(find);
  assert.equal(await menu.getAttribute('aria-expanded'),'true');
  assert.ok(await page.locator('main').evaluate(m=>m.inert));
  await checkScreen('Navigation at 320px',12);
  await press('Shift+Tab');
  await expectFocus(page.getByRole('link',{name:'AgentSpaces Desktop home'}));
  await press('Shift+Tab');
  await expectFocus(page.locator('#navigation :is(button,a,summary):visible').last());
  await press('Tab');
  await expectFocus(page.getByRole('link',{name:'AgentSpaces Desktop home'}));
  await press('Escape');
  await expectFocus(menu);
  assert.equal(await menu.getAttribute('aria-expanded'),'false');
  await press('Control+k');
  await expectFocus(page.getByRole('searchbox',{name:'Find a page'}));
  await page.keyboard.type('onboarding');
  await checkScreen('Page search at 320px',4);
  await press('ArrowDown');
  await expectFocus(button('Set up apps'));
  await press('Enter');
  await step('Choose your first app.');
  assert.equal(await page.getByRole('dialog').count(),0);
  assert.equal(actions.filter(action=>action==='later').length,1);
  assert.equal(engine.modelCalls,0);
  assert.deepEqual(errors,[]);
  console.log('PASS first-run keyboard and accessibility checks');
}finally{
  await browser?.close();
  await app?.close();
  rmSync(root,{recursive:true,force:true});
}
