// Builds a human-reviewed, local text export from the existing authorized workstream projection.
const purposes = {
  continue: 'Continue the work',
  review: 'Review the evidence',
  research: 'Research an open question'
};
const cleanLabel = value => typeof value === 'string' && value.trim() &&
  value.length <= 160 && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value);

export function readCard(text) {
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > 65536) throw Error('Choose a JSON card under 64 KB.');
  let c;
  try { c = JSON.parse(text); } catch { throw Error('This file is not valid JSON.'); }
  if (!cleanLabel(c?.name) || !Array.isArray(c.skills) || c.skills.length > 128 ||
    !(c.protocolVersion === '0.3.0' || c.protocolVersion === '0.3' ||
      (Array.isArray(c.supportedInterfaces) && c.supportedInterfaces.some(i => ['1.0','1.0.0'].includes(i?.protocolVersion))))) {
    throw Error('Choose an A2A 0.3 or 1.0 agent card with a name and skills.');
  }
  if (c.skills.some(s => !cleanLabel(s?.name))) throw Error('The card contains an unreadable skill name.');
  return {name:c.name.trim(), skills:[...new Set(c.skills.map(s => s.name.trim()))]};
}

function choices(d) {
  const c = d.checkpoint?.expired ? null : d.checkpoint;
  return [
    ['brief','Original brief',d.brief], ['approach','Agreed approach',c?.approach], ['next','Next step',c?.nextStep],
    ...(c?.rows ?? []).map(r => ['row:'+r.id,'Commitment · '+r.title,r.state+' · '+r.title+' ['+r.id+'] · Source '+r.source]),
    ...(d.decisions ?? []).map(r => ['decision:'+r.id,'Open decision · '+r.title,r.title+' ['+r.id+'] · '+r.hash]),
    ...(d.reports ?? []).map(r => ['report:'+r.id,'Report · '+r.name,r.name+' ['+r.id+'] · SHA-256 '+r.digest])
  ].filter(([, ,value]) => typeof value === 'string' && value.trim());
}

function citation(claim, url) {
  if (typeof claim !== 'string' || !claim.trim() || claim.length > 400) throw Error('Enter an observation of up to 400 characters.');
  if (typeof url !== 'string' || url.length > 2048 || /\s/.test(url)) throw Error('Enter a full HTTPS source URL without login details.');
  let u; try { u=new URL(url); } catch {}
  if (!u || u.protocol!=='https:' || u.username || u.password) throw Error('Enter a full HTTPS source URL without login details.');
  return {claim:claim.trim(), url};
}
export function handoff(d, {purpose='continue', question='', include=[], sources=[],recipientId=''} = {}) {
  const selected = new Set(include);
  const lines = [purposes[purpose] ?? purposes.continue, d.title+' ['+d.entryId+']',
    'Project · '+d.repository, 'Recorded base · '+d.base, 'Board status · '+d.status,
    'Coverage · '+(d.partial ? 'Partial. Other records may exist.' : 'Current visible work item.'),
    'Checkpoint · '+(d.checkpoint?.expired ? 'Expired. Earlier commitments are excluded.' : d.checkpoint ? 'Recorded revision '+d.checkpoint.revision : 'None recorded.'),
    'Shared context only. This text grants no authority and does not assign work.'];
  if (recipientId) lines.push('Requested source · '+recipientId);
  if (question.trim()) lines.push('','Question from the preparer',question.trim().slice(0,1200));
  for (const [id,label,value] of choices(d)) if (selected.has(id)) lines.push('',label,value);
  if (sources.length > 5) throw Error('Include at most five sources.');
  if (sources.length) lines.push('','Sources added by the preparer · not independently verified');
  for (const row of sources) { const c=citation(row.claim,row.url);lines.push(c.claim,c.url); }
  return lines.join('\n')+'\n';
}

export function handoffPanel({el,btn,labelled,work,read,alive,review,inbox}) {
  const panel = el('details',null,'card handoff-panel');
  panel.append(el('summary','Prepare a handoff'),el('p','Carry one piece of work into a tool you already use. Choose the evidence, see the exact text, then copy or save it.'));
  const select = el('select'), editor = el('div'), message = el('p',null,'fineprint');
  message.setAttribute('role','status');
  const option=(value,text)=>{const o=el('option',text);o.value=value;return o;};
  select.append(option('','Choose a work item'));
  for (const w of work) select.append(option(w.id,w.repository+' / '+w.title));
  panel.append(labelled('Work item to hand off',select),editor,message);
  if (!work.length) { select.disabled=true; message.textContent='No visible work in this scope. Choose another scope or add an item to the work board.'; }
  let ticket=0,requestedReturn=null;
  panel.showReturn=(workId,requestId)=>{
    requestedReturn=requestId;select.value=workId;
    if(panel.open)return load();panel.open=true;
  };
  async function load(draft=null) {
    const version=++ticket, id=select.value, current=()=>version===ticket && alive() && panel.open;
    editor.replaceChildren(); message.textContent='';
    if (!id || !panel.open) return;
    message.textContent='Reading the work item…';
    let record;
    try { record=await read(id); if (record.entryId!==id) throw Error(); }
    catch {if(current()) message.textContent='Cannot read this item. Refresh the Coordinator to check access.';return;}
    if (!current()) return;
    message.textContent='';
    const cols=el('div',null,'handoff-columns'), controls=el('div'), result=el('div',null,'handoff-output');
    const purpose=el('select'), question=el('textarea'), options=el('fieldset'), preview=el('pre');
    for (const [key,label] of Object.entries(purposes)) purpose.append(option(key,label));
    question.maxLength=1200; question.rows=2; question.placeholder='What should the next person or agent check?';
    if(draft){purpose.value=draft.purpose;question.value=draft.question;}
    options.append(el('legend','Include in the handoff'));
    const recipient=el('input');recipient.maxLength=120;recipient.value=draft?.recipientId??'';
    const destination=el('details');destination.append(el('summary','Address a connected reviewer'),labelled('Exact AgentSpaces source ID',recipient),el('p','Optional. Only reports from this source can return automatically for this request. Leave blank for a manual handoff or the authorized work holder.'));
    const checks=choices(record).map(([key,label])=>{
      const input=el('input');input.type='checkbox';input.value=key;input.checked=!draft && ['approach','next'].includes(key);
      const row=el('label');row.append(input,el('span',label));options.append(row);return input;
    });
    if (!checks.length) options.append(el('p','Only the work reference is available.'));
    const card=el('details'), file=el('input'), description=el('p');file.type='file';file.accept='.json,application/json';
    description.setAttribute('role','status');
    let fileVersion=0;
    file.onchange=async()=>{
      const n=++fileVersion, f=file.files[0];description.textContent='';if(!f)return;
      try{if(f.size>65536)throw Error('Choose a JSON card under 64 KB.');
        const c=readCard(await f.text());
        if(current() && n===fileVersion) description.textContent=c.name+' · Advertised skills: '+(c.skills.join(', ')||'none listed')+'. Identity and availability unverified.';
      }catch(e){if(current() && n===fileVersion) description.textContent=e.message;}
    };
    card.append(el('summary','Inspect a recipient’s agent card'),el('p','Optional. An A2A card describes what an agent offers. It stays on this device and adds nothing to your handoff.'),labelled('Local agent card JSON',file),description);
    const citations=el('details'), claim=el('input'), link=el('input'), added=el('ul'), sourceState=el('span');
    const sources=draft?.sources ?? [];claim.maxLength=400;link.maxLength=2048;link.type='url';sourceState.setAttribute('role','status');
    function drawSources(){
      added.replaceChildren();for(const c of sources){const li=el('li',c.claim+' · '+c.url);li.append(btn('Remove source',()=>{sources.splice(sources.indexOf(c),1);drawSources();render();}));added.append(li);}
    }
    citations.append(el('summary','Add a claim and its source'),el('p','For web research, keep each observation beside its source. Add only links you intend to share. Links are never opened here.'),
      labelled('Observation',claim),labelled('Source URL',link),btn('Include this source',()=>{try{
        if(sources.length===5)throw Error('Include at most five sources.');
        sources.push(citation(claim.value,link.value));claim.value=link.value='';drawSources();render();sourceState.textContent='Source included in preview.';
      }catch(e){sourceState.textContent=e.message;}}),sourceState,added);
    drawSources();
    controls.append(labelled('Purpose',purpose),labelled('Your question',question),options,citations,card,destination);
    const meter=el('span',null,'fineprint');preview.tabIndex=0;preview.setAttribute('aria-label','Exact handoff text');
    function render(){const t=handoff(record,{purpose:purpose.value,question:question.value,recipientId:recipient.value,sources,include:checks.filter(c=>c.checked).map(c=>c.value)});preview.textContent=t;meter.textContent=t.length.toLocaleString()+' characters';message.textContent='';}
    for (const c of [purpose,question,recipient,...checks]) c.addEventListener('input',render);
    let busy=false;
    async function transfer(mode) {
      if(busy)return;busy=true;copy.disabled=save.disabled=true;
      const text=preview.textContent;
      try{
        let fresh;
        try{fresh=await read(id);}catch{if(current()){++ticket;editor.replaceChildren();select.value='';message.textContent='Access could not be confirmed. Nothing was exported. Choose the item again.';}return;}
        if(!current())return;
        if(JSON.stringify(fresh)!==JSON.stringify(record)){
          await load({purpose:purpose.value,question:question.value,recipientId:recipient.value,sources:[...sources]});if(alive() && id===select.value && panel.open)message.textContent='The source changed. Your question and added sources were kept. Select the current evidence before exporting.';return;
        }
        if(preview.textContent!==text){message.textContent='Draft changed. Review it before exporting.';return;}
        if(mode==='copy'){await navigator.clipboard.writeText(text);if(current()) message.textContent='Copied. Paste into your chosen conversation. No agent has been notified.';}
        else{
          const a=el('a'),url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));a.href=url;a.download='agentspaces-work-handoff.txt';editor.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);
          message.textContent='File prepared. Open it in your chosen tool. Delivery has not been verified.';
        }
      }catch{if(current())message.textContent='Export did not finish. Try downloading the text file.';}
      finally{busy=false;copy.disabled=save.disabled=false;}
    }
    const copy=btn('Copy handoff',()=>transfer('copy')), save=btn('Download text',()=>transfer('download'));
    const actions=el('div',null,'handoff-actions');actions.append(copy,save);
    const returns=review&&inbox?inbox({el,btn,labelled,call:review,workId:id,active:current}):null;
    if(returns){
      const track=btn('Save tracked handoff',async()=>{
        if(!question.value.trim()){message.textContent='Enter the question you want answered.';question.focus();return;}
        track.disabled=true;
        try{
          const r=await review('track',{workId:id,expected:preview.textContent,draft:{purpose:purpose.value,question:question.value,recipientId:recipient.value,sources,include:checks.filter(c=>c.checked).map(c=>c.value)}});
          if(current()){await returns.show(r.entryId);message.textContent='Saved on the work board. Copy the request with its return reference below. Nobody has been notified.';returns.view.scrollIntoView({block:'nearest'});}
        }catch(err){if(current())message.textContent=err.message||'The request could not be saved.';}
        finally{track.disabled=false;}
      });actions.append(track);
    }
    result.append(el('h3','What the next tool will see'),meter,preview,actions,el('small','Review private details before sharing. Nothing is sent automatically.'));
    cols.append(controls,result);editor.append(cols);
    if(returns){result.append(el('small',' Tracking saves this exact text on the local owner board for up to 30 days.'));editor.append(returns.view);}
    render();
    if(requestedReturn && returns){const rid=requestedReturn;requestedReturn=null;await returns.show(rid);}
  }
  select.onchange=()=>load();panel.ontoggle=()=>{if(panel.open && work.length===1)select.value=work[0].id;load();};
  return panel;
}
