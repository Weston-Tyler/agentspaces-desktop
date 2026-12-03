import { captureNote, reviewCursor } from "./checkpoint-note.js";
// Load detail only on demand. A local bookmark stores only the reviewed revision and expiry.
export function checkpointPanel(item,{api,notice,load,element,field}) {
  const panel=element('details'), label=element('summary',item.checkpoint?.expired?'Previous commitment record expired':item.checkpoint?
    `Commitments · ${item.checkpoint.open} unresolved of ${item.checkpoint.total}`:'Running commitments and agreed approach');
  const body=element('div');panel.append(label,body);
  let ticket=0;
  panel.addEventListener('toggle',async()=>{
    const current=++ticket;
    body.replaceChildren();
    if(!panel.open)return;
    body.append(element('p','Reading current checkpoint…'));
    try{
      const exact=(await api('work-board/list',{entryId:item.entryId})).items[0];
      if(!exact)throw Error('Work item unavailable.');
      if(current!==ticket||!panel.open)return;
      const c=exact.checkpoint;
      if(c?.expired){body.replaceChildren(element('p','The previous checkpoint expired. Its rows are unavailable; do not assume that all commitments were finished.'));return;}
      body.replaceChildren(element('p',c?`Revision ${c.revision} · Recorded by ${c.actor} · ${c.at}`:'No checkpoint recorded for this work item.'));
      if(c){
        let storage; try{storage=window.localStorage;}catch{}
        const cursor=reviewCursor(storage,item.entryId),previous=cursor.read(c.revision);
        const ud=element('section'),msg=element('p'),mark=element('button','Mark this revision reviewed');
        msg.textContent=previous===c.revision?'You have reviewed this revision on this browser.':previous?'Since your review of revision '+previous+' · '+(c.revision-previous)+' newer revision(s).':'First review on this browser.';
        if(previous && previous<c.revision){
          const changes=c.changes.filter(v=>v.revision>previous);
          const list=element('ul');
          for(const v of changes)list.append(element('li','Revision '+v.revision+' · '+v.source));
          if(changes.length<c.revision-previous)list.append(element('li','Earlier changes are outside the retained history.'));
          ud.append(list);
        }
        mark.disabled=previous===c.revision; mark.onclick=()=>{
          if(cursor.mark(c.revision,c.expiresAt)){mark.disabled=true;msg.textContent='You have reviewed this revision on this browser.';}
          else msg.textContent='This browser could not save a review position.';
        };
        body.append(msg,ud,mark);
        body.append(element('p','Work-item editing deadline: '+new Date(exact.expiresAt).toLocaleString()+'. Checkpoint readable until '+new Date(c.expiresAt).toLocaleString()+'.'));
        body.append(element('p','Agreed approach · '+(c.approach||'Not recorded')+(c.approachAt?' · '+c.approachAt.source:'')),element('p','Resume at · '+(c.nextStep||'Not recorded')+(c.nextStepAt?' · '+c.nextStepAt.source:'')));
        const list=element('ol');
        for(const row of c.rows)list.append(element('li',`[${row.state}] ${row.title} · From ${row.source}${row.reason?' · '+row.reason+' ('+row.changedSource+')':''}`));
        body.append(list);
        const history=element('details');history.append(element('summary','Recent checkpoint changes'));
        for(const v of c.changes){const x=v.change;
          history.append(element('p',[`r${v.revision} · ${v.actor} · ${v.source}`,x.approach&&'Approach: '+x.approach,x.nextStep&&'Resume: '+x.nextStep,x.added&&'Added: '+x.added.join(', '),x.transition&&'#'+x.transition.id+' '+x.transition.from+' → '+x.transition.to+': '+x.transition.reason].filter(Boolean).join('\n')));}
        if(c.historyTruncated)history.append(element('p','Only the newest 20 changes are displayed. The current list includes all retained rows.'));
        body.append(history);
      }
      if(exact.status!=='claimed'){body.append(element('p','Claim the work item to change its checkpoint.'));return;}
      const form=element('form');body.append(form);
      form.append(element('p','The current holder can record commitments here. Use a shareable source reference. Saving does not grant approval or contact anyone.'));
      const src=field(form,'source','Source message or decision reference');src.maxLength=400;
      const add=field(form,'add','New commitments, one per line',true,false);add.maxLength=5000;
      const approach=field(form,'approach','Change the agreed approach',true,false);approach.maxLength=1500;
      const next=field(form,'nextStep','Change where to resume',false,false);next.maxLength=800;
      form.prepend(captureNote({element,field,add,approach,next,existing:(c?.rows??[]).filter(r=>!['done','dropped'].includes(r.state)).map(r=>r.title)}));
      const row=element('select'),status=element('select');const pick=(select,val,title)=>{const o=element('option',title);o.value=val;select.append(o);};
      pick(row,'','No row change');for(const r of c?.rows??[])pick(row,String(r.id),'#'+r.id+' · '+r.title);
      for(const s of ['open','blocked','deferred','done','dropped'])pick(status,s,s);
      const rl=element('label','Update an existing commitment'),sl=element('label','New state');rl.append(row);sl.append(status);form.append(rl,sl);
      const reason=field(form,'reason','Evidence, blocker or reason for changing this row',true,false);reason.maxLength=480;
      const sync=()=>{status.disabled=reason.disabled=!row.value;reason.required=Boolean(row.value)};row.onchange=sync;sync();
      const save=element('button','Save checkpoint');save.type='submit';form.append(save);
      let pending=null;
      form.onsubmit=async e=>{
        e.preventDefault();
        const payload={action:'checkpoint',entryId:item.entryId,revision:c?.revision??0,source:src.value.trim()};
        const rows=add.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
        if(rows.length)payload.add=rows;
        if(approach.value.trim())payload.approach=approach.value.trim();
        if(next.value.trim())payload.nextStep=next.value.trim();
        if(row.value)Object.assign(payload,{rowId:Number(row.value),state:status.value,reason:reason.value.trim()});
        const key=JSON.stringify(payload);
        if(!pending||pending.key!==key)pending={key,id:crypto.randomUUID()};
        save.disabled=true;
        try{await api('work-board/change',{...payload,deliveryId:pending.id});notice('Checkpoint saved.');await load();}
        catch(error){notice(error.message+' Retry unchanged input after transport failure. Reopen the panel after a revision conflict.',true);}
        finally{save.disabled=false;}
      };
    }catch(error){if(current===ticket)body.replaceChildren(element('p',error.message));}
  });
  return panel;
}
