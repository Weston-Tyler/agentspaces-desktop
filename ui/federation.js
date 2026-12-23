// Local owner interface. Only the companion contacts a Business service. Signed
// content is always displayed as text and leaves here only as a reviewed file.
const permission=mode=>mode==='reply'?'Read and draft replies':'Read only';
const date=value=>new Date(value).toLocaleString([], {dateStyle:'medium',timeStyle:'short'});
const status={active:'Active here',expired:'Expired',unavailable:'Unavailable',revoked:'Revoked'};
// Remember an uncertain request in this window without retaining its text.
const pendingQuestions=new Map();
async function sha256(contents){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(contents));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}
async function verifiedFile(file,draft,origin){
  if(typeof file?.contents!=='string'||!/^draft-[a-f0-9]{64}\.json$/.test(file.name)||file.name!=='draft-'+draft.reference+'.json')return false;
  // The companion verifies the signature. Check that the reviewed fields and
  // the exact bytes of the download still match the preview as well.
  const [statement]=JSON.parse(file.contents);
  if(!Array.isArray(statement)||statement[0]!=='agentspaces-business-draft-v1'||statement[1]!==origin||
    JSON.stringify(statement.slice(4))!==JSON.stringify([draft.reference,draft.classification,draft.kind,draft.text,draft.replyTo,draft.at]))return false;
  return await sha256(file.contents)===draft.sha256;
}
export function federationPanel(root,{api,el,button,field,link}){
  const panel=el('section',null,'eco-panel business'),body=el('div',null,'biz-body'),message=el('p',null,'biz-notice');
  panel.setAttribute('aria-label','Business projects');
  const heading=el('h2','Business projects'),top=el('div',null,'biz-top');
  heading.tabIndex=-1;
  panel.append(top,body,message);
  root.append(panel);
  let local,busy=false;
  const group=(className,...children)=>{const box=el('div',null,className);box.append(...children);return box;};
  const actions=(...children)=>group('biz-actions',...children);
  const back=()=>button('Back to projects',()=>overview(local));
  function tell(text='',error=false){
    message.setAttribute('role',error?'alert':'status');
    message.textContent=text;
    if(error)message.scrollIntoView({block:'nearest'});
  }
  function view(title,...controls){
    const focused=panel.contains(document.activeElement);
    tell();
    heading.textContent=title;
    top.replaceChildren(heading,actions(...controls));
    body.replaceChildren();
    if(focused&&panel.isConnected)heading.focus();
  }
  function facts(items){
    const dl=el('dl',null,'biz-facts');
    for(const [title,value] of items)dl.append(el('dt',title),el('dd',value));
    return dl;
  }
  function check(text,submit){
    const input=el('input');input.type='checkbox';input.required=true;
    const label=el('label',null,'biz-agree');
    label.append(input,el('span',text));
    submit.disabled=true;
    input.onchange=()=>submit.disabled=!input.checked;
    return {label,input};
  }
  async function run(action,data,success,errorMessage){
    if(busy||!panel.isConnected)return;
    busy=true;body.inert=top.inert=true;
    const progress={list:'Reading local access…',inspect:'Checking the Business project…',pair:'Pairing the selected thread…',
      drafts:'Reading local drafts…',question:'Checking project access and creating your draft…',export:'Checking access and the signed file…',revoke:'Removing local access…'};
    tell(progress[action]);
    try{
      const result=await api('ecosystem/federation',{action,...data});
      if(!panel.isConnected)return;
      tell();body.inert=top.inert=false;
      await success(result);
    }catch{
      if(panel.isConnected){
        if(action==='list'){
          view('Business projects',button('Refresh access',refresh));
          body.append(el('p','Connect a private workspace and allow sharing for the thread you want to pair.'),link('network','Open Connections'));
        }
        tell(errorMessage,true);
      }
    }finally{busy=false;body.inert=top.inert=false;}
  }
  const refresh=()=>run('list',{},overview,'Local project access is unavailable. Check your companion and choose Refresh access.');
  const threadName=id=>{
    const source=local.sources.find(s=>s.id===id);
    return source?source.provider+' · '+source.title:'Thread unavailable';
  };
  function overview(list){
    local=list;
    const commands=[button('Refresh access',refresh)];
    if(list.sources.length)commands.push(button('Pair a thread',()=>setup(),true));
    view('Business projects',...commands);
    if(!list.grants.length){
      body.append(el('p','Connect one thread to an encrypted project with another company. Let it read released summaries or prepare replies for your review.'));
      if(list.sources.length)body.append(el('small','You’ll need your company’s Business site and a one-time pairing code from the project owner. Both companies must have joined.'));
    }else{
      body.append(el('small','These are local permissions. Choose “Check project” to verify access with the Business service.'));
      for(const grant of list.grants){
        const row=el('article',null,'biz-grant'),controls=actions(),output=el('div',null,'biz-check');
        const active=grant.active&&grant.status==='active';
        const info=group('biz-info',el('h3',grant.label),el('p',grant.company+' · '+grant.title),
          el('small',threadName(grant.sourceId)+' · '+permission(grant.mode)),el('small',grant.origin+' · Expires '+date(grant.expiresAt)));
        const state=el('span',status[grant.status]??'Check access','biz-state');
        if(active)state.classList.add('biz-active');
        if(active){
          controls.append(button('Check project',()=>{
            output.replaceChildren();
            return run('inspect',{id:grant.id},result=>{
              output.append(facts([['Your company',result.company],['Partner',result.otherCompany||'Unavailable'],['Project',result.title],
                ['Visible messages',String(result.total)],['Revision',result.revision]]));
              output.append(el('small','Checked '+date(Date.now())+'. Confirm both companies and the project security code with the other owner before sharing.'));
            },'Couldn’t verify the project. Confirm the site and access with your Business owner.');
          }));
          if(grant.mode==='reply')controls.append(button('Write a question',()=>question(grant)),button('Review drafts',()=>drafts(grant),true));
        }
        if(grant.status!=='revoked')controls.append(button('Revoke',()=>revoke(grant)));
        row.append(info,state,controls,output);body.append(row);
      }
      if(list.grants.some(g=>g.active&&g.status==='active')){
        const help=el('details');
        help.append(el('summary','What can I ask my thread?'),
          el('p','In the paired chat, ask “Check our Business project for new messages from the other company.” Your agent can read released summaries. Pairing alone never starts a chat.'));
        if(list.grants.some(g=>g.active&&g.status==='active'&&g.mode==='reply'))
          help.append(el('p','For chats with drafting access, ask “Draft a short reply to that message for my review.” Then choose Review drafts here. Only the Business owner can release a reply.'));
        body.append(help);
      }
    }
    if(!list.sources.length)body.append(el('p','No eligible thread is available. Check the thread’s registration and sharing permissions in Connections.'),link('network','Open Connections'));
    if(list.partial)body.append(el('small','This list is partial. Some permitted threads or projects may be missing.'));
  }
  function setup(saved={}){
    view('Pair a thread',back());
    body.append(el('p','Use the HTTPS site and pairing code from your company’s encrypted project. Both companies must join before you pair.'));
    const form=el('form'),origin=el('input'),label=el('input'),source=el('select'),mode=el('select'),days=el('input');
    form.autocomplete='off';
    origin.type='url';origin.maxLength=300;origin.placeholder='https://business.example.org';origin.value=saved.origin??'';
    label.maxLength=80;label.placeholder='A name you’ll recognize';label.value=saved.label??'';
    source.required=label.required=origin.required=days.required=true;
    const search=el('input');search.type='search';search.placeholder='Title, app or exact thread ID';
    const choose=()=>{
      const term=search.value.trim().toLowerCase();
      source.replaceChildren(new Option('Choose one thread',''));
      for(const s of local.sources)if((s.title+' '+s.provider+' '+s.id).toLowerCase().includes(term)){
        source.add(new Option(s.provider+' · '+s.title+' · '+(s.id.length>10?'…'+s.id.slice(-10):s.id),s.id));
      }
      source.value='';
    };
    choose();search.oninput=choose;
    if(saved.sourceId)source.value=saved.sourceId;
    if(local.sources.length>8)form.append(field('Find a thread',search));
    mode.add(new Option(permission('read'),'read'));mode.add(new Option(permission('reply'),'reply'));mode.value=saved.mode??'read';
    days.type='number';days.min=1;days.max=30;days.value=saved.days??7;
    const next=el('button','Review access','eco-primary');
    form.append(field('Project thread',source),group('biz-fields',field('Business site',origin),field('Local label',label)),
      group('biz-fields',field('Permission',mode),field('Access in days',days)),
      el('small','Choose 1–30 days. Agents can draft short replies to released summaries. The Business owner controls what gets shared.'),actions(next));
    form.oninput=()=>tell();
    form.onsubmit=event=>{
      event.preventDefault();
      let site;
      try{
        const input=origin.value.trim();
        if(!/^https:\/\/[^/\\?#@\s]+\/?$/i.test(input))throw Error();
        site=new URL(input).origin;
      }catch{tell('Enter the HTTPS site only. Leave out paths, login details and query parameters.',true);return;}
      if(!label.value.trim()){label.focus();return;}
      if(local.grants.some(g=>g.origin===site&&g.label===label.value.trim()&&!['expired','revoked'].includes(g.status))){
        tell('Choose a different local label for this site.',true);return;
      }
      confirmPair({origin:site,label:label.value.trim(),sourceId:source.value,mode:mode.value,days:days.valueAsNumber});
    };
    body.append(form);
  }
  function confirmPair(settings){
    view('Review thread access',button('Edit access',()=>setup(settings)));
    const {origin,sourceId,label,mode,days}=settings;
    const form=el('form'),code=el('input'),submit=el('button','Pair this thread','eco-primary');
    form.autocomplete='off';code.type='password';code.maxLength=400;code.autocomplete='off';code.required=true;code.placeholder='as3:…';
    const consent=check('I verified the site and allow this thread to use the project with the access shown above.',submit);
    code.oninput=()=>{consent.input.checked=false;submit.disabled=true;tell();};
    body.append(facts([['Business site',origin],['Thread',threadName(sourceId)],['Thread ID',sourceId],['Local label',label],
      ['Permission',permission(mode)],['Duration',days+' day'+(days===1?'':'s')]]),
      el('p','Pairing sends the code to this site. The selected thread’s provider may process project content. Only a Business owner can release a reply.'));
    form.append(field('One-time pairing code',code),consent.label,actions(submit,button('Cancel',()=>overview(local))));
    form.onsubmit=event=>{
      event.preventDefault();
      if(!consent.input.checked||busy)return;
      const value=code.value.trim();
      code.value='';consent.input.checked=false;submit.disabled=true;
      if(!value.startsWith('as3:')){tell('Use the one-time code beginning with “as3:” from an encrypted project.',true);return;}
      run('pair',{...settings,code:value},result=>{
        overview(result);
        tell('Paired here. Refresh the Business project and compare the security code with the other owner before sharing.');
      },'Pairing could not be confirmed. Check local access and the project’s assistant list before requesting a new code.');
    };
    body.append(form);
  }
  function revoke(grant){
    view('Revoke local access?',back());
    body.append(el('p','This removes access for the selected thread on this computer. It cannot recall downloaded copies or remove the assistant from the Business service.'),
      facts([['Project',grant.company+' · '+grant.title],['Local label',grant.label],['Thread',threadName(grant.sourceId)],['Thread ID',grant.sourceId]]),
      actions(button('Cancel',()=>overview(local)),button('Revoke on this computer',()=>run('revoke',{id:grant.id},result=>{
        overview(result);tell('Local access revoked. To end service access, remove the assistant in the Business project too.');
      },'Refresh local access to check whether the permission was removed.'),true)));
  }
  function question(grant){
    view('Write an opening question',back());
    const form=el('form'),input=el('textarea'),submit=el('button','Create local draft','eco-primary');
    form.autocomplete='off';
    input.rows=4;input.maxLength=800;input.required=true;input.spellcheck=false;
    input.placeholder='What would you like the other company to confirm?';
    const counter=el('small');
    const edit=()=>{
      tell();submit.disabled=!input.value.trim();
      counter.textContent=input.value.length+' / 800';
    };
    input.oninput=edit;edit();
    body.append(facts([['Business site',grant.origin],['Your company',grant.company],['Project',grant.title],['Paired thread',threadName(grant.sourceId)]]),
      el('p','You can start the conversation. Your agent can only draft replies to messages the partner has released.'),
      el('small','Leave out code, personal details and secrets. Desktop checks access with the service and signs your draft here. The Business owner reviews it before sharing.'));
    form.append(field('Your question',input),actions(submit,counter));
    form.onsubmit=async event=>{
      event.preventDefault();
      const text=input.value.trim().normalize('NFC');
      if(busy||!text||submit.disabled)return;
      submit.disabled=true;input.readOnly=true;
      try{
        const key=await sha256(JSON.stringify([grant.id,text]));
        if(!form.isConnected)return;
        if(!pendingQuestions.has(key))pendingQuestions.set(key,crypto.randomUUID());
        const deliveryId=pendingQuestions.get(key);
        await run('question',{id:grant.id,text,deliveryId},result=>{
          showDrafts(grant,result);
          pendingQuestions.delete(key);
          tell('Question drafted here. Review the signed file before taking it to Business. Nothing was published.');
        },'Couldn’t confirm the draft. Check the project and remove restricted content. Retry unchanged to check the same request.');
      }catch{
        tell('This window could not identify your request. Open Desktop on the host computer and try again.',true);
      }finally{submit.disabled=false;input.readOnly=false;}
    };
    body.append(form);
  }
  function drafts(grant){
    return run('drafts',{id:grant.id},result=>showDrafts(grant,result),
      'Couldn’t load local drafts. Refresh the project list and verify the thread still has access.');
  }
  function showDrafts(grant,result){
    view('Local drafts',back());
    body.append(el('p',grant.company+' · '+grant.title+' · '+threadName(grant.sourceId)),
      el('small','Showing up to 50 signed drafts from the last 24 hours. Each file needs your review.'));
    if(!result.drafts.length)body.append(el('p','This project has no local drafts for review.'));
    for(const draft of result.drafts){
      const kind=draft.replyTo===null?'Your opening question':'Thread reply';
      const info=group('biz-info',el('strong',kind+' · '+date(draft.at)),el('p',draft.text.slice(0,160)+(draft.text.length>160?'…':'')));
      body.append(group('biz-draft',info,button('Review draft',()=>review(grant,draft))));
    }
    body.append(actions(button('Refresh drafts',()=>drafts(grant)),button('Write a question',()=>question(grant))));
  }
  function review(grant,draft){
    const opening=draft.replyTo===null;
    view(opening?'Review your opening question':'Review signed reply',back());
    const save=el('button','Save signed file','eco-primary');save.type='button';
    const consent=check(opening?'I reviewed the project and every line of my question.':'I reviewed the project, reply reference and every line of this draft.',save);
    const details=el('details');details.append(el('summary','File identity'),facts([['Draft',draft.reference],['SHA-256',draft.sha256]]));
    body.append(facts([['Business site',grant.origin],['Company',grant.company],['Project',grant.title],['Paired thread',threadName(grant.sourceId)],
      ['Classification',draft.classification+' · '+draft.kind],opening?['Written by','You · Opening question']:['Reply to',draft.replyTo]]),
      el('pre',draft.text,'biz-text'),details,
      el('p','Saving checks access with the Business service. It never publishes a message. Keep the readable signed file private and out of synced folders.'),
      consent.label,actions(save,button('Refresh drafts',()=>drafts(grant))));
    save.onclick=()=>{
      if(!consent.input.checked||busy)return;
      consent.input.checked=false;consent.input.disabled=save.disabled=true;
      run('export',{id:grant.id,reference:draft.reference,sha256:draft.sha256},async file=>{
        if(!await verifiedFile(file,draft,grant.origin))throw Error();
        if(!panel.isConnected||!body.contains(save))return;
        const url=URL.createObjectURL(new Blob([file.contents],{type:'application/json'}));
        const a=el('a');a.download=file.name;a.href=url;body.append(a);a.click();a.remove();
        setTimeout(()=>URL.revokeObjectURL(url),10000);
        tell('Download requested. Nothing was published. In Business, choose Review on this device and select the saved file. The owner decides what to release.');
      },'The signed file or project access could not be verified. Refresh drafts and review the current file before saving.');
    };
  }
  view('Business projects',button('Refresh access',refresh));
  refresh();
}
