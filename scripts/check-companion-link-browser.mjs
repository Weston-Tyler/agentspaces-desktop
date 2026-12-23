// Standalone file-only test. Use a fake preload so no SSH process or real
// companion, address store, clipboard, provider or native chat is involved.
import assert from 'node:assert/strict';
import {join} from 'node:path';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core');
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
try {
  const page=await browser.newPage({viewport:{width:580,height:640}});
  page.setDefaultTimeout(3500);
  const errors=[],network=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await page.route('**/*',route=>{
    if(route.request().url().startsWith('file:'))return route.continue();
    network.push(route.request().url());
    return route.abort();
  });
  await page.addInitScript(()=>{
    const calls=window.calls=[];
    window.companionLink={
      async status(){calls.push('status');return {saved:'studio'};},
      async forget(){calls.push('forget');return {ok:true};},
      async preview(input){
        calls.push(['preview',input]);
        if(input==='studio'||input==='agentspaces://connect/studio')
          return {host:'studio',link:'agentspaces://connect/studio'};
        if(input==='long')return {host:'x'.repeat(92),link:'agentspaces://connect/'+'x'.repeat(92)};
        return {error:'Enter a computer name or an AgentSpaces link.'};
      },
      async copy(host){calls.push(['copy',host]);return {ok:true};},
      async connect(host,remember){
        calls.push(['connect',host,remember]);
        return new Promise(resolve=>{window.finish=resolve;});
      }
    };
  });
  const url=new URL('../ui/companion-link.html',import.meta.url).href;
  const button=name=>page.getByRole('button',{name,exact:true});
  const calls=()=>page.evaluate(()=>window.calls);
  const capture=async name=>{
    await page.evaluate(()=>document.fonts.ready);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if(process.env.SETUP_SCREENSHOTS)
      await page.screenshot({path:join(process.env.SETUP_SCREENSHOTS,'computer-'+name+'.png'),fullPage:true});
  };
  const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight));
  await page.goto(url);
  const field=page.getByRole('textbox',{name:'Computer name or link'});
  await button('Forget').waitFor();
  assert.equal(await field.inputValue(),'studio');
  assert.deepEqual(await calls(),['status']);
  await capture('saved');
  await fits();
  await button('Forget').click();
  assert.equal(await field.inputValue(),'');
  await field.fill('https://example.org/');
  await field.press('Enter');
  await page.getByText('Enter a computer name or an AgentSpaces link.').waitFor();
  await field.fill('agentspaces://connect/studio');
  await capture('address');
  await button('Review address').click();
  const remember=page.getByRole('checkbox',{name:'Remember this computer'});
  assert.equal(await remember.isChecked(),false);
  await button('Copy link').click();
  await page.getByText(/Link copied/).waitFor();
  assert.equal((await calls()).filter(a=>a[0]==='connect').length,0);
  await button('Edit address').click();
  await field.fill('long');
  await button('Review address').click();
  await page.setViewportSize({width:325,height:540});
  await capture('narrow');
  await button('Edit address').click();
  await field.fill('studio');
  await page.setViewportSize({width:580,height:640});
  await button('Review address').click();
  await remember.check();
  await capture('confirm');
  await fits();
  await button('Connect').click();
  await page.getByText('Connecting…',{exact:true}).waitFor();
  assert.equal(await button('Edit address').isDisabled(),true);
  await page.keyboard.press('Enter');
  assert.deepEqual((await calls()).filter(a=>a[0]==='connect'),[['connect','studio',true]]);
  await page.evaluate(()=>window.finish({error:'Check that your computer is online and try again.'}));
  await button('Try again').waitFor();
  await page.getByText('Check that your computer is online and try again.').waitFor();
  await capture('retry');
  await remember.uncheck();
  await button('Try again').click();
  await page.evaluate(()=>window.finish({connected:true}));
  await page.getByRole('heading',{name:'Workspace connected.'}).waitFor();
  assert.deepEqual(await calls(),['status','forget',['preview','https://example.org/'],['preview','agentspaces://connect/studio'],
    ['copy','studio'],['preview','long'],['preview','studio'],['connect','studio',true],['connect','studio',false]]);
  await button('Choose a computer').click();
  await button('Forget').waitFor();
  assert.equal(await field.inputValue(),'studio');
  assert.equal((await calls()).filter(a=>a[0]==='connect').length,2);
  await button('Review address').click();
  assert.equal(await remember.isVisible(),false);
  await page.getByText(/already saved/).waitFor();
  await button('Edit address').click();
  await page.evaluate(()=>{window.companionLink.preview=async()=>{throw Error('PRIVATE');};});
  await button('Review address').click();
  await page.getByRole('alert').waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(),/PRIVATE/);
  await page.locator('summary').click();
  await page.locator('details').getByText(/Tailscale/).first().waitFor();
  assert.deepEqual(network,[]);
  assert.deepEqual(errors,[]);
  console.log('Passed local address, no automatic contact, forget, review, copy, long host, explicit retry, duplicate suppression, success, guide and private error checks.');
}finally{await browser.close();}
