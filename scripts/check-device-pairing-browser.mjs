// Run the packaged dialog in Chromium with a fake preload. No real addresses,
// storage, native clipboard, companion or model are used.
import assert from 'node:assert/strict';
import {join} from 'node:path';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright-core');
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
try{
  const page=await browser.newPage({viewport:{width:580,height:640}});
  page.setDefaultTimeout(7000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await page.route('**/*',route=>{
    if(route.request().url().startsWith('file:'))return route.continue();
    errors.push('Unexpected outbound request');
    return route.abort();
  });
  await page.addInitScript(()=>{
    const address='192.168.10.8';
    const host={enabled:false,online:false,interfaces:[{address,label:'Private Wi-Fi'}],
      devices:[],pending:null,inviteExpiresAt:0};
    const client={pending:null,devices:[]};
    const viewer={id:'viewer',label:'Travel laptop',code:'007123',address};
    const calls=[];
    window.test={host,client,viewer,calls};
    window.companionLink={
      async status(){calls.push(['ssh']);return {saved:null};},
      async pairHost({action,address,id,code}){
        calls.push(['host',action]);
        switch(action){
          case 'status':return structuredClone(host);
          case 'enable':
            if(address!==host.interfaces[0].address)throw Error('wrong interface');
            Object.assign(host,{enabled:true,online:true,address,quicAvailable:true});break;
          case 'invite':host.inviteExpiresAt=Date.now()+300000;return {expiresAt:host.inviteExpiresAt};
          case 'cancel':host.pending=null;host.inviteExpiresAt=0;break;
          case 'approve':
            if(host.pending?.id!==id||host.pending.code!==code)throw Error('wrong code or computer');
            host.devices=[{id,label:host.pending.label}];host.pending=null;break;
          case 'revoke':host.devices=host.devices.filter(d=>d.id!==id);break;
          case 'disable':host.enabled=host.online=false;break;
          default:throw Error('unexpected host action');
        }
        return structuredClone(host);
      },
      async copyInvite(...args){calls.push(['copy',args.length]);return {ok:true};},
      async pairClient({action,invitation,label,id}){
        calls.push(['client',action]);
        switch(action){
          case 'status':return structuredClone(client);
          case 'pair':
            if(invitation!=='AS1.fiction'||label!==viewer.label)return {error:'Ask for a fresh invitation.'};
            client.pending={...viewer,expiresAt:Date.now()+300000};
            return structuredClone(client.pending);
          case 'confirm':
            if(!window.approved)return {state:'pending',id};
            client.devices=[{id,label:viewer.label,address}];client.pending=null;return {state:'paired',id};
          case 'cancel':client.pending=null;break;
          case 'forget':client.devices=client.devices.filter(d=>d.id!==id);break;
          default:throw Error('unexpected viewer action');
        }
        return structuredClone(client);
      },
      async openDevice(id){
        calls.push(['open',id]);
        if(!window.online)return {error:'The other computer is offline.'};
        return {connected:true};
      }
    };
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  const click=name=>button(name).click();
  const capture=async name=>{
    await page.evaluate(()=>document.fonts.ready);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if(process.env.SETUP_SCREENSHOTS)
      await page.screenshot({path:join(process.env.SETUP_SCREENSHOTS,'pairing-'+name+'.png'),fullPage:true});
  };
  await page.goto(new URL('../ui/companion-link.html',import.meta.url).href);
  await button('Share this workspace').waitFor();
  await capture('home');
  assert.equal(await page.getByRole('status').isVisible(),false);
  assert.deepEqual(await page.evaluate(()=>window.test.calls.map(c=>c[1])),['status','status']);
  await click('Use SSH');
  await page.getByLabel('Computer name or link').waitFor();
  await click('Back');
  await click('Share this workspace');
  await capture('network');
  assert.equal(await page.evaluate(()=>window.test.host.enabled),false);
  await click('Turn on sharing');
  await page.getByText('This computer supports QUIC. Desktop uses TLS when QUIC can’t connect.').waitFor();
  await click('Create invitation');
  await click('Copy invitation');
  await capture('invitation');
  assert.deepEqual(await page.evaluate(()=>window.test.calls.find(c=>c[0]==='copy')),['copy',0]);
  await page.evaluate(()=>{
    const {host,viewer}=window.test;
    host.pending={...viewer,expiresAt:host.inviteExpiresAt};
    host.inviteExpiresAt=0;
  });
  await button('Codes match, approve').waitFor();
  await capture('approve');
  assert.match(await page.locator('body').innerText(),/007123/);
  assert.equal(await page.evaluate(()=>window.test.host.devices.length),0);
  await click('Codes match, approve');
  // Available transport and actual traffic are separate. Approval alone does
  // not show a transfer, including for hosts running the previous version.
  assert.equal(await page.locator('#trusted .transfer').count(),0);
  await page.evaluate(()=>Object.assign(window.test.host.devices[0],{connected:true,transport:'quic'}));
  await click('Refresh approved computers');
  await page.locator('#trusted').getByText('Last transfer via QUIC').waitFor();
  await capture('trusted');
  await page.evaluate(()=>{
    const {host}=window.test;
    host.quicAvailable=false;
    Object.assign(host.devices[0],{connected:false,transport:'tls'});
  });
  await click('Refresh approved computers');
  await page.getByText('QUIC is unavailable here. Computers can still connect securely over TLS.').waitFor();
  await page.locator('#trusted').getByText('Last transfer via TLS').waitFor();
  assert.equal(await page.locator('#trusted').getByText('Connected',{exact:true}).count(),0);
  await page.setViewportSize({width:325,height:540});
  await capture('fallback');
  await page.setViewportSize({width:580,height:640});
  await page.evaluate(()=>{
    delete window.test.host.quicAvailable;
    delete window.test.host.devices[0].transport;
  });
  await click('Refresh approved computers');
  await page.locator('#listening .route').waitFor({state:'detached'});
  assert.equal(await page.locator('#trusted .transfer').count(),0);
  await click('Revoke');
  assert.equal(await page.evaluate(()=>window.test.host.devices.length),1);
  await click('Revoke access');
  assert.equal(await page.evaluate(()=>window.test.host.devices.length),0);
  await click('Turn off sharing');
  await click('Turn off');
  await click('Back');
  await page.evaluate(()=>{window.test.host.enabled=true;});
  await click('Share this workspace');
  await page.getByText('Sharing is offline.').waitFor();
  await click('Try again');
  await button('Create invitation').waitFor();
  assert.equal(await page.evaluate(()=>window.test.host.online),true);
  await click('Turn off sharing');
  await click('Turn off');
  await click('Back');
  await page.evaluate(()=>{window.test.host.interfaces=[];});
  await click('Share this workspace');
  await page.getByText('Join a private network and check again.').waitFor();
  assert.equal(await button('Turn on sharing').count(),0);
  await page.evaluate(()=>{
    const {host,viewer}=window.test;
    host.enabled=host.online=true;
    host.pending={...viewer,expiresAt:Date.now()+300000};
  });
  await click('Try again');
  await click('Decline');
  assert.equal(await page.evaluate(()=>window.test.host.pending),null);
  await click('Back');
  await page.evaluate(()=>{window.test.host.inviteExpiresAt=Date.now()+900;});
  await click('Share this workspace');
  await button('Start over').waitFor();
  assert.equal(await button('Copy invitation').count(),0);
  await click('Start over');
  await click('Back');
  await click('Use an invitation');
  await page.getByLabel('Name for this computer').fill('Travel laptop');
  const invite=page.getByLabel('Invitation code');
  await invite.fill('expired');
  await click('Request access');
  await page.getByText('Ask for a fresh invitation.').waitFor();
  assert.equal(await invite.inputValue(),'');
  await invite.fill('AS1.fiction');
  await capture('join');
  assert.equal(await page.getByRole('alert').isVisible(),false);
  await click('Request access');
  await page.getByText('007123').waitFor();
  assert.equal(await invite.inputValue(),'');
  await capture('waiting');
  await page.evaluate(()=>window.approved=true);
  await button('Open workspace').waitFor();
  assert.equal(await page.evaluate(()=>window.test.calls.some(c=>c[0]==='open')),false);
  await click('Open workspace');
  await page.getByText('The other computer is offline.').waitFor();
  await page.evaluate(()=>{window.online=true;window.test.client.devices[0].transport='tls';});
  await click('Try again');
  await page.getByText('Last transfer via TLS (secure fallback).').waitFor();
  await click('Choose a computer');
  await page.locator('#workspaces').getByText('Last transfer via TLS').waitFor();
  await capture('saved');
  await page.evaluate(()=>window.test.client.devices[0].transport='quic');
  await click('Open');
  await page.getByText('Last transfer via QUIC.').waitFor();
  await click('Choose a computer');
  await page.locator('#workspaces').getByText('Last transfer via QUIC').waitFor();
  await click('Forget');
  await click('Forget workspace');
  assert.deepEqual(await page.evaluate(()=>window.test.client.devices),[]);
  await page.evaluate(()=>window.test.host.unavailable=true);
  await click('Use an invitation');
  await click('Back');
  await button('Use an invitation').waitFor();
  assert.equal(await button('Share this workspace').count(),0);
  await page.setViewportSize({width:325,height:540});
  await capture('client-only');
  assert.deepEqual(errors,[]);
  console.log('Passed local-only pairing, owner approval, decline, expiry, offline interface, copy, revocation, explicit retry, reconnect, forget, viewer-only and SSH routing checks.');
}finally{await browser.close();}
