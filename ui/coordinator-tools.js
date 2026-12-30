// Role descriptions are portable instructions for reading a brief. They confer no grants.
export const roleBriefs={
  lead:'Keep the objective and outstanding commitments visible. Bring cross-project tradeoffs to the owner.',
  workflow:'Find the next unclaimed stage. Check its predecessor’s result and branch before preparing a handoff.',
  librarian:'Find prior work by topic and link its source. Flag missing evidence and respect each thread’s sharing settings.',
  reviewer:'Compare each claim with its test or artifact. Record what was verified and leave unresolved claims open.',
  operations:'Check machine availability, reservations and delivery receipts. Ask before changing a running workload.',
  analyst:'Compare measured results with the saved target. Identify missing coverage before declaring the objective met.'
};
const stateLabel={
  digest:'Saved to digest · no wake',waiting:'Waiting for the native connection · already queued for delivery',
  fetched:'Recipient connector fetched the message · reply unconfirmed',
  replied:'Recipient replied',accepted:'Transport accepted · reply unconfirmed',inbox:'Available in native inbox',
  unknown:'Outcome uncertain · do not resend','not-sent':'Not submitted','side-unavailable':'Side chat unavailable',
  pending:'Awaiting a native receipt · do not resend',unconfirmed:'No confirmed receipt · check the original conversation',
  'turn-running':'Native turn started · awaiting a room reply',
  'turn-complete':'Native turn finished · no room reply recorded',
  'turn-failed':'Native turn failed · check the original conversation before following up',
  withdrawn:'Queued input withdrawn · check the original conversation',
  attention:'The native client needs your attention'
};
export function deliveryPanel({section,el,btn,get,alive}){
  const box=section('Needs delivery'), rows=el('div');
  let attentionOnly=true;
  box.append(el('p','Each message below was posted to a room. A native turn or reply alone cannot confirm that assigned work started. Check the work board for progress. Only confirmed pre-send failures can be retried.'),btn('Inspect delivery issues',()=>{attentionOnly=true;load(0);}),btn('Inspect all receipts',()=>{attentionOnly=false;load(0);}),rows);
  rows.setAttribute('aria-live','polite');
  let generation=0;
  async function load(offset){
    const n=++generation;
    rows.replaceChildren(el('p','Reading current receipts…'));
    try{
      const page=await get('deliveries',{offset,limit:20,attentionOnly});if(!alive()||n!==generation)return;
      rows.replaceChildren(el('p',page.total?'Showing '+(offset+1)+'–'+Math.min(offset+20,page.total)+' of '+page.total+' addressed deliveries.':(attentionOnly?'No visible delivery needs attention.':'No addressed deliveries are visible in this workspace.')));
      for(const item of page.items){
        const article=el('article'),a=el('a','Open original message');
        a.href='/?'+new URLSearchParams({view:'discussions',discussionId:item.roomId,messageId:item.messageId});
        const posted=new Date(item.at),route=item.destination==='main'?'Main thread':'Side chat';
        const when=Number.isFinite(posted.getTime())?' · Posted '+posted.toLocaleString():'';
        const links=el('p');links.append(a);
        article.append(el('h3',item.room+' · @'+item.recipient),el('p',route+when,'fineprint'),el('p',stateLabel[item.state]??'Unconfirmed'),links);
        if(item.replyMessageId){
          const reply=el('a','Open reply');
          reply.href='/?'+new URLSearchParams({view:'discussions',discussionId:item.roomId,messageId:item.replyMessageId});
          links.append(' · ',reply);
        }
        if(item.reason)article.append(el('p',item.reason,'fineprint'));
        if(item.canRecover){
          const out=el('span'), action=btn('Retry original delivery',async()=>{
            action.disabled=true;
            try{const r=await get('recover-delivery',{requestId:item.requestId});out.textContent=r.started?'Recovery started. Refresh for a receipt.':'No retry started. Refresh for the current state.';}
            catch{out.textContent='Could not confirm recovery. Refresh receipts before trying again.';}
          });article.append(action,out);
        }
        rows.append(article);
      }
      if(offset>0)rows.append(btn('Previous deliveries',()=>load(Math.max(0,offset-20))));
      if(page.more)rows.append(btn('Next deliveries',()=>load(offset+20)));
    }catch{if(alive()&&n===generation)rows.replaceChildren(el('p','Delivery receipts are unavailable. Your messages were left unchanged.'));}
  }
  return box;
}
export function workflowExample({el,btn}){
  const d=el('details'), label=el('summary','Walk through an example handoff'), step=el('p');
  const steps=[
    'Claude records a blocker and links the test report. The commitment stays open on the board.',
    'Codex is busy. Once its route is available, a confirmed unsent message can join its queue with the original request ID.',
    'The transport accepts the message. The owner can inspect the receipt. Acceptance alone cannot close the commitment.',
    'On returning, the owner sees the new evidence and the outstanding decision. Reviewing the brief does not wake either thread.'
  ];
  let i=0;const prev=btn('Previous step',()=>show(i-1)), next=btn('Next step',()=>show(i+1));
  function show(n){i=n;step.textContent='Step '+(i+1)+' of '+steps.length+' · '+steps[i];prev.disabled=!i;next.disabled=i===steps.length-1;}
  step.setAttribute('aria-live','polite');d.append(label,el('small','Illustrative only. No messages or model calls.'),step,prev,next);show(0);return d;
}
// Event-driven read only. No polling, review writes, or editor replacement.
export function quietCatchup({win,doc,connected,read,show}){
  let timer,reading=false,disposed=false,again=false;
  const stop=()=>{disposed=true;clearTimeout(timer);win.removeEventListener('online',schedule);doc.removeEventListener('visibilitychange',schedule);};
  async function check(){
    if(disposed||!connected())return stop();
    if(doc.hidden)return;
    if(reading){again=true;return;}
    reading=true;
    try{const value=await read();if(!disposed&&connected())show(value);}
    catch{if(!disposed&&connected())show(null);}
    finally{reading=false;if(again&&!disposed){again=false;schedule();}}
  }
  function schedule(){if(!connected())return stop();if(!doc.hidden){clearTimeout(timer);timer=setTimeout(check,120);}}
  win.addEventListener('online',schedule);doc.addEventListener('visibilitychange',schedule);
  return stop;
}
