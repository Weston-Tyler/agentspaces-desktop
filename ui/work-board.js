import { checkpointPanel } from "./work-checkpoint.js";
const element = (tag, text) => { const node = document.createElement(tag); if (tag === 'button') { node.className = 'secondary'; node.type = 'button'; } if (text !== undefined) node.textContent = text; return node; };
const field = (form, key, label, multiline = false, required = true) => {
  const wrapper = element('label', label), input = element(multiline ? 'textarea' : 'input');
  if (multiline) { input.rows = 3; input.className = 'work-board-text'; }
  input.name = key; input.required = required; input.maxLength = multiline ? 12000 : 2000;
  wrapper.append(input); form.append(wrapper); return input;
};
export function mountWorkBoard(root, { api, notice, targetEntry }) {
  root.replaceChildren();
  const heading = element('p', 'Claims reserve coordination work for a limited time. They do not authorize native execution or approve publication.');
  const refresh = element('button', 'Refresh board'), state = element('p'), cards = element('div'), lanes = element('section'), activity = element('details');
  const briefing=element('section'); briefing.className='card project-briefing'; let selectedRepo='';
  const recap=element('section'); recap.className='card';
  activity.className = 'card';
  lanes.className = 'card'; let refreshTimer;
  const create = element('details'), summary = element('summary', 'Create work item'), form = element('form');
  create.className = 'card work-board-create'; create.append(summary, form);
  const choice = element('label', 'Workflow'), recipe = element('select');
  for (const [value, label] of [['','Single item'],['research-build-review','Research → Build → Review']]) {
    const option = element('option', label); option.value = value; recipe.append(option);
  }
  choice.append(recipe); form.append(choice);
  for (const [key, label, multi] of [['title','Title'],['brief','Brief and acceptance checks',true],['repository','Repository'],['base','Exact base revision'],['allowedFiles','Allowed files or paths (one per line)',true]]) field(form,key,label,multi);
  const submit = element('button', 'Create work item'); submit.type = 'submit'; submit.className = 'primary'; form.append(submit);
  root.append(heading, refresh, state, briefing, recap, lanes, create, activity, cards);
  async function change(payload, button) {
    button.disabled = true;
    // Retain the same delivery identity after uncertain transport outcomes.
    if (!button.workOperation) button.workOperation = { ...payload, deliveryId: crypto.randomUUID() };
    try { await api('work-board/change', button.workOperation); button.workOperation = null; await load(); return true; }
    catch (e) { notice(e.message + ' Retry sends the same operation; refresh to inspect its state.', true); return false; }
    finally { button.disabled = false; }
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (await change({ action: 'create', ...(recipe.value ? { workflow:recipe.value } : {}), ...Object.fromEntries(new FormData(form)) }, submit)) { form.reset(); create.open = false; }
  });
  refresh.addEventListener('click', load);
  function reportButton(entryId,label) {
    const button=element('button',label);
    button.addEventListener('click',async()=>{button.disabled=true;try{const report=(await api('artifacts/list',{entryId})).items[0];const output=element('pre',`Untrusted source-authored report · SHA-256 ${report.value.artifact.digest}\nEntry ${report.entryId}\n\n${report.value.artifact.text}`);button.after(output);}catch(error){notice(error.message,true);}finally{button.disabled=false;}});
    return button;
  }
  function renderLanes(laneView) {
      lanes.replaceChildren(element('h2','Agent lanes'),element('p','Activity needs fresh native evidence. Revisions come from source-authored work results; they are not independently verified.'));
      const table = element('table'), header = element('tr');
      for (const title of ['Agent','Status / evidence','Branch / head','Last activity','Latest report']) header.append(element('th',title));
      table.append(header);
      for (const lane of laneView.items) {
        const row=element('tr');
        row.append(element('td',lane.title??lane.sessionId),element('td',`${lane.status} · ${lane.provenance.kind}`),element('td',lane.branch?`${lane.branch} @ ${lane.head}`:'Unknown'),element('td',lane.lastActivity?`${new Date(lane.lastActivity.at).toLocaleString()} · ${lane.lastActivity.kind}`:'Unknown'));
        const report=element('td');if(lane.lastReport)report.append(reportButton(lane.lastReport.entryId,`${lane.lastReport.name} v${lane.lastReport.version}`));else report.textContent='None';row.append(report);table.append(row);
      }
      lanes.append(table);if(laneView.truncated||Object.values(laneView.coverage).some(value=>value===true))lanes.append(element('p','Some source records are outside this bounded view.'));
  }
  function renderActivity(view) {
    activity.replaceChildren(element('summary', 'Observed work changes'));
    if (!view || view.available === false) { activity.append(element('p', view?.error?.message ?? 'Activity is unavailable.')); return; }
    activity.append(element('p', `Since ${new Date(view.startedAt).toLocaleString()} · Latest ${view.events.length} of ${view.totalObserved} observed events${view.truncated ? ' · Earlier observations omitted' : ''}.`),
      element('p', 'This activity resets when the companion restarts. Saved work stays on the board. Observations can omit intermediate changes and do not authorize or start work.'));
    if (!view.events.length) activity.append(element('p', 'No new work changes observed in this process.'));
    const labels = { WRITTEN: 'Written', TAKEN: 'Claim observed', COMPLETED: 'Completed', EXPIRED: 'Write lease expired', REAPPEARED: 'Claim expired; available again' };
    for (const event of [...view.events].reverse()) activity.append(element('p',
      `${new Date(event.observedAt).toLocaleString()} · ${labels[event.kind] ?? event.kind} · ${event.recordType === 'result' ? 'Progress/result record' : 'Work item'} · ${event.workEntryId ?? event.entryId}`));
  }
  async function refreshLanes() {
    if (!root.contains(state)) return;
    try { renderLanes(await api('lanes/list',{limit:200})); }
    catch { lanes.replaceChildren(element('p','Lane status unavailable; refresh after the connection recovers.')); }
    finally { if(root.contains(state))refreshTimer=setTimeout(refreshLanes,15000); }
  }
  async function load() {
    if(!root.contains(state))return;
    try {
      clearTimeout(refreshTimer);
      const [board, laneView, reports, continuations, decisions] = await Promise.all([api('work-board/list', { limit: 200 }), api('lanes/list', {limit:200}).catch(()=>null), api('artifacts/list', {limit:200}).catch(()=>null), api('work-board/continuations', {}).catch(()=>null), api('decisions/list',{limit:200}).catch(()=>null)]);
      if (!root.contains(state)) return;
      state.textContent = `${board.items.length} work items · Shared companion · Refreshed ${new Date(board.observedAt).toLocaleString()}${board.coverage.truncated ? ' · More items exist than this view can display' : ''}`;
      if(laneView)renderLanes(laneView);else lanes.replaceChildren(element("p","Lane status unavailable. Saved commitments remain readable.")); renderActivity(board.activity);
      cards.replaceChildren(); submit.disabled = false;
      const tracked=board.items.filter(i=>i.checkpoint);
      const unresolved=tracked.filter(i=>i.checkpoint.open>0);
      recap.replaceChildren(element('h2','Outstanding commitments'));
      recap.append(element('p', unresolved.length
        ? `${unresolved.reduce((n,i)=>n+i.checkpoint.open,0)} unresolved across ${unresolved.length} work items in this view. Blocked and deferred commitments stay on the list.`
        : 'No unresolved commitments recorded on readable checkpoints in this view.'));
      const expired=tracked.filter(i=>i.checkpoint.expired).length;
      if(expired)recap.append(element('p',`${expired} expired checkpoints have unknown outstanding work.`));
      if(board.coverage.truncated||board.coverage.malformed)recap.append(element('p','Partial coverage. Other or unreadable records are outside this recap.'));
      const summaries=new Map();
      const projects=[...new Set(board.items.map(row=>row.value.repository).filter(Boolean))].sort();
      if(!projects.includes(selectedRepo))selectedRepo='';
      const selector=element('select'),all=element('option','All visible repositories');all.value='';selector.append(all);
      for(const project of projects){const o=element('option',project);o.value=project;selector.append(o);}
      selector.value=selectedRepo;
      const scope=element('label','Briefing scope');scope.append(selector);
      const overview=element('div');
      const jump=(page,label)=>{const b=element('button',label);b.dataset.page=page;return b;};
      briefing.replaceChildren(element('h2','Project briefing'),scope,overview);
      function showBriefing(){
        selectedRepo=selector.value;
        const rows=board.items.filter(r=>!selectedRepo||r.value.repository===selectedRepo);
        const ids=new Set(rows.map(r=>r.entryId));
        const linked=(decisions?.items??[]).filter(d=>d.status==='open' && d.value.blockedWork?.some(id=>ids.has(id)));
        const checkpoints=rows.map(r=>r.checkpoint).filter(c=>c&&!c.expired);
        const metrics=element('dl');metrics.className='briefing-counts';
        for(const [name,value] of [['Visible work items',rows.length],['Unresolved commitments',checkpoints.reduce((n,c)=>n+c.open,0)],['Blocked commitments',checkpoints.reduce((n,c)=>n+c.blocked,0)]]){
          const metric=element('div');metric.append(element('dt',name),element('dd',String(value)));metrics.append(metric);
        }
        overview.replaceChildren(metrics,element('h3','Decisions holding up this work'));
        if(!decisions)overview.append(element('p','Decision inbox unavailable.'));
        else if(!linked.length)overview.append(element('p','No open decision explicitly linked to these visible items.'));
        for(const d of linked){
          const n=d.value.blockedWork.filter(id=>ids.has(id)).length;
          overview.append(element('p',d.value.title+' · '+n+' affected '+(n===1?'item':'items')));
        }
        if(rows.some(r=>r.checkpoint?.expired)||board.coverage.truncated||decisions?.truncated)overview.append(element('p','Some records are expired or outside this view.'));
        overview.append(jump('decisions','Review decision inbox'),jump('machines','Inspect machine queue'),jump('discover','Find prior thread work'));
      }
      selector.onchange=showBriefing;showBriefing();
      for(const i of unresolved.sort((a,b)=>b.checkpoint.blocked-a.checkpoint.blocked||b.checkpoint.at.localeCompare(a.checkpoint.at))){
        const c=i.checkpoint, pick=element('button', `${i.value.title} · ${c.open} unresolved · ${c.blocked} blocked · ${c.deferred} deferred`);
        pick.addEventListener('click',()=>{const panel=summaries.get(i.entryId);if(panel){panel.open=true;panel.querySelector('summary').focus();panel.scrollIntoView({block:'nearest'});}});
        recap.append(pick);
      }
      if (!board.items.length) cards.append(element('p','No work items yet. Create the first brief above.'));
      for (const item of board.items) {
        const card = element('section'); card.className = 'card work-board-item';
        card.append(element('h2',item.value.title ?? item.entryId),Object.assign(element('span',item.status),{className:'pill'}),element('p',item.value.brief ?? ''),
          element('p',`Repository: ${item.value.repository ?? 'Unspecified'} · Base: ${item.value.base ?? 'Unspecified'}`),
          element('pre',item.value.allowedFiles ?? ''),element('p',`Entry: ${item.entryId}`));
        const checkpoint=checkpointPanel(item,{api,notice,load,element,field});
        summaries.set(item.entryId,checkpoint);card.append(checkpoint);
        if (item.value.workflow) {
          const workflow = item.value.workflow;
          card.append(element('h3', 'Workflow stage · ' + workflow.stage), element('p', workflow.instructions));
          if (workflow.previousEntryId) {
            const evidence = element('button', 'Read previous stage evidence');
            evidence.addEventListener('click', async () => {
              evidence.disabled = true;
              try {
                const previous = await api('work-board/list', { entryId:workflow.previousEntryId });
                const result = previous.items[0]?.results.find(row => row.entryId === workflow.previousResultEntryId);
                if (!result) throw new Error('Previous completion evidence is unavailable');
                const {summary, branch, head, evidence:notes} = result.value;
                evidence.replaceWith(element('pre', [summary, branch + ' @ ' + head, notes].join('\n')));
              } catch (error) { notice(error.message, true); evidence.disabled = false; }
            });
            card.append(evidence);
          }
          if (item.nextStageEntryId) card.append(element('p','Next stage entry · ' + item.nextStageEntryId));
          else if (item.status === 'completed' && workflow.stage !== 'review') {
            const advance = element('button', workflow.stage === 'research' ? 'Create build handoff' : 'Create review handoff');
            advance.addEventListener('click', () => change({ action:'handoff', entryId:item.entryId }, advance)); card.append(advance);
          }
        }
        if (item.holder) card.append(element('p',`Claim holder: ${item.holderLabel ?? item.holder} · Expires ${new Date(item.claimExpiresAt).toLocaleString()}`));
        if (item.resultsTruncated) card.append(element('p',`Showing the latest 20 of ${item.resultCount} progress/result records.`));
        for (const result of item.results) card.append(element('p',`${result.value.status ?? 'Reported result'}: ${result.value.summary ?? result.value.result ?? ''}\n${result.value.branch ?? ''} @ ${result.value.head ?? ''}\n${result.value.evidence ?? ''}`));
        const continuation=continuations?.items.find(row=>row.workEntryId===item.entryId);
        if (continuation) {
          card.append(element('p',`Continuation: ${continuation.state.replaceAll('_',' ')} · ${continuation.step?.summary??''}`),
            element('p',`Native activity: ${continuation.nativeObservation?.state??'unknown'} · ${continuation.nativeObservation?.reason??'No observation available'}`),
            element('p',`Wake delivery: ${continuation.nativeDelivery?.status??'Not recorded'}. Delivery does not establish that the task ran.`));
        }
        const latestContinuation = item.results.at(-1)?.value.continuation;
        if (latestContinuation) card.append(element('p',`Next step: ${latestContinuation.state} · ${latestContinuation.summary} · ${latestContinuation.kind}`));
        const reportArea=element('div');
        if(!reports)reportArea.append(element('p','Report lookup unavailable.'));
        for (const report of (reports?.items??[]).filter(row=>row.value.workEntryId===item.entryId)) reportArea.append(reportButton(report.entryId,`${report.value.name} v${report.value.version} · ${report.value.source.participantId}`));
        card.append(reportArea);
        if (item.status === 'claimed') {
          const drop=element('details'),dropForm=element('form');drop.append(element('summary','Attach report (claim holder only)'),dropForm);
          field(dropForm,'name','Report label, e.g. report.md').maxLength=120;
          field(dropForm,'text','Report text (16 KiB UTF-8 maximum)',true).maxLength=16384;
          field(dropForm,'previousEntryId','Previous artifact entry ID for a new version',false,false);
          const upload=element('button','Save report');upload.type='submit';dropForm.append(upload);card.append(drop);
          dropForm.addEventListener('submit',async event=>{event.preventDefault();upload.disabled=true;
            const values=Object.fromEntries(new FormData(dropForm));if(!values.previousEntryId)delete values.previousEntryId;
            upload.artifactOperation??={...values,workEntryId:item.entryId,mediaType:'text/markdown',deliveryId:crypto.randomUUID()};
            try{await api('artifacts/create',upload.artifactOperation);upload.artifactOperation=null;await load();}catch(error){notice(error.message+' Retry keeps the same upload identity.',true);}finally{upload.disabled=false;}
          });
        }
        if (item.status === 'available') {
          const claim = element('button','Claim for 15 minutes');
          claim.addEventListener('click', () => change({ action:'claim',entryId:item.entryId,leaseMinutes:15 },claim)); card.append(claim);
        }
        if (item.status === 'claimed') {
          const renew = element('button','Renew my claim for 15 minutes');
          renew.addEventListener('click', () => change({action:'renew',entryId:item.entryId,leaseMinutes:15},renew)); card.append(renew);
          const details = element('details'); details.append(element('summary','Record progress or completion (claim holder only)'));
          const update = element('form'), status = element('select'); status.name = 'status';
          for (const value of ['in_progress','blocked']) { const option = element('option',value.replace('_',' ')); option.value = value; status.append(option); }
          update.append(status); field(update,'summary','Progress / result',true); field(update,'branch','Branch'); field(update,'head','Exact head'); field(update,'evidence','Tests, evidence and limitations',true);
          const progress = element('button','Save progress'), complete = element('button','Complete with evidence'); progress.type = 'submit'; complete.type = 'button';
          update.append(progress,complete); details.append(update); card.append(details);
          update.addEventListener('submit', event => { event.preventDefault(); change({action:'update',entryId:item.entryId,...Object.fromEntries(new FormData(update))},progress); });
          complete.addEventListener('click', () => { if (update.reportValidity()) change({action:'complete',entryId:item.entryId,...Object.fromEntries(new FormData(update))},complete); });
        }
        cards.append(card);
        if(targetEntry===item.entryId){checkpoint.open=true;card.tabIndex=-1;card.focus();card.scrollIntoView({block:'start'});targetEntry=null;}
      }
      if(targetEntry){notice("The selected item is no longer in the current board window.",true);targetEntry=null;}
    } catch (e) { cards.replaceChildren(); briefing.replaceChildren(); recap.replaceChildren(); lanes.replaceChildren(); state.textContent = e.message; submit.disabled = true; activity.replaceChildren(element('p', 'Activity unavailable; refresh after access or connection recovers.')); }
    finally { if(root.contains(state))refreshTimer=setTimeout(refreshLanes,15000); }
  }
  load();
}
