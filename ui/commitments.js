// A private follow-up on a board item. Dates and acceptance are owned by the
// companion. Nothing in this panel changes a claim, launches work or sends a prompt.
const states={
  overdue:'Overdue',superseded:'Result changed',reported:'Reported complete',
  waiting:'Waiting',upcoming:'Upcoming',accepted:'Accepted'
};
const utc=new Intl.DateTimeFormat('en',{timeZone:'UTC',month:'short',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const date=value=>value&&Number.isFinite(new Date(value).getTime())?utc.format(new Date(value))+' UTC':'Date unavailable';
const inputDate=value=>new Date(value).toISOString().slice(0,16);
const revision=w=>w.commitmentRevision??w.commitment?.revision??0;

export function commitmentPanel({brief,scope,get,el,btn,go,option,labelled,alive,reload,readOnly}){
  // Older companions do not expose revisions or guarantee exact-result checks.
  if(!brief.work.some(w=>Object.hasOwn(w,'commitment')))return null;
  const panel=el('section',null,'card commitments');
  panel.setAttribute('aria-label','Tracked commitments');
  const heading=el('h2','Tracked commitments');
  heading.tabIndex=-1;
  const header=el('div',null,'cm-header'),content=el('div',null,'cm-content');
  header.append(heading);panel.append(header,content);
  const rank=Object.keys(states);
  const order=w=>rank.indexOf(w.commitment.state);
  const tracked=brief.work.filter(w=>w.commitment).sort((a,b)=>order(a)-order(b)||a.commitment.dueAt-b.commitment.dueAt||a.title.localeCompare(b.title));
  const available=brief.work.filter(w=>!w.commitment).sort((a,b)=>a.title.localeCompare(b.title));
  let view=0,filter='',limit=5;
  const actions=(...children)=>{const bar=el('div',null,'cm-actions');bar.append(...children);return bar;};
  const comment=text=>el('p',text,'fineprint');
  function change(title){
    view++;
    heading.textContent=title;
    header.replaceChildren(heading);
    content.replaceChildren();
    if(panel.isConnected)heading.focus();
    return view;
  }
  function fail(where,message){
    const error=el('p',message,'cm-error');error.setAttribute('role','alert');
    where.append(error,btn('Refresh commitments',()=>reload()));
  }
  async function write(item,data){
    const page=view;
    if(readOnly||!alive()||panel.hasAttribute('aria-busy'))return;
    panel.setAttribute('aria-busy','true');
    for(const control of panel.querySelectorAll('button,select,input,textarea'))control.disabled=true;
    try{
      const result=await get('commitment',{scope,id:item.id,revision:revision(item),...data});
      if(result?.revision!==revision(item)+1)throw Error('The saved revision could not be confirmed.');
      if(alive()&&page===view)await reload();
    }catch(error){
      if(!alive()||page!==view)return;
      panel.removeAttribute('aria-busy');
      // A network failure may follow a persisted write. Never repeat it blindly.
      fail(content,error.message+' Review the current record before trying again.');
    }
  }
  function list(){
    change('Tracked commitments');
    const controls=actions();
    if(tracked.length>1){
      const select=el('select');
      select.setAttribute('aria-label','Filter commitments');
      select.append(option('','All · '+tracked.length));
      for(const [state,label] of Object.entries(states)){
        const count=tracked.filter(w=>w.commitment.state===state).length;
        if(count)select.append(option(state,label+' · '+count));
      }
      select.value=filter;
      select.onchange=()=>{filter=select.value;limit=5;draw();};
      controls.append(select);
    }
    if(!readOnly&&available.length)controls.append(btn('Track work',()=>edit(),tracked.length?'secondary':'primary'));
    header.append(controls);
    const rows=el('div',null,'cm-list');
    function draw(){
      const matches=tracked.filter(w=>!filter||w.commitment.state===filter);
      rows.replaceChildren();
      for(const item of matches.slice(0,limit)){
        const c=item.commitment;
        const row=el('article',null,'cm-row');
        const summary=el('div',null,'cm-task');
        summary.append(el('small',item.repository),el('h3',item.title),el('p',c.next));
        const meta=el('div',null,'cm-meta');
        const badge=el('span',states[c.state]??'Check status','cm-state');
        badge.dataset.state=c.state;
        const stamp=c.acceptanceCurrent?c.acceptedAt:c.dueAt;
        const due=el('time',(c.acceptanceCurrent?'':'Due ')+date(stamp));due.dateTime=new Date(stamp).toISOString();
        meta.append(badge,el('strong',c.lead),due);
        const tools=actions();
        if(item.latest)tools.append(btn(c.state==='reported'||c.state==='superseded'?'Review result':'View evidence',()=>review(item)));
        if(!readOnly)tools.append(btn('Edit',()=>edit(item),'cm-link'));
        if(!tools.children.length)tools.append(go('board','Open item',item.id));
        row.append(summary,meta,tools);
        rows.append(row);
      }
      if(matches.length>limit){
        const more=btn('Show more · '+(matches.length-limit)+' remaining',()=>{
          const start=limit;limit+=10;draw();
          rows.children[start]?.querySelector('button')?.focus();
        });
        rows.append(more);
      }
    }
    if(!tracked.length)content.append(el('p','Choose a board item to follow its lead, next step and deadline here. Tracking leaves the current work claim unchanged.'));
    else{content.append(rows);draw();}
    if(readOnly)content.append(comment('Manage commitments and accept results on the host computer.'));
    if(brief.partial)content.append(comment('This list covers the visible part of the work board.'));
  }
  function edit(item){
    const c=item?.commitment;
    change(item?'Edit commitment':'Track work');
    const form=el('form',null,'cm-editor');
    const work=el('select'),lead=el('input'),due=el('input'),next=el('textarea');
    if(item)form.append(el('h3',item.repository+' / '+item.title));
    else{
      for(const w of available)work.append(option(w.id,w.repository+' / '+w.title));
      form.append(labelled('Work item',work));
    }
    lead.required=next.required=due.required=true;
    lead.maxLength=120;next.maxLength=500;next.rows=2;due.type='datetime-local';
    lead.autocomplete='off';lead.placeholder='Person or team';next.placeholder='What should happen next?';
    if(c){
      lead.value=c.lead;next.value=c.next;
      due.value=inputDate(c.dueAt);
    }
    due.min=inputDate(brief.observedAt-365*86400000+60000);
    due.max=inputDate(brief.observedAt+3660*86400000);
    const fields=el('div',null,'cm-fields');
    fields.append(labelled('Accountable lead',lead),labelled('Due date and time (UTC)',due));
    form.append(fields,labelled('Next step',next),comment('Saved with this workspace. No one is assigned, notified or given permission.'));
    if(c?.acceptedAt)form.append(el('p','Saving an edit removes the previous acceptance. Review the result again before accepting it.','cm-error'));
    const save=btn(c?.acceptedAt?'Reopen commitment':'Save commitment',null,'primary');save.type='submit';
    const bar=actions(save,btn('Cancel',list));
    if(item)bar.append(btn('Stop tracking',()=>remove(item),'cm-link'));
    form.append(bar);content.append(form);
    form.onsubmit=e=>{
      e.preventDefault();
      for(const field of [lead,next]){
        if(!field.value.trim()){field.focus();return;}
      }
      const target=item??available.find(w=>w.id===work.value);
      const dueAt=c&&inputDate(c.dueAt)===due.value?c.dueAt:Date.parse(due.value+'Z');
      if(target)write(target,{action:'save',lead:lead.value.trim(),next:next.value.trim(),dueAt});
    };
    (item?lead:work).focus();
  }
  function remove(item){
    change('Stop tracking this item?');
    content.append(el('h3',item.title),el('p','Remove the lead, next step, due date and any recorded acceptance from Coordinator. The board item, its claim and source evidence stay in place.'),
      actions(btn('Cancel',list),btn('Remove commitment',()=>write(item,{action:'clear'}))));
  }
  async function review(item){
    const token=change('Result review');
    const back=btn('Back to commitments',list,'cm-link');
    header.append(back);
    const c=item.commitment,latest=item.latest;
    const detail=el('div',null,'cm-detail');
    detail.append(comment('Reading the full result…'));
    content.append(el('h3',item.repository+' / '+item.title),el('p',c.lead+' · '+c.next),detail);
    const current=()=>alive()&&view===token;
    try{
      const result=await get('evidence',{scope,id:item.id,resultId:latest.id,hash:latest.hash});
      if(!current())return;
      if(!result||result.id!==latest.id||result.hash!==latest.hash||result.head!==latest.head)
        throw Error('This result no longer matches the briefing. Refresh before reviewing it.');
      detail.replaceChildren();
      const facts=el('dl',null,'cm-facts');
      function fact(label,value,mono=false){
        const dd=el('dd');dd.append(el(mono?'code':'span',value||'None recorded'));
        facts.append(el('dt',label),dd);
      }
      fact('Reported',date(result.at));fact('Branch',result.branch);fact('Head',result.head,true);
      fact('Result ID',result.id,true);fact('Result hash',result.hash,true);
      detail.append(facts,el('h3','Source report'),el('p',result.summary,'cm-source'),
        el('h3','Evidence'),el('pre',result.evidence||'No evidence recorded.','cm-evidence'),
        el('h3','Limitations'),el('p',result.limitations||'None recorded.','cm-source'));
      if(c.acceptanceCurrent){
        detail.append(el('p','Accepted '+date(c.acceptedAt)+'. This acceptance covers only the result shown here.','cm-record'));
      }else{
        if(c.state==='superseded')detail.append(el('p','The result changed after acceptance. The earlier acceptance does not cover this revision.','cm-error'));
        if(!readOnly&&item.acceptable&&result.head&&result.hash&&result.id&&result.evidence?.trim()){
          const checked=el('input');checked.type='checkbox';
          const confirm=el('label',null,'cm-confirm');
          confirm.append(checked,el('span','I reviewed this exact revision, its evidence and its limitations.'));
          const accept=btn('Accept result',()=>{
            if(current()&&checked.checked)write(item,{action:'accept',resultId:result.id,hash:result.hash,head:result.head});
          },'primary');
          accept.disabled=true;
          checked.onchange=()=>accept.disabled=!checked.checked;
          detail.append(confirm,comment('Acceptance records your review. It grants no permission to run, merge or deploy anything.'),actions(accept,btn('Close review',list)));
        }else detail.append(comment(readOnly?'Open the host computer to record acceptance.':'Acceptance requires a completed board result with current evidence.'));
      }
    }catch(error){
      if(!current())return;
      detail.replaceChildren();
      fail(detail,error.message);
    }
  }
  list();
  return panel;
}
