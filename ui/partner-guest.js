'use strict';
const get=s=>document.querySelector(s),statusLine=get('[role=status]');
const storageKey='agentspaces.partner.guest.'+get('meta[name=listener]').content;
const shortDate=value=>new Date(value).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const valid=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
let invite='',token='',pending,timer,readId=0,epoch=0,controller=new AbortController();
let previousFeed='',previousSubmissions='';

function reset(message){
  epoch++;
  controller.abort();controller=new AbortController();
  clearTimeout(timer);readId++;
  invite=token=previousFeed=previousSubmissions='';
  pending=null;
  try{sessionStorage.removeItem(storageKey)}catch{/* Tab-only access still works. */}
  for(const id of ['#title','#purpose','#access','#feed','#receipts','#updated'])get(id).replaceChildren();
  get('textarea').value='';
  get('textarea').disabled=get('form button').disabled=get('#leave').disabled=false;
  get('#compose').hidden=get('#space').hidden=true;
  get('#welcome').hidden=false;get('#join').disabled=true;
  statusLine.textContent=message;
}
async function send(path,body={}){
  const current=epoch;
  const r=await fetch('/'+path,{method:'POST',credentials:'omit',cache:'no-store',
    signal:controller.signal,redirect:'error',
    headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
    body:JSON.stringify(body)});
  if(r.status===403 && current===epoch)reset('Access has ended or this invitation is unavailable. Ask the owner for a new link.');
  if(!r.ok)throw Error(r.status===409?'Check your earlier submissions or ask the owner to review them.':
    r.status===422?'Check the text and its length before submitting again.':'Could not confirm this request. Try again later.');
  return r.json();
}
function show(entries,box){
  box.replaceChildren();
  for(const m of entries){
    const article=document.createElement('article'),h=document.createElement('b'),p=document.createElement('p');
    const footer=document.createElement('div'),meta=document.createElement('small');
    footer.className='receipt';
    h.textContent=m.authorKind==='owner'?'Space owner':'Guest · '+m.label;
    p.textContent=m.text;
    meta.textContent=m.state+' · '+shortDate(m.at);
    footer.append(meta);
    if(m.state==='published'&&m.seenAt==null){
      const btn=document.createElement('button');
      btn.textContent='Mark seen';btn.className='secondary';
      btn.onclick=async()=>{
        const current=epoch;btn.disabled=true;
        try{
          await send('seen',{messageId:m.id});
          if(current===epoch)await refresh();
        }catch(e){if(current===epoch)statusLine.textContent=e.message}
        finally{if(current===epoch)btn.disabled=false}
      };
      footer.append(btn);
    }else if(m.seenAt!=null)meta.textContent+=' · Seen '+shortDate(m.seenAt);
    article.append(h,p,footer);box.append(article);
  }
}
async function refresh(){
  clearTimeout(timer);
  if(!token||document.hidden)return;
  const current=++readId;
  try{
    const s=await send('read');
    if(current!==readId||document.hidden)return;
    get('#space').hidden=false;get('#welcome').hidden=true;
    get('#title').textContent=s.title;get('#purpose').textContent=s.purpose;
    get('#access').textContent=s.member.label+' · '+s.member.role+' · Ends '+shortDate(s.expires);
    // Do not replace a focused receipt button on every unchanged refresh.
    const feed=JSON.stringify(s.messages),submissions=JSON.stringify(s.submissions);
    if(previousFeed!==feed){
      show(s.messages,get('#feed'));previousFeed=feed;
      if(!s.messages.length)get('#feed').textContent='Nothing published yet.';
    }
    get('#compose').hidden=s.member.role!=='contributor';
    if(previousSubmissions!==submissions){show(s.submissions,get('#receipts'));previousSubmissions=submissions}
    get('#updated').textContent='Updated '+new Date().toLocaleTimeString();
    statusLine.textContent='';
  }catch(e){
    if(current===readId){get('#space').hidden=true;statusLine.textContent='Unable to refresh. Reconnecting while this tab is open.'}
  }finally{
    if(current===readId&&token&&!document.hidden)timer=setTimeout(refresh,10000);
  }
}
get('#join').onclick=async()=>{
  if(!valid(invite)||token)return;
  const current=epoch;get('#join').disabled=true;
  try{
    const result=await send('redeem',{invite});
    if(current!==epoch)return;
    if(!valid(result.token))throw Error('Could not confirm access. Ask the owner for a new link.');
    token=result.token;invite='';
    try{sessionStorage.setItem(storageKey,token)}catch{/* Keep access in memory until the tab reloads. */}
    get('#welcome').hidden=true;
    await refresh();
  }catch(e){if(current===epoch){statusLine.textContent=e.message;get('#join').disabled=false}}
};
get('#leave').onclick=async()=>{
  if(!token||!confirm('Leave this space and withdraw pending submissions? Published messages will remain visible. You will need a new invitation to return.'))return;
  const current=epoch;get('#leave').disabled=true;
  try{
    await send('leave');
    if(current===epoch)reset('You left this space. A new invitation is required to rejoin.');
  }catch(e){if(current===epoch){statusLine.textContent=e.message;get('#leave').disabled=false}}
};
get('form').onsubmit=async event=>{
  event.preventDefault();
  const box=get('textarea'),btn=get('form button'),current=epoch;
  if(!token||btn.disabled||!box.value.trim())return;
  if(!pending||pending.text!==box.value)pending={text:box.value,deliveryId:crypto.randomUUID()};
  btn.disabled=box.disabled=true;
  try{
    await send('post',pending);if(current!==epoch)return;
    pending=null;box.value='';await refresh();
  }catch(e){if(current===epoch)statusLine.textContent=e.message}
  finally{if(current===epoch)btn.disabled=box.disabled=false}
};
function openInvite(){
  const fragment=location.hash.slice(1);
  history.replaceState(null,'','/');
  reset('Open a one-use invitation from the space owner.');
  if(valid(fragment)){invite=fragment;get('#join').disabled=false;statusLine.textContent=''}
}
window.addEventListener('hashchange',openInvite);
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){clearTimeout(timer);readId++;get('#space').hidden=true}
  else if(token)void refresh();
});
if(location.hash)openInvite();
else{
  try{token=sessionStorage.getItem(storageKey)}catch{/* Session storage disabled. */}
  if(valid(token)){get('#welcome').hidden=true;void refresh()}
  else reset('Open a one-use invitation from the space owner.');
}
