// The isolated preload owns trust records, the invitation clipboard and network
// access. This dialog keeps only the current view and opaque device references.
if(api?.pairClient){
  const el=byId;
  const host=(action,options)=>api.pairHost?.({action,...options})??{unavailable:true};
  const client=(action,options)=>api.pairClient({action,...options});
  let interval,poll,waiting=0,running=false;
  const retry=el('retry');
  const main=document.querySelector('main');
  function stopWaiting(){
    clearInterval(interval);
    clearTimeout(poll);
    waiting++;
  }
  function clearNotice(){
    notice();
    retry.hidden=true;
    retry.onclick=null;
  }
  function screen(name,back){
    stopWaiting();
    clearNotice();
    show('pairing');
    el('invitation').value='';
    el('code').textContent='';
    el('pair-back').hidden=!back;
    el('pair-back').onclick=back||null;
    const view=el('pair-'+name);
    for(const panel of document.querySelectorAll('#pairing>div'))panel.hidden=panel!==view;
    const title=view.querySelector('h1');
    title.tabIndex=-1;
    title.focus({preventScroll:true});
    window.scrollTo(0,0);
  }
  function failure(message,again){
    notice(message||'Desktop could not finish this step. Please try again.',true);
    retry.hidden=!again;
    retry.onclick=again||null;
    el('error').scrollIntoView({block:'nearest'});
  }
  async function act(operation,accept,again,progress){
    if(running)return;
    running=true;
    clearNotice();
    if(progress)notice(progress);
    main.inert=true;
    try{
      const result=await operation();
      main.inert=false;
      if(!result||result.error)failure(result?.error,again);
      else{notice();accept(result);}
    }catch{failure(null,again);}
    finally{main.inert=false;running=false;}
  }
  // A ready listener does not say which route carried a particular transfer.
  function lastTransfer(device){
    if(device?.transport==='quic')return 'Last transfer via QUIC';
    if(device?.transport==='tls')return 'Last transfer via TLS';
    return '';
  }
  function machineList(id,title,devices,isHost){
    const list=el(id);
    list.replaceChildren();
    if(!devices?.length)return;
    const heading=document.createElement('h2');
    heading.textContent=title;
    const row=document.createElement('div');
    row.className='machine-heading';
    row.append(heading);
    if(isHost){
      const refresh=document.createElement('button');
      refresh.className='text';
      refresh.textContent='Refresh';
      refresh.setAttribute('aria-label','Refresh approved computers');
      refresh.onclick=manage;
      row.append(refresh);
    }
    list.append(row);
    for(const device of devices){
      const item=document.createElement('div');
      item.className='machine';
      const info=document.createElement('div');
      const name=document.createElement('strong');
      name.textContent=isHost?device.label:device.address;
      const description=document.createElement('small');
      description.textContent=isHost?(device.connected?'Connected':'Approved'):'This computer · '+device.label;
      info.append(name,description);
      const route=lastTransfer(device);
      if(route){
        const transfer=document.createElement('small');
        transfer.className='transfer';
        transfer.textContent=route;
        info.append(transfer);
      }
      item.append(info);
      const add=(text,click,style)=>{
        const button=document.createElement('button');
        button.textContent=text;
        button.className=style;
        button.onclick=click;
        item.append(button);
      };
      if(isHost)add('Revoke',()=>question('Revoke access?',device.label+' will lose access to this workspace and need a new invitation to reconnect.',
        'Revoke access',()=>host('revoke',{id:device.id}),manage),'text');
      else{
        add('Forget',()=>question('Forget workspace?','Remove the saved connection to '+device.address+'. To revoke access, also remove this computer on the host.',
          'Forget workspace',()=>client('forget',{id:device.id}),home),'text');
        add('Open',()=>openDevice(device.id),'primary');
      }
      list.append(item);
    }
  }
  function question(title,detail,action,operation,back){
    screen('question');
    el('question-title').textContent=title;
    el('question-detail').textContent=detail;
    el('cancel-change').onclick=back;
    el('confirm-change').textContent=action;
    el('confirm-change').onclick=()=>act(operation,()=>queueMicrotask(back));
  }
  function home(){
    screen('home');
    el('manage').hidden=true;
    el('workspaces').replaceChildren();
    act(()=>Promise.allSettled([client('status'),host('status')]),results=>{
      const [viewer,owner]=results.map(r=>r.value);
      if(viewer?.pending){compare(viewer.pending,false);return;}
      machineList('workspaces','Saved workspaces',viewer?.devices,false);
      if(owner&&!owner.error&&!owner.unavailable){
        el('manage').hidden=false;
        el('sharing-summary').textContent=owner.pending?'Review a pairing request.':
          owner.enabled?'Manage sharing and approved computers.':'Invite a computer on your private network.';
      }
      if(!viewer||!owner||viewer.error||owner.error)
        failure(viewer?.error||owner?.error||'Some computer settings are unavailable.',home);
    },home,'Checking saved computers…');
  }
  function manage(){
    act(()=>host('status'),hostScreen,manage);
  }
  function hostScreen(state){
    if(state.unavailable){queueMicrotask(home);return;}
    if(state.pending){compare(state.pending,true);return;}
    if(state.inviteExpiresAt>Date.now()){invite(state.inviteExpiresAt);return;}
    screen('host',home);
    el('network').hidden=state.enabled;
    el('sharing').hidden=!state.enabled;
    el('host-title').textContent=state.enabled?(state.online?'Sharing is on.':'Sharing is offline.'):'Share this workspace.';
    if(state.enabled){
      el('listening').textContent=state.online?
        'Available on '+state.address+'. Invite only computers you control. They can read this workspace, send messages and update work.':
        'Reconnect to the network for '+state.address+' and check again. To change networks, turn off sharing first.';
      if(state.online&&typeof state.quicAvailable==='boolean'){
        const route=document.createElement('small');
        route.className='route';
        route.textContent=state.quicAvailable?
          'This computer supports QUIC. Desktop uses TLS when QUIC can’t connect.':
          'QUIC is unavailable here. Computers can still connect securely over TLS.';
        el('listening').append(route);
      }
      el('invite').hidden=!state.online;
      if(!state.online){
        const reconnect=()=>act(()=>host('enable',{address:state.address}),hostScreen,reconnect,'Reconnecting on the same network…');
        failure('The selected network is unavailable.',reconnect);
      }
    }else{
      const options=el('interface');
      options.replaceChildren();
      if(state.interfaces.length>1)options.add(new Option('Choose a trusted network',''));
      for(const {label,address} of state.interfaces){
        options.add(new Option(label+' · '+address,address));
      }
      el('enable').hidden=options.disabled=!options.length;
      if(!options.length){
        options.add(new Option('No private network available',''));
        failure('Join a private network and check again.',manage);
      }
    }
    machineList('trusted','Approved computers',state.devices,true);
  }
  function invite(expiresAt){
    screen('invite');
    watch(expiresAt,cancelInvite,()=>host('status'),state=>{
      if(!state.pending&&state.inviteExpiresAt===expiresAt)return false;
      hostScreen(state);
      return true;
    });
  }
  function compare(request,owner){
    screen('code');
    const {id,label,address,code,expiresAt}=request;
    el('peer').textContent=owner?label:label+' · '+address;
    el('code').textContent=code;
    el('code-help').textContent=owner?
      'Only approve your own device if both codes match. It can read this workspace, send messages, update work and use your provider allowance.':
      'Check this code on the computer with your workspace. Approve there only if the two codes match.';
    el('owner-actions').hidden=!owner;
    el('client-actions').hidden=owner;
    if(owner){
      el('approve').onclick=()=>act(()=>host('approve',{id,code}),hostScreen,manage);
      watch(expiresAt,cancelInvite);
    }else{
      watch(expiresAt,cancelRequest,()=>client('confirm',{id}),result=>{
        if(result.state==='pending')return false;
        if(result.state!=='paired'||result.id!==id)throw Error();
        screen('ready',home);
        el('approved-workspace').textContent='This computer can now open the workspace at '+address+'.';
        el('open-workspace').onclick=()=>openDevice(id);
        return true;
      });
    }
  }
  // Only an active invitation or approval waits for the peer. Stop when the
  // screen changes, ignore stale responses and never open a workspace on a timer.
  function watch(expiresAt,restart,check,accept){
    const token=waiting;
    const clock=document.querySelector('#pairing>div:not([hidden]) .countdown');
    function tick(){
      const seconds=Math.ceil((expiresAt-Date.now())/1000);
      if(!Number.isFinite(seconds)||seconds<=0){
        if(running){clock.textContent='Expired';return;}
        screen('expired');
        el('restart').onclick=restart;
        return;
      }
      clock.textContent='Expires in '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
    }
    async function refresh(){
      if(token!==waiting)return;
      if(!running){
        if(!retry.hidden)clearNotice();
        try{
          const state=await check();
          if(token!==waiting)return;
          if(!running){
            if(!state||state.error){failure(state?.error,refresh);return;}
            if(accept(state))return;
          }
        }catch{
          if(token===waiting)failure('Unable to check for a response.',refresh);
          return;
        }
      }
      poll=setTimeout(refresh,3500);
    }
    interval=setInterval(tick,1000);
    if(check)poll=setTimeout(refresh,3500);
    tick();
  }
  function cancelInvite(){act(()=>host('cancel'),hostScreen,manage);}
  function cancelRequest(){act(()=>client('cancel'),()=>join());}
  function join(){
    screen('join',home);
    el('nickname').focus();
  }
  function openDevice(id){
    act(()=>api.openDevice(id),result=>{
      if(!result.connected){failure('Couldn’t open the workspace.',()=>openDevice(id));return;}
      clearNotice();
      show('done');
      // Read the local activity snapshot once. Older versions may omit it.
      const token=waiting;
      client('status').then(state=>{
        if(token!==waiting||el('done').hidden)return;
        const device=state?.devices?.find(d=>d.id===id);
        const transfer=lastTransfer(device);
        if(transfer)notice(transfer+(device.transport==='tls'?' (secure fallback).':'.'));
      }).catch(()=>{});
    },()=>openDevice(id),'Opening your workspace…');
  }
  el('request').oninput=clearNotice;
  el('request').onsubmit=event=>{
    event.preventDefault();
    const label=el('nickname').value.trim();
    const invitation=el('invitation').value.trim();
    el('invitation').value='';
    if(!label||!invitation){failure('Enter a device name and invitation code.');return;}
    act(()=>client('pair',{label,invitation}),request=>compare(request,false),null,'Requesting access…');
  };
  el('join').onclick=join;
  el('manage').onclick=manage;
  el('interface').onchange=clearNotice;
  el('enable').onclick=()=>{
    const address=el('interface').value;
    if(!address){failure('Choose the private network both computers use.');return;}
    act(()=>host('enable',{address}),hostScreen);
  };
  el('disable').onclick=()=>question('Turn off sharing?','Connected computers will disconnect. Approved devices can reconnect if you turn sharing back on.',
    'Turn off',()=>host('disable'),manage);
  el('invite').onclick=()=>act(()=>host('invite'),result=>invite(result.expiresAt),manage);
  el('copy-invite').onclick=()=>act(()=>api.copyInvite(),result=>{
    if(result.ok)notice('Invitation copied. Keep it private.');
    else failure('Couldn’t copy this invitation. Cancel it and create a new one.');
  });
  el('cancel-invite').onclick=el('decline').onclick=cancelInvite;
  el('cancel-request').onclick=cancelRequest;
  el('ssh').onclick=()=>{clearNotice();openEntry();};
  el('ssh-back').hidden=false;
  el('ssh-back').onclick=el('choose').onclick=home;
  home();
}
