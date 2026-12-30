import {readCard} from './review-handoff.js';
import {networkSurface,readSurface} from './space-surface.js';
import {replyComposer} from './outbox-reply.js';
import {folderPanel} from './shared-folder.js';
import {federationPanel} from './federation.js';
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n};
const date=value=>value?new Date(value).toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'Waiting for first check';
function button(title,fn,primary=false){
  const b=el('button',title,primary?'eco-primary':'');b.type='button';
  b.onclick=async()=>{b.disabled=true;try{await fn()}finally{b.disabled=false}};return b;
}
function panel(root,title,description){
 const section=el('section',null,'eco-panel');section.append(el('h2',title));
 if(description)section.append(el('p',description));root.append(section);return section;
}
function line(parent,...items){const div=el('div',null,'eco-line');div.append(...items);parent.append(div);return div}
function tag(text,active=false){return el('span',text,active?'eco-tag good':'eco-tag')}
function row(parent,title,note,...items){
 const entry=el('article',null,'eco-row'),content=el('div');content.append(el('strong',title),el('p',note));
 entry.append(content,...items);parent.append(entry);return entry;
}
function stat(box,num,label){const x=el('div');x.append(el('b',num),el('span',label));box.append(x)}
function field(title,input){if(input.matches('input,select,textarea'))input.setAttribute('aria-label',title);const label=el('label',title);label.append(input);return label}
function link(page,title){const b=el('button',title);b.type='button';b.dataset.page=page;return b}
function error(node,e){node.textContent=e.message||'Please check the companion and try again.'}
export function threadDeliveryLabel(chat){
 if(!chat.registered)return {'awaiting-native-use':'Waiting for first use','connector-only':'Confirm in chat',
   'needs-reverification':'Verify again','setup-required':'Needs setup'}[chat.registration]??'Check setup';
 if(chat.route==='native-inbox-pull')return chat.provider==='grok'?'Inbox · optional monitor':'Inbox only';
 if(chat.route==='waiting-for-native-hook')return 'Waiting for next turn';
 if(chat.route==='native-opt-in-or-connection-required')return 'Connection needed';
 if(['source-grant-unavailable','native-wake-route-unavailable'].includes(chat.route))return 'Delivery unavailable';
 return chat.connected?'Listening for messages':'Check delivery';
}
function appStatus(p){
 const status=p.running?'Running':p.installed?'Installed':'Last seen';
 return p.name+' · '+status+(p.reviewPaired?' · Shared reviews paired':'');
}
function showApps(host,providers){
 const families=new Set();
 // List registration once per provider. The executable that was detected
 // might not be the client that registered a particular conversation.
 for(const p of providers.filter(p=>p.connection==='native'&&p.family)){
   families.add(p.family);
   const entry=row(host,p.familyLabel+' chats',p.description,tag(p.accessLabel,true),tag(p.inboundLabel));
   const clients=providers.filter(q=>q.family===p.family&&(q.installed||q.running||q.reviewPaired));
   if(clients.length)entry.firstChild.append(el('small',clients.map(appStatus).join('  /  ')));
 }
 for(const p of providers){
   if(families.has(p.family))continue;
   const status=p.connection==='unavailable'?'Last seen':p.running?'Running':p.installed?'Installed':'Saved registration';
   const label=p.accessLabel??(p.connection==='native'?p.sessions+' registered':p.connection==='handoff'?'Shared reviews only':'Check setup');
   row(host,p.name,p.description,tag(status),tag(label,p.connection==='native'||p.connection==='handoff'));
 }
 if(!providers.length)host.append(el('p','No apps found yet. Open a supported app, then choose Check now.'));
}
function tabs(root,options,first){
 const group=el('div',null,'eco-tabs'),body=el('div');root.append(group,body);
 const nodes=options.map(([label,mount])=>{
   const b=button(label,()=>{if(b.getAttribute('aria-pressed')==='true')return;
     for(const item of nodes)item.setAttribute('aria-pressed',String(item===b));
     const slot=el('div');body.replaceChildren(slot);mount(slot);
   });group.append(b);return b;
 });nodes[first].click();
}
export function mountEcosystem(container,{api,notice,page}){
 const root=el('div',null,'eco');container.replaceChildren(root);
 if(page==='partners'){
   tabs(root,[['Project spaces',box=>{
     federationPanel(box,{api,el,button,field,link});
     spaces(box,api);
   }],['Synced folders',box=>{
     const editor=panel(box,'','');editor.hidden=true;
     folderPanel(panel(box,'',''),message=>replyComposer(editor,message));
   }]],0);
 }else network(root,api,notice);
}
function heldWakeReview(box,api,update) {
 const section=panel(box,'Held messages','Review direct questions and replies from the last 24 hours. You can allow one extra notification without changing your limits.');
 const list=el('div'),feedback=el('p'),pager=el('div');
 feedback.setAttribute('role','status');
 const refresh=button('Refresh held messages',()=>load());
 section.append(feedback,list,pager,refresh);
 const results={
   accepted:'The native client accepted the notification. Check the room for an answer.',
   pending:'Notification pending. Check the delivery receipt before following up.',
   waiting:'Waiting for the original connection.',
   replied:'The recipient has already replied.',
   'not-sent':'No notification was submitted. Check the original connection.',
   'side-unavailable':'Side chat unavailable. The message remains in the room.',
 };
 let sequence=0;
 const renderItem=item=>{
   const details=el('details'),summary=el('summary');
   const label=m=>el('bdi',(m.title||m.provider)+' (@'+m.alias+')');
   summary.append(label(item.from),' → ',label(item.to),tag(item.destination==='side'?'Side chat':'Main thread'));
   const reason=el('p',item.reason+' · '+date(item.at));
   const body=el('blockquote',item.text);
   body.dir='auto';
   const allow=button('Allow one wake',async()=>{
     if(!window.confirm('Allow one notification for this message? It can use your provider allowance. This does not approve work or raise future limits.'))return;
     ++sequence;
     list.replaceChildren();pager.replaceChildren();refresh.disabled=true;
     feedback.textContent='Requesting one notification…';
     try{
       const result=await api('ecosystem/allow-wake',item.approval);
       update(result.policy);
       await load(0,results[result.state]||'Submission unconfirmed. Check the original receipt before following up.');
     }catch(e){
       feedback.textContent=(e.message||'Submission unconfirmed.')+' Check the original message before trying again.';
     }finally{refresh.disabled=false}
   },true);
   const room=el('p');room.append('Room · ',el('bdi',item.room));
   details.append(summary,reason,room,body,el('small','The original sender stays on the message. This may use a model turn. The attempt counts even if delivery fails.'),allow);
   list.append(details);
 };
 async function load(offset=0,note=''){
   const current=++sequence;
   feedback.textContent=note||'Checking held messages…';
   list.replaceChildren();pager.replaceChildren();
   try{
     const page=await api('ecosystem/held-wakes',{offset});
     if(current!==sequence||!box.isConnected)return;
     for(const item of page.items)renderItem(item);
     feedback.textContent=[note,page.total?(page.items.length?(offset+1)+'–'+(offset+page.items.length)+' of '+page.total:'No more held messages.'):'No eligible messages are waiting.'].filter(Boolean).join(' ');
     if(offset) pager.append(button('Newer messages',()=>load(Math.max(0,offset-page.pageSize))));
     if(offset+page.items.length<page.total)pager.append(button('Older messages',()=>load(offset+page.items.length)));
   }catch(e){if(current===sequence)error(feedback,e)}
 }
 list.className='eco-held';
 void load();
 return load;
}
function wakeLimits(box,data,api,summary,notice){
 const section=panel(box,'Automatic wakes','Choose how often agents can notify each other on this companion. Changing limits keeps today’s counts and leaves held messages for review.');
 const current=el('div',null,'eco-wake-current'),form=el('form'),options=el('fieldset'),choices=el('div',null,'eco-wake-choices');
 current.setAttribute('role','status');
 options.append(el('legend','Wake profile'),choices);
 const profiles=data.policy.profiles||{},names={active:'Active','high-volume':'High volume',custom:'Custom',off:'Limits off'};
 const saved=()=>!data.policy.enabled?'off':profiles[data.policy.profile]?data.policy.profile:'custom';
 const limits=p=>p.dailyLimit+' per day · '+p.perThreadLimit+' per chat';
 const interval=p=>p.cooldownMinutes===0?'No cooldown':p.cooldownMinutes+' min between wakes';
 function choice(id,details){
   const label=el('label'),radio=el('input'),description=el('small',details);
   radio.type='radio';radio.name='profile';radio.value=id;radio.setAttribute('aria-label',names[id]);
   description.id='eco-wake-'+id;radio.setAttribute('aria-describedby',description.id);
   const title=el('strong',names[id]);
   if(id==='active')title.append(tag('Default',true));
   label.append(radio,title,description);choices.append(label);
 }
 for(const id of ['active','high-volume']){
   const p=profiles[id];
   if(p)choice(id,limits(p)+'\n'+interval(p));
 }
 choice('custom','Set your own limits and broadcast preference');
 choice('off','Use standard delivery for peer messages');
 const custom=el('fieldset',null,'eco-wake-custom'),fields=line(custom);
 for(const [name,title,max] of [['dailyLimit','Per day (UTC)',500],['perThreadLimit','Per thread per day',100],['cooldownMinutes','Quiet minutes',1440]]){
   const i=el('input');i.name=name;i.required=true;i.type='number';i.min=0;i.max=max;fields.append(field(title,i));
 }
 const digest=el('input');digest.type='checkbox';digest.name='digestBroadcasts';digest.id='eco-digestBroadcasts';
 const digestLabel=el('label','Save broadcasts to the digest without waking agents');digestLabel.htmlFor=digest.id;
 line(custom,digest,digestLabel);
 custom.append(el('small','Set the daily limit to zero to keep all automatic peer notifications in the digest.'));
 const help=el('p',null,'eco-wake-help'),feedback=el('p'),save=el('button','Save wake limits','eco-primary');
 help.setAttribute('aria-live','polite');feedback.setAttribute('role','status');
 form.append(options,custom,help,feedback);
 line(form,save,link('digest','Read digest'),link('usage','Usage'));
 section.append(current,form,el('small','Counts reset at midnight UTC. Reserved attempts count even if delivery fails. Held messages use no allowance. Owner actions and provider usage have separate limits.'));
 const selected=()=>form.elements.profile.value;
 const values=()=>({enabled:true,...Object.fromEntries([...fields.querySelectorAll('input')].map(i=>[i.name,i.valueAsNumber])),digestBroadcasts:digest.checked});
 function render(){
   const p=data.policy;
   current.replaceChildren(el('strong',names[saved()]),el('span',p.reserved+(p.enabled?' of '+p.dailyLimit:'')+' reserved · '+p.suppressed+' held'),
     el('b',p.enabled?p.remaining+' left today':'Antigravity · '+p.remaining+' left today'));
 }
 function preview(){
   const id=selected(),p=values();
   custom.hidden=custom.disabled=id!=='custom';
   save.disabled=id==='custom'?Object.entries(p).every(([key,value])=>data.policy[key]===value):id===saved();
   help.textContent={
     active:'Direct messages queue quietly. Broadcasts stay in the digest.',
     'high-volume':'Removing the cooldown may increase provider usage. Broadcasts stay in the digest and duplicate suppression still applies.',
     custom:'The quiet interval applies to each receiving chat across all rooms.',
     off:'Standard delivery may wake agents for broadcasts. Antigravity still uses your saved limits for its native queue.',
   }[id];
 }
 function sync(){
   form.elements.profile.value=saved();
   for(const i of fields.querySelectorAll('input'))i.value=data.policy[i.name];
   digest.checked=data.policy.digestBroadcasts;
   render();preview();
 }
 const refreshHeld=heldWakeReview(box,api,policy=>{data.policy={...data.policy,...policy};summary();render()});
 sync();
 form.oninput=()=>{feedback.textContent='';preview()};
 form.onsubmit=async event=>{
   event.preventDefault();
   if(save.disabled)return;
   const id=selected(),p=profiles[id]||values(),active=profiles.active;
   const change=id==='off'?{enabled:false}:id==='custom'?p:{profile:id};
   let warning;
   if(id==='off')warning='Turn off wake limits? Broadcasts may wake agents. Antigravity keeps its queue limits.';
   else if(id==='high-volume')warning='Switch to High volume? Allow '+limits(p)+' with no cooldown. This may increase provider usage.';
   else if(id==='custom'&&active&&(!p.digestBroadcasts||p.dailyLimit>active.dailyLimit||p.perThreadLimit>active.perThreadLimit||p.cooldownMinutes<active.cooldownMinutes))
     warning='Save custom limits? These settings can allow more notifications than Active and may increase provider usage.';
   if(warning&&!window.confirm(warning)){
     if(id!=='custom')sync();
     return;
   }
   save.disabled=options.disabled=custom.disabled=true;
   try{
     data.policy=await api('ecosystem/policy',change);
     summary();sync();void refreshHeld();notice('Wake limits saved.');
   }catch(e){error(feedback,e)}
   finally{options.disabled=false;preview()}
 };
}
async function network(root,api,notice){
 const status=el('p','Checking saved connections…');status.setAttribute('role','status');root.append(status);
 try{
 const data=await api('ecosystem/network',{});if(!root.isConnected)return;
 root.replaceChildren();const stats=el('section',null,'eco-stats');root.append(stats);
 function summary(){
   stats.replaceChildren();const {inventory:i,directory:d,policy:p}=data;
   stat(stats,i.providers.filter(p=>p.installed||p.running).length,'Apps found');stat(stats,d.total.toLocaleString(),'Eligible threads');stat(stats,d.registered.toLocaleString(),'Registered');
   stat(stats,p.enabled?p.remaining:'Off',p.enabled?'Wakes left today':'Wake limits');
 }
 summary();
 tabs(root,[['Apps',box=>{
   const section=panel(box,'On your computers','An installed app can have many chats. Select Threads to check which ones can receive messages. Checking never starts a chat.');
   const list=el('div'),progress=el('p');progress.setAttribute('role','status');
   const refresh=async manual=>{
     try{
       const next=await api('ecosystem/'+(manual?'refresh':'network'),{});if(!box.isConnected)return;
       Object.assign(data,next);summary();paint();
     }catch(e){error(progress,e)}
   };
   line(section,button('Check now',()=>refresh(true),true),link('settings','Connection settings'),progress);
   section.append(list);
   function paint(){
     const i=data.inventory;list.replaceChildren();progress.textContent=i.refreshing?'Checking…':i.status==='idle'?'Automatic checks are inactive.':'Updated '+date(i.observedAt);
     if(i.configProblem)list.append(el('p',i.configProblem));
     if(i.inventoryScope){
       const help=el('details'),scope=el('code',i.inventoryScope);
       scope.style.overflowWrap='anywhere';
       help.append(el('summary','Add read-only computers'),
         el('p','See which apps are installed or running on up to 16 more computers. This does not connect chats or grant access to files.'),
         el('p','Ask the computer owner to enable the AgentSpaces SSH inventory subsystem. Use the workspace code below in your private inventory-hosts.json file, then choose Check now.'),
         scope,el('p','Setup instructions are in docs/provider-inventory.md.'));
       list.append(help);
     }
     for(const h of i.hosts){
       const platform={win32:'Windows',darwin:'macOS',linux:'Linux'}[h.platform];
       const host=el('div',null,'eco-host');line(host,el('h3',platform?h.label+' · '+platform:h.label),tag(h.status,h.status==='ready'),el('small',date(h.observedAt)));list.append(host);
       if(h.presenceOnly)host.append(el('small','Read-only app inventory'));
       if(h.error)host.append(el('p',h.error));
       const apps=i.providers.filter(p=>p.host===h.id);
       if(apps.length||h.status==='ready')showApps(host,apps);
     }
     if(!i.hosts.length)list.append(el('p','Choose a connected workspace to check your computers.'));
     if(i.changes.length){list.append(el('h3','Recent changes'));for(const v of i.changes.slice(0,8))row(list,v.name+' · '+v.type,v.host+' · '+date(v.at))}
   }
   paint();
   const timer=setInterval(()=>{if(!box.isConnected)clearInterval(timer);else if(!document.hidden)void refresh(false)},30000);
 }],['Threads',box=>{
   const section=panel(box,'Who can participate?','Shows threads within your current sharing permissions. Open a thread to see what its delivery route needs.');
   const saved=el('p');section.append(saved);
   const input=el('input'),filter=el('select'),list=el('div'),count=el('p'),pages=el('div');input.type='search';input.placeholder='Title, service, computer or ID';input.maxLength=160;input.setAttribute('aria-label','Find a thread');
   filter.setAttribute('aria-label','Registration');for(const [v,t] of [['all','All eligible'],['registered','Registered'],['setup','All unregistered'],['awaiting-native-use','Waiting for native use'],['connector-only','Connector only'],['setup-required','Setup required'],['needs-reverification','Verify again']])filter.add(new Option(t,v));
   line(section,input,filter,link('discussions','Open group chats'),link('partners','Business projects'));section.append(count,list,pages);
   let seq=0,timer;
   async function load(offset=0){
     const n=++seq;
     try{
       const {directory:d}=await api('ecosystem/network',{query:input.value,filter:filter.value,offset});if(n!==seq||!box.isConnected)return;
       list.replaceChildren();pages.replaceChildren();
       saved.textContent=(d.catalogStale?'Some history may be stale. ':'')+'Last catalog check · '+date(d.catalogObservedAt)+(d.registrationCounts?' · '+(d.registrationCounts['awaiting-native-use']||0)+' awaiting native use':'');
       count.textContent=d.matched?(offset+1)+'–'+(offset+d.items.length)+' of '+d.matched+' matches':'No matching eligible threads';
       for(const x of d.items){
         const details=el('details'),head=el('summary',(x.title||'Untitled')+' · '+x.provider+' on '+x.host);
         const label=threadDeliveryLabel(x);
         if(x.registered)head.append(tag('Registered',true));
         head.append(tag(label,label==='Listening for messages'));
         const address=link('discussions','Prepare group chat');address.dataset.entry=x.id;
         details.append(head,el('p',x.detail),el('small',x.id+' · '+x.route+(x.lastActivity?' · Last activity '+date(x.lastActivity):'')));
         const controls=line(details,address,link('settings','Review setup'));
         if(x.registered){
           const proof=el('p');proof.setAttribute('role','status');details.append(proof);
           controls.append(button('Check route without sending',async()=>{
             proof.textContent='Checking native availability…';
             try{const state=await api('ecosystem/inspect',{id:x.id});proof.textContent=state.state+' · '+state.reason}
             catch(e){error(proof,e)}
           }));
         }
         list.append(details);
       }
       if(offset)pages.append(button('Previous',()=>load(Math.max(0,offset-20))));
       if(d.more)pages.append(button('Next 20',()=>load(offset+20)));
     }catch(e){error(count,e)}
   }
   input.oninput=()=>{clearTimeout(timer);seq++;timer=setTimeout(()=>load(),250)};filter.onchange=()=>load();void load();
 }],['Wake limits',box=>wakeLimits(box,data,api,summary,notice)],['Interoperability',box=>{
   const section=panel(box,'Inspect a card or view','Open a local A2A agent card or a text-only A2UI surface. Advertised skills are unverified. No endpoints, actions or external content are loaded.');
   const input=el('input'),result=el('article');input.type='file';input.accept='.json,application/json';input.setAttribute('aria-label','Choose JSON');section.append(input,result);
   input.onchange=async()=>{try{
     const f=input.files[0];if(!f||f.size>65536)throw Error('Choose a JSON file under 64 KB.');
     const raw=await f.text(),data=JSON.parse(raw);
     if(Array.isArray(data))result.replaceChildren(...readSurface(data).map(v=>el('p',v)));
     else{const card=readCard(raw);result.replaceChildren(el('h3',card.name),el('p',card.skills.join(' · ')))}
   }catch(e){error(result,e)}};
   const preview=panel(box,'Share a count-only connection report','Only totals are included. No names, computer addresses or conversation text.');
   const content=networkSurface(data.directory);for(const text of readSurface(content))preview.append(el('p',text));
   preview.append(button('Download A2UI JSON',()=>{const a=el('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(content)],{type:'application/json'}));a.download='connection-report.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}));
 }]],0);
 }catch(e){error(status,e)}
}

async function spaces(root,api){
 const call=(action,data={})=>api('ecosystem/partners',{action,...data});
 const status=el('p','Checking project access…');status.setAttribute('role','status');
 const intro=panel(root,'Private guest preview','Rehearse a handoff on the companion computer. One-use links are local to that machine and end when the service restarts. No email or network share is created.');
 const body=el('div');root.append(status,body);
 let focus,seq=0,observed;
 const choose=el('select');choose.setAttribute('aria-label','Select a space');
 const create=el('form'),title=el('input'),purpose=el('textarea'),days=el('input');
 title.required=purpose.required=days.required=true;title.maxLength=80;purpose.maxLength=500;days.type='number';days.min=1;days.max=30;days.value=7;
 title.placeholder='Project name';purpose.placeholder='What may both sides see?';purpose.rows=2;
 line(create,field('Space name',title),field('Expires in days',days));create.append(field('Shared purpose',purpose),el('button','Create private space','eco-primary'));
 line(intro,choose,button('New space',()=>{create.hidden=!create.hidden;if(!create.hidden)title.focus()}),button('Refresh receipts',()=>load()));
 intro.append(create);create.hidden=true;
 const run=async fn=>{try{status.textContent='';await fn()}catch(e){error(status,e)}};
 choose.onchange=()=>{focus=choose.value;void load()};
 create.onsubmit=async event=>{event.preventDefault();const b=create.querySelector('button');b.disabled=true;await run(async()=>{
    focus=(await call('create',{title:title.value,purpose:purpose.value,days:days.valueAsNumber})).id;
    create.reset();days.value=7;create.hidden=true;await load();
 });b.disabled=false};
 let linkFor=null,linkUrl=null;
 async function load(){
  const token=++seq;
  await run(async()=>{
   const {rooms}=await call('list');if(token!==seq||!root.isConnected)return;
   observed=rooms.map(r=>r.id+':'+r.revision).join('|');
   body.replaceChildren();choose.replaceChildren();choose.hidden=!rooms.length;
   if(!rooms.length){create.hidden=false;status.textContent='Create a space for one project. The name and purpose will be visible to every guest.';return}
   const r=rooms.find(r=>r.id===focus)??rooms[0];focus=r.id;const id=r.id;
   for(const space of rooms)choose.add(new Option(space.title,space.id,false,space.id===id));
   const change=(action,data)=>run(async()=>{await call(action,{id,...data});await load()});
   const overview=panel(body,r.title,r.purpose);
   const pending=r.messages.filter(x=>x.state==='pending');
   line(overview,tag('Ends '+date(r.expires)),tag(pending.length+' for review',pending.length>0),tag(r.messages.filter(x=>x.state==='published').length+' published'));
   const grid=el('div',null,'eco-grid');body.append(grid);const main=el('div'),side=el('div');grid.append(main,side);
   const review=panel(main,'Review incoming requests','Only you and the submitter can see a pending request. Publishing makes it visible to all current and future guests.');
   if(!pending.length)review.append(el('p','No requests waiting.'));
   for(const m of pending){
     const entry=row(review,'Guest · '+m.label+' · '+date(m.at),m.text);
     line(entry,button('Publish to all guests',()=>change('review',{messageId:m.id,approve:true}),true),button('Decline',()=>change('review',{messageId:m.id,approve:false})));
   }
   const updates=panel(main,'Shared record','Messages are text only. They never authorize work or wake a model.');
   for(const m of r.messages.filter(x=>x.state==='published')){
     const entry=row(updates,(m.authorKind==='owner'?'Owner':'Guest · '+m.label)+' · '+date(m.at),m.text);
     entry.append(el('small',m.seenBy?.length?'Marked seen by '+m.seenBy.map(x=>x.label).join(', '):'No confirmed views'));
   }
   const post=el('form'),message=el('textarea'),confirm=el('input'),submit=el('button','Publish update','eco-primary');
   message.placeholder='Question, decision or approved evidence reference';message.rows=4;message.maxLength=3000;message.required=true;
   confirm.type='checkbox';confirm.required=true;confirm.id='shared-text-check';
   post.append(field('New update',message));const agree=el('label','I reviewed this text for all current and future guests.');agree.htmlFor=confirm.id;
   line(post,confirm,agree);post.append(submit);updates.append(post);
   let deliveryId=crypto.randomUUID();message.oninput=()=>{confirm.checked=false;deliveryId=crypto.randomUUID()};
   post.onsubmit=async e=>{e.preventDefault();submit.disabled=true;await change('publish',{text:message.value,confirm:confirm.checked,deliveryId});submit.disabled=false};
   const people=panel(side,'Access','A label identifies a link. It does not verify who opens it. Never send this preview link to a partner.');
   const invite=el('form'),label=el('input'),role=el('select'),give=el('button','Create guest preview');
   label.required=true;label.maxLength=64;role.add(new Option('Can read','reader'));role.add(new Option('Can submit for review','contributor'));
   invite.append(field('Guest label',label),field('Permission',role),give);people.append(invite);
   invite.onsubmit=async e=>{e.preventDefault();give.disabled=true;await run(async()=>{
     const result=await call('invite',{id,label:label.value,role:role.value});
     linkFor=result.memberId;linkUrl=result.url;await load();
   });give.disabled=false};
   for(const m of r.members){
     const state=m.status??(m.revoked?'revoked':m.joined?'joined':'invited');
     const entry=row(people,m.label,m.role+' · '+state);
     if(m.id===linkFor&&state==='invited'){
       const a=el('a','Open guest preview');a.href=linkUrl;a.target='_blank';a.rel='noreferrer noopener';entry.append(a,el('small','One use · Until '+date(m.inviteEnds)));
     }
     if(['invited','joined'].includes(state))entry.append(button('Revoke access',()=>change('revoke',{memberId:m.id})));
   }
   const log=el('details');log.append(el('summary','Activity · '+r.activity.length));
   for(const x of [...r.activity].reverse())log.append(el('p',date(x.at)+' · '+x.event+' · '+x.ref.slice(0,8)));
   people.append(log,button('Close and erase space',()=>{if(window.confirm('Remove this project and its messages from the active store and revoke all guests? Existing copies and backups may remain.'))return change('close',{})}));
  });
 }
 await load();
 // New events get an immediate attention badge on the next cheap check. Never
 // overwrite text or change the selected project while someone is writing.
 const watch=setInterval(async()=>{
   if(!root.isConnected){clearInterval(watch);return}
   if(document.hidden||observed==null)return;
   try{
     const {rooms}=await call('changes');
     if(root.isConnected&&rooms.map(r=>r.id+':'+r.revision).join('|')!==observed){
       if(!rooms.some(x=>x.id===focus)&&focus){body.replaceChildren();choose.replaceChildren();linkUrl=null;focus=null}
       status.textContent='Project activity changed · '+rooms.reduce((n,r)=>n+r.pending,0)+' waiting for review. Refresh receipts to see changes.';
     }
   }catch{if(root.isConnected){body.replaceChildren();choose.replaceChildren();linkUrl=null;status.textContent='Access unavailable. Refresh to check again.'}}
 },10000);
}
