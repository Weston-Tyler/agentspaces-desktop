const el=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
export function mountHistoricalRecovery(root,{api,notice}){
 const panel=el('details'),summary=el('summary','Recovered thread history'),intro=el('p','Search dated evidence from old threads without waking them. Excerpts are partial historical statements, not verified current capabilities.'),form=el('form'),query=el('input'),search=el('button','Search history'),status=el('p'),results=el('div');
 query.maxLength=500;query.setAttribute('aria-label','Search recovered thread evidence');search.type='submit';form.append(query,search);panel.append(summary,intro,form,status,results);root.append(panel);
 form.addEventListener('submit',async event=>{
  event.preventDefault();search.disabled=true;
  try{const value=await api('history/search',{query:query.value,limit:20});if(!root.contains(panel))return;results.replaceChildren();status.textContent=`${value.total} matches${value.truncated?' · Partial result page':''}`;
   for(const row of value.items){const card=el('section'),read=el('button','Read evidence');card.className='card';read.type='button';card.append(el('h3',row.title),el('p',`${row.state}${row.extractionBudgetReached?' (page budget reached)':''} · ${row.pages} pages · ${row.messagesObserved} text messages · Captured ${new Date(row.capturedAt).toLocaleString()}${row.stale?' · Native metadata has changed':''}`),el('p',row.excerpt),read);
    read.addEventListener('click',async()=>{read.disabled=true;try{const detail=(await api('history/search',{sourceId:row.sourceId})).items[0];if(!detail)throw Error('Historical finding unavailable');const content=el('pre',JSON.stringify(detail,null,2));card.append(content);}catch(error){notice(error.message,true);}finally{read.disabled=false;}});results.append(card);}
  }catch(error){notice(error.message,true);}finally{search.disabled=false;}
 });
 api('history/status',{}).then(value=>{if(root.contains(panel))status.textContent=`${value.eligible} eligible threads · ${value.counts.scanned} pagination finished · ${value.counts.partial} partial · ${value.counts.pending} pending · ${value.counts.unavailable} unavailable · Zero model calls`;}).catch(()=>{status.textContent='Historical recovery unavailable.';});
}
