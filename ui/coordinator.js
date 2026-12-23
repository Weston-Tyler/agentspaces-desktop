import {commitmentPanel} from "./commitments.js";
import {returnInbox} from "./handoff-inbox.js";
import {handoffPanel} from "./review-handoff.js";
import {roleBriefs,deliveryPanel,workflowExample,quietCatchup} from "./coordinator-tools.js";
import {readPreset,writePreset} from "./coordinator-preset.js";
const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text!=null)node.textContent=text;if(cls)node.className=cls;return node;};
const btn=(title,fn,cls='secondary')=>{const b=el('button',title,cls);b.type='button';if(fn)b.onclick=fn;return b;};
const go=(page,title,id)=>{const b=btn(title);b.dataset.page=page;if(id)b.dataset.entry=id;return b;};
const option=(val,title)=>{const o=el('option',title);o.value=val;return o;};
const labelled=(title,input)=>{const l=el('label',title);l.append(input);return l;};
const roles={lead:'Project or portfolio lead',workflow:'Workflow coordinator',librarian:'Research librarian',reviewer:'Evidence reviewer',operations:'Operations coordinator',analyst:'Objective analyst'};
const metrics={unresolved:'Unresolved commitments',blocked:'Blocked commitments',decisions:'Open decisions'};
const date=t=>new Date(t).toLocaleString();
// Export plain text only. Identifiers are evidence references, never grants or instructions.
export function portableBrief(b){
  const lines=['AgentSpaces · '+b.level+' handoff', 'As of '+new Date(b.observedAt).toISOString(), 'Objective · '+(b.objective||'Unspecified'),roleBriefs[b.role]??'',b.authority,
    b.partial?'Coverage is partial. Additional records may exist.':'Current visible board window.', '', 'Work'];
  for(const w of b.work){lines.push(w.title+' ['+w.id+']',w.repository+' · '+w.status+' · '+w.open+' unresolved');
    if(w.latest)lines.push('Source report · '+w.latest.summary+' ['+w.latest.id+'] '+w.latest.hash);}
  lines.push('','Open decisions');for(const g of b.decisions)for(const r of g.requests)lines.push(g.title+' ['+r.id+'] '+r.hash);
  lines.push('','Report references');for(const r of b.reports)lines.push(r.name+' ['+r.id+'] SHA-256 '+r.digest);
  return lines.join('\n')+'\n';
}
const section=title=>{const s=el('section',null,'card coord-section');s.append(el('h2',title));return s;};
export function mountCoordinator(root,{api,notice,openDraft}){
  const frame=el('div',null,'coord-shell'),scopePanel=section('Workspace scope'),body=el('div',null,'coord-grid');
  root.replaceChildren(frame);frame.append(scopePanel,body);
  let scope={},ticket=0,restored=false,stopCatchup=()=>{};
  const alive=id=>frame.isConnected&&ticket===id;
  const get=(method,data={})=>api('coordinator/'+method,data);
  const failure=(where,e)=>where.replaceChildren(el('p',e.message),btn('Reload coordinator',init),btn('Open portfolio',async()=>{try{await get('select',{scope:{}});scope={};restored=true;await init();}catch(err){notice(err.message,true);}}),go('workspace','Open Connected work'));
  async function init(){
    const id=++ticket;scopePanel.replaceChildren(el('p','Reading permitted work…'));body.replaceChildren();
    try{
      const data=await get('scopes');if(!alive(id))return;
      if(!restored){if(data.lastUnavailable)throw Error('Your previous scope is unavailable. Select the portfolio explicitly to start again.');scope=data.lastScope?.repositories?.length?data.lastScope:{};restored=true;}
      const select=el('select');select.append(option('{}','Portfolio · all visible repositories'));
      const choices=new Set(['{}']);
      function choice(s,title){const k=JSON.stringify(s);if(!choices.has(k)){choices.add(k);select.append(option(k,title));}}
      for(const s of data.saved){const where=s.scope.item?data.items.find(i=>i.id===s.scope.item)?.title:s.scope.repositories.join(' + ');choice(s.scope,(where||'Portfolio')+' · '+s.objective);}
      for(const r of data.repositories)choice({repositories:[r]},'Project · '+r);
      for(const r of data.items)choice({repositories:[r.repository],item:r.id},'Workstream · '+r.title);
      if(choices.has(JSON.stringify(scope)))select.value=JSON.stringify(scope);
      else if(scope.repositories?.every(r=>data.repositories.includes(r))&&!scope.item){choice(scope,'Program · '+scope.repositories.join(', '));select.value=JSON.stringify(scope);}
      else { if(scope.repositories?.length)throw Error('Selected scope is unavailable. Choose a new scope explicitly.');select.value='{}';}
      const custom=el('details'),checks=el('div',null,'coord-projects');custom.append(el('summary','Combine projects into a program'),checks);
      const boxes=data.repositories.map(r=>{const c=el('input');c.type='checkbox';c.value=r;checks.append(labelled(r,c));return c;});
      custom.append(btn('Open selected projects',()=>{const repos=boxes.filter(c=>c.checked).map(c=>c.value);
        if(repos.length<2||repos.length>32){notice('Choose between two and 32 repositories.',true);return;}
        scope={repositories:repos};choice(scope,'Program · '+repos.join(', '));select.value=JSON.stringify(scope);custom.open=false;selectScope();
      }));
      scopePanel.replaceChildren(labelled('Coordinator scope',select),custom,btn('Refresh briefing',load));
      if(data.partial)scopePanel.append(el('p','Project choices cover a bounded board window.'));
      async function selectScope(){
        const mine=++ticket;body.replaceChildren(el('p','Switching scope…'));
        try{await get('select',{scope});if(alive(mine))await load();}catch(e){if(alive(mine))failure(body,e);}
      }
      select.onchange=()=>{scope=JSON.parse(select.value);selectScope();};
      const landing=el('input');landing.type='checkbox';try{landing.checked=localStorage.getItem('as.open.coordinator')!=='no';}catch{}
      landing.onchange=()=>{try{localStorage.setItem('as.open.coordinator',landing.checked?'yes':'no');}catch{notice('This browser cannot save the launch preference.',true);}};
      const launchLabel=labelled('Open Coordinator when Desktop starts',landing);launchLabel.className='coord-launch';scopePanel.append(launchLabel);
      await load();
    }catch(e){if(alive(id))failure(scopePanel,e);}
  }
  async function load(){
    stopCatchup();const id=++ticket;body.replaceChildren(el('p','Reading current evidence…'));
    try{
      const b=await get('brief',{scope});if(!alive(id))return;
      const hero=section(b.level+' brief');hero.classList.add('coord-hero');
      if(scope.repositories?.length)hero.prepend(el('div',scope.repositories.join(' + '),'coord-kicker'));
      hero.append(el('p',b.objective||'Set an objective to keep this work on track.','coord-objective'));
      const edit=el('details'),goal=el('textarea');goal.maxLength=1000;goal.value=b.objective;
      const role=el('select'),metric=el('select'),maximum=el('input');
      for(const [k,v] of Object.entries(roles))role.append(option(k,v));role.value=b.role;
      metric.append(option('','No numeric target'));for(const [k,v] of Object.entries(metrics))metric.append(option(k,v));metric.value=b.measure?.metric??'';
      maximum.type='number';maximum.min=0;maximum.max=10000;maximum.value=b.measure?.maximum??0;maximum.disabled=!metric.value;metric.onchange=()=>maximum.disabled=!metric.value;
      if(b.measure)hero.append(el('p',metrics[b.measure.metric]+' · '+b.measure.value+' observed · Target '+b.measure.maximum+' or fewer · '+b.measure.state+'. This measures recorded work only.'));
      edit.append(el('summary','Edit objective'),labelled('Desired outcome',goal),labelled('Coordinator focus',role),labelled('Measure progress with',metric),labelled('Maximum target',maximum),btn('Save objective',async e=>{
        if(metric.value&&(!maximum.value||!maximum.reportValidity()))return;e.currentTarget.disabled=true;try{await get('objective',{scope,revision:b.revision,objective:goal.value,role:role.value,target:metric.value?{metric:metric.value,maximum:Number(maximum.value)}:null});if(alive(id))await init();}catch(err){if(alive(id)){notice(err.message,true);await load();}}
      }));
      const reusable=el('details'),preset=el('textarea');preset.maxLength=1024;reusable.append(el('summary','Reuse this coordinator setup'),el('p','A preset contains only the focus and numeric target. It can be used in a different workspace without transferring any source records, goals, participants or permissions.'),labelled('Portable preset JSON',preset),
        btn('Generate preset',()=>{preset.value=writePreset(b);preset.focus();preset.select();}),
        btn('Preview preset in objective editor',()=>{try{const p=readPreset(preset.value);role.value=p.role;metric.value=p.target?.metric??'';maximum.value=p.target?.maximum??0;maximum.disabled=!metric.value;edit.open=true;goal.focus();notice('Preset loaded into the editor. Review the objective and save to apply.');}catch(e){notice(e.message,true);}}));
      const stats=el('dl',null,'briefing-counts');for(const [name,n] of [['Work items',b.work.length],['Unresolved commitments',b.work.reduce((n,r)=>n+r.open,0)],['Open decisions',b.decisions.reduce((n,g)=>n+g.requests.length,0)]]){const d=el('div');d.append(el('dt',name),el('dd',name==='Open decisions'&&b.unavailable.includes('decisions')?'Unknown':String(n)));stats.append(d);}
      const tools=section('Briefing tools');
      hero.append(stats,edit);
      const timestamp=el('p','Updated '+date(b.observedAt)+(b.partial?' · Partial coverage. Additional records may exist.':''),'fineprint coord-time');
      hero.append(timestamp);
      tools.append(el('p',roles[b.role],'coord-role'),reusable);
      tools.append(el('p',roleBriefs[b.role]),workflowExample({el,btn}));
      const changes=section('Since your last review'),returnStatus=el('p');
      returnStatus.setAttribute('aria-live','polite');changes.append(returnStatus);
      stopCatchup=quietCatchup({win:window,doc:document,connected:()=>alive(id),read:()=>get('brief',{scope}),show:fresh=>{
        returnStatus.textContent=!fresh?'Connection unavailable. Your draft and review position are preserved.':fresh.snapshot!==b.snapshot?'New evidence is available. Refresh the briefing when your draft is saved.':'Current evidence checked on return.';
      }});
      changes.append(el('p',b.reviewedAt?'Last reviewed '+date(b.reviewedAt)+'. Changes below cover records still visible.':'First review of this scope. This is your starting list.'));
      const events=el('ul');for(const v of b.changes.slice(0,20))events.append(el('li',v.kind+' · '+v.label+' · '+v.change));
      if(b.changes.length>20)events.append(el('li',(b.changes.length-20)+' more. Expand the complete change list before marking reviewed.'));
      if(b.priorCoverageChanged)changes.append(el('p','Previously reviewed evidence is no longer fully comparable. Some records may have expired or left this view.'));
      if(b.unavailable.length)changes.append(el('p','Temporarily unavailable · '+b.unavailable.join(', ')+'. Your review position has been kept.'));
      if(!b.changes.length)changes.append(el('p','No newly visible or updated records in this view.'));
      changes.append(events);
      let expanded=b.changes.length<=20;
      const mark=btn('Mark briefing reviewed',async e=>{e.currentTarget.disabled=true;try{await get('review',{scope,snapshot:b.snapshot});if(alive(id))await load();}catch(err){if(alive(id)){notice(err.message,true);await load();}}});mark.disabled=!!b.unavailable.length||!expanded||(!b.changes.length&&!!b.reviewedAt);
      if(!expanded)changes.append(btn('Show all changes',e=>{events.replaceChildren(...b.changes.map(v=>el('li',v.kind+' · '+v.label+' · '+v.change)));expanded=true;mark.disabled=!!b.unavailable.length;e.currentTarget.remove();}));
      changes.append(mark);
      const decisions=section('Needs your decision');
      if(!b.decisions.length)decisions.append(el('p',b.unavailable.includes('decisions')?'Decision inbox unavailable. Open requests may exist.':'No open decisions in this view.'));
      for(const g of b.decisions){const d=el('details');d.append(el('summary',g.title+' · '+g.requests.length+' request'+(g.requests.length===1?'':'s')));for(const r of g.requests){
        const record=el('article');const affected=b.work.filter(w=>r.blocked.includes(w.id)).map(w=>w.repository+' / '+w.title);record.append(el('p',r.question),el('p',affected.length?'Blocks '+affected.join(', '):'No visible work link'),el('small',r.approval?'Owner authentication required':'Decision request'),go('decisions','Review this request',r.id));d.append(record);
      }decisions.append(d);}
      decisions.append(el('p','Questions with the same title are displayed together. Each answer applies only to its original request.','fineprint'));
      const next=section('Recommended next steps');
      next.append(el('p','Ordered by open owner decisions, blocked work and review needs. Opening an item leaves its current claim unchanged.','fineprint'));
      for(const move of b.moves){const r=el('article');r.append(el('h3',move.label),el('p',move.reason),go(move.page,move.page==='decisions'?'Inspect decision':'Inspect commitments',move.id));next.append(r);}
      if(!b.moves.length)next.append(el('p','No evidenced exception in this scope.'));
      if(b.movesOmitted)next.append(el('p',b.movesOmitted+' additional suggestions are outside this short list.'));
      const work=section('Work and evidence');work.append(go('board','Open work board'));
      for(const w of [...b.work].sort((a,c)=>c.blocked-a.blocked||c.open-a.open||a.title.localeCompare(c.title))){
        const row=el('article');row.append(el('h3',w.title),el('p',w.repository+(w.stage?' · '+w.stage:'')+' · '+w.status+(w.expiredCheckpoint?' · Prior commitments expired':' · '+w.open+' unresolved')+' · '+w.blocked+' blocked'));
        if(w.latest)row.append(el('p','Latest source report · '+w.latest.summary));
        row.append(go('board','Inspect work item',w.id));
        if(w.nextStageId)row.append(go('board','Open next stage',w.nextStageId));
        if(w.handoff){
          const preview=el('details');preview.append(el('summary','Prepare '+w.handoff.stage+' handoff'),el('p','Create one available board item using this completion result. The next participant must claim it. No agent will be started.'),el('code',w.handoff.resultId+' · '+w.handoff.head));
          const deliveryId='coord-handoff-'+w.id;
          const apply=btn('Create '+w.handoff.stage+' work item',async()=>{apply.disabled=true;try{
            if(!await ensureFresh())return;
            await api('work-board/change',{action:'handoff',entryId:w.id,deliveryId});if(alive(id))await load();
          }catch(err){if(alive(id)){notice(err.message+' Refresh to inspect the stage before retrying.',true);apply.disabled=false;}}});preview.append(apply);row.append(preview);
        }
        work.append(row);
      }
      const evidence=section('Evidence for review');
      for(const ref of b.reports){
        const d=el('details');d.append(el('summary',ref.name),el('code',ref.digest));const output=el('pre');d.append(output);
        d.ontoggle=async()=>{output.textContent='';if(!d.open)return;try{
          const fresh=await get('brief',{scope});if(!alive(id)||!d.open)return;
          if(!fresh.reports.some(r=>r.id===ref.id&&r.digest===ref.digest))throw Error('Report is no longer in this scope.');
          const result=await api('artifacts/list',{entryId:ref.id}),r=result.items[0];
          if(r?.value.artifact.digest!==ref.digest)throw Error('Report reference changed.');
          if(alive(id)&&d.open)output.textContent='Source-authored report · '+r.value.artifact.text;
        }catch(e){if(alive(id)&&d.open)output.textContent=e.message;}};evidence.append(d);
      }
      if(!b.reports.length)evidence.append(el('p',b.unavailable.includes('reports')?'Report service unavailable. Existing evidence may still be present.':'No readable reports linked to these work items.'));
      const ops=section('Shared resources');ops.append(el('p','Inspect machine availability and reservations on the workspace queue before scheduling more work.'),go('machines','Open workspace machine queue'));
      const experts=section('Who has worked on this?'),query=el('input'),found=el('div');query.maxLength=300;query.required=true;
      const form=el('form'),search=el('button','Find evidence','secondary');form.append(labelled('Expertise topic',query),search);experts.append(form,found);found.setAttribute('aria-live','polite');
      form.onsubmit=async e=>{e.preventDefault();search.disabled=true;found.replaceChildren();
        try{const r=await get('expertise',{scope,query:query.value});if(!alive(id))return;
          if(!r.items.length)found.append(el('p','No matching evidence in this scope.'));
          for(const lane of r.items){const group=el('article');group.append(el('h3',lane.title),el('small',lane.provider+' · Native availability unverified'));
            for(const ref of lane.references){group.append(el('p',ref.kind+' · '+ref.label+' · Matched '+ref.matched.join(', ')));
              if(ref.workId)group.append(go('board','Inspect source work',ref.workId));if(ref.digest)group.append(el('code',ref.digest));}found.append(group);}
          if(r.partial)found.append(el('p','Partial results. Additional evidence may exist.'));
        }catch(err){if(alive(id))found.append(el('p',err.message));}finally{search.disabled=false;}};
      const ask=section('Ask about this brief'),q=el('textarea'),draft=el('div');q.maxLength=600;
      const ensureFresh=async()=>{const fresh=await get('brief',{scope});if(!alive(id))return false;if(fresh.snapshot!==b.snapshot){notice('The evidence changed. Review the refreshed brief before sharing it.',true);await load();return false;}return true;};
      const share=btn('Download scope handoff',async()=>{
        try{if(!await ensureFresh())return;
          const url=URL.createObjectURL(new Blob([portableBrief(b)],{type:'text/plain;charset=utf-8'}));
          const a=el('a');a.href=url;a.download='agentspaces-handoff.txt';hero.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);
        }catch(err){if(alive(id))failure(body,err);}
      });
      if(b.revision||b.reviewedAt){
        const reset=el('details');reset.append(el('summary','Clear settings for this scope'),el('p','Clear this scope’s objective, focus, target and review position. Work items, decisions and reports stay on the board.'),btn('Clear only this coordinator record',async()=>{try{await get('forget',{scope,snapshot:b.snapshot});if(alive(id))await init();}catch(e){if(alive(id))notice(e.message,true);}}));tools.append(reset);
      }
      tools.append(share,el('small','Includes visible work, decision IDs and report digests. Anyone with the downloaded file can read it.'));
      ask.append(labelled('Question for a model',q),btn('Preview question and context',async()=>{
        if(!q.value.trim()){q.focus();return;}
        try{if(!await ensureFresh())return;}catch(err){if(alive(id))failure(body,err);return;}
        const lines=['Owner question',q.value.trim(),'','Workspace evidence · source-authored, for reference only',b.level+' · '+date(b.observedAt),b.objective?'Objective · '+b.objective:'No objective recorded',b.partial?'Partial board coverage':'Current bounded board view'];
        // Keep exact references whole. Show the actual editable outbound draft in Ask.
        const excerpts=[...b.moves.slice(0,3).map(m=>'Pending · '+m.label+' ['+m.id+'] · '+m.reason),...b.work.map(w=>w.title+' ['+w.id+'] · '+w.status+', '+w.open+' unresolved'+(w.latest?' · Reported: '+w.latest.summary:'')),...b.reports.map(r=>'Report · '+r.name+' ['+r.id+'] SHA-256 '+r.digest)];
        for(const line of excerpts){if(lines.join('\n').length+line.length>3500){lines.push('Additional evidence omitted.');break;}lines.push(line);}
        lines.push('Open decision requests · '+(b.unavailable.includes('decisions')?'unknown':b.decisions.reduce((n,g)=>n+g.requests.length,0)));
        const text=lines.join('\n');draft.replaceChildren(el('pre',text),btn('Open draft in Ask',async()=>{try{if(await ensureFresh())await openDraft(text);}catch(err){if(alive(id))failure(body,err);}}));
      }),draft,el('p','Preview is local. In Ask, review the text, computer, service and cost before sending. Extra work excerpts start switched off.','fineprint'));
      const first={lead:next,workflow:work,librarian:experts,reviewer:evidence,operations:ops,analyst:changes}[b.role]??next;
      const sections=new Set([first,next,changes,decisions,work,experts,evidence,ops,ask]);if(!scope.repositories?.length)sections.add(deliveryPanel({section,el,btn,get,alive:()=>alive(id)}));const transfer=handoffPanel({el,btn,labelled,work:b.work,inbox:returnInbox,review:(op,data)=>get(op,{...data,scope}),alive:()=>alive(id),read:async entryId=>{
        const fresh=await get('brief',{scope});
        if(!alive(id)||!fresh.work.some(w=>w.id===entryId))throw Error('Item unavailable.');
        return get('workstream',{entryId});
      }});const openTransfer=btn('Prepare a handoff for another tool',()=>{
        transfer.open=true;transfer.scrollIntoView({block:'start'});transfer.querySelector('summary').focus({preventScroll:true});
      });openTransfer.className='primary coord-prepare';hero.insertBefore(openTransfer,edit);
      const queue=el('details'), queueBody=el('div');queue.append(el('summary','Answers awaiting review'),queueBody);
      let scanVersion=0;
      async function scan(offset){
        const version=++scanVersion;queueBody.replaceChildren(el('p','Checking permitted work…'));
        try{let pos=offset,r,partial=false;
          do{r=await get('return-queue',{scope,offset:pos});if(!alive(id)||version!==scanVersion||!queue.open)return;
            partial ||= r.partial; if(r.items.length||r.next===null)break;pos=r.next;
          }while(pos<=200);
          queueBody.replaceChildren();
          if(!r.items.length)queueBody.append(el('p',partial?'No visible answers in the checked work. Coverage is partial.':'No answers await review in the remaining work.'));
          for(const x of r.items)queueBody.append(btn(x.title+' · '+x.question+' ('+x.waiting+')',()=>{
            transfer.showReturn(x.workId,x.requestId);transfer.scrollIntoView({block:'start'});
          }));
          if(partial)queueBody.append(el('small','Coverage is partial. Some records may be unavailable.'));
          if(offset)queueBody.append(btn('First pending answers',()=>scan(0)));
          if(r.next!==null)queueBody.append(btn('Next work items',()=>scan(r.next)));
          queueBody.append(btn('Refresh review queue',()=>scan(offset)));
        }catch{if(alive(id)&&version===scanVersion)queueBody.replaceChildren(el('p','Review queue unavailable.'),btn('Retry queue',()=>scan(offset)));}
      }
      queue.ontoggle=()=>{if(queue.open)scan(0);else{++scanVersion;queueBody.replaceChildren();}};
      queue.className='coord-returns';
      // Keep current decisions and work above optional configuration.
      const priorities=new Set([first,decisions,changes,work,...sections]);
      const tracking=commitmentPanel({brief:b,scope,get,el,btn,go,option,labelled,alive:()=>alive(id),
        readOnly:navigator.userAgent.includes('AgentSpacesRemote/1'),reload:async()=>{
          if(!alive(id))return;
          await load();
          if(ticket===id+1)body.querySelector('.commitments h2')?.focus();
        }});
      body.replaceChildren(hero,...(tracking?[tracking]:[]),queue,transfer,...priorities,tools);queue.open=true;
      if(scope.item){
        const info=section('Resume this workstream');hero.after(info);info.append(el('p','Checking exact work item…'));
        const d=await get('workstream',{entryId:scope.item});if(!alive(id))return;
        info.replaceChildren(el('h2','Resume this workstream'),el('p',d.brief),el('p','Agreed approach · '+(d.checkpoint?.approach||'No current approach recorded')),el('p','Resume at · '+(d.checkpoint?.nextStep||'No current next step recorded')));
        for(const r of d.checkpoint?.rows??[])info.append(el('p',r.state+' · '+r.title+' · '+r.source));
        info.append(go('board','Update this work item',d.entryId));
      }
    }catch(e){if(alive(id))failure(body,e);}
  }
  init();
}
