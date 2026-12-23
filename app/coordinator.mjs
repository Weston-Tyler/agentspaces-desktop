import {ownerCommitments} from './coordinator-commitments.mjs';
// Read projections from their owners. Private owner preferences can never authorize work.
import {createHash} from 'node:crypto';
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ttl=30*86400000;
const fields=(o,allowed)=>{if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(k=>!allowed.includes(k)))throw Error('Unknown coordinator field');};
const within=(s,n)=>typeof s==='string'&&s.length>0&&s.length<=n;
const stop=new Set('a an and are as at be by can did do does for from has have how i in is it me of on or our the this to was what which who with worked knows about'.split(' '));
const tokens=s=>new Set(String(s??'').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu)??[]);
function canonical(input={}) {
  fields(input,['repositories','item']);
  const repos=input.repositories??[];
  if(!Array.isArray(repos)||repos.length>32||repos.some(r=>!within(r,500)))throw Error('Choose up to 32 repository names');
  if(input.item!==undefined&&(!within(input.item,100)||repos.length!==1))throw Error('Choose one repository for a workstream');
  return {repositories:[...new Set(repos)].sort(),item:input.item??null};
}
const compact=(s,n)=>String(s??'').slice(0,n);
const objectFields={
  commitment:['scope','id','action','revision','lead','next','dueAt','resultId','hash','head'],
  evidence:['scope','id','resultId','hash'],scopes:[],brief:['scope'],select:['scope'],review:['scope','snapshot'],forget:['scope','snapshot'],objective:['scope','revision','objective','role','target'],expertise:['scope','query']};
export function coordinator(engine,method,input={}) {
  if(!Object.hasOwn(objectFields,method))throw Error('Unknown coordinator operation');
  fields(input,objectFields[method]);
  const scope=canonical(input.scope),board=engine.workBoard,all=board.view(null,{limit:200});
  const p=engine.workspace.index.profile,now=engine.clock(),realm=hash([all.groupId,p.id,p.account]),key=hash([realm,scope]);
  const store=engine.store,records=store.data.coordinatorPreferences??[],live=records.filter(r=>r.until>now);
  const prefs=live.find(r=>r.key===key)??{};
  const visibleRepos=[...new Set(all.items.map(r=>r.value.repository).filter(Boolean))].sort();
  if(method==='scopes'){
    const last=live.filter(r=>r.realm===realm&&r.openedAt!==undefined).sort((a,b)=>b.openedAt-a.openedAt).at(0);
    const restorable=last&&last.scope.repositories.every(v=>visibleRepos.includes(v))&&(!last.scope.item||all.items.some(i=>i.entryId===last.scope.item));
    return {lastScope:restorable?{repositories:last.scope.repositories,...(last.scope.item?{item:last.scope.item}:{})}:null,lastUnavailable:!!last&&!restorable,repositories:visibleRepos,items:all.items.map(r=>({id:r.entryId,title:r.value.title,repository:r.value.repository})),partial:!!all.coverage.truncated,
      saved:live.filter(r=>r.realm===realm&&r.objective&&r.scope.repositories.every(v=>visibleRepos.includes(v))&&(!r.scope.item||all.items.some(i=>i.entryId===r.scope.item))).map(r=>({scope:{repositories:r.scope.repositories,...(r.scope.item?{item:r.scope.item}:{})},objective:r.objective}))};
  }
  // A missing selection must never broaden into the portfolio.
  if(scope.repositories.some(r=>!visibleRepos.includes(r))||scope.item&&!all.items.some(r=>r.entryId===scope.item&&r.value.repository===scope.repositories[0]))throw Error('Selected scope unavailable in the current permitted board window');
  function persist(patch){
    const next=live.filter(r=>r.key!==key);
    if(next.length>=128)throw Error('Coordinator saved-scope limit reached');
    store.data.coordinatorPreferences=[...next,{...prefs,...patch,realm,key,scope,until:now+ttl}];
    try{store.save();}catch(e){store.data.coordinatorPreferences=records;throw e;}
  }
  if(method==='select'){
    persist({openedAt:Math.max(now,...live.filter(r=>r.realm===realm&&r.openedAt!==undefined).map(r=>r.openedAt+1))});return {selected:true};
  }
  if(method==='objective'){
    if(!Number.isSafeInteger(input.revision)||input.revision!==(prefs.revision??0))throw Error('Objective changed. Refresh before editing.');
    if(typeof input.objective!=='string'||input.objective.length>1000)throw Error('Objective must fit in 1000 characters');
    const role=input.role??prefs.role??'lead';
    if(!['lead','workflow','librarian','reviewer','operations','analyst'].includes(role))throw Error('Unknown coordinator role');
    const target=input.target===undefined?prefs.target??null:input.target;
    if(target!==null){fields(target,['metric','maximum']);if(!['unresolved','blocked','decisions'].includes(target.metric)||!Number.isSafeInteger(target.maximum)||target.maximum<0||target.maximum>10000)throw Error('Invalid objective metric or maximum');}
    persist({objective:input.objective.trim(),role,target,revision:input.revision+1});return {revision:input.revision+1};
  }
  const rows=all.items.filter(r=>(!scope.repositories.length||scope.repositories.includes(r.value.repository))&&(!scope.item||r.entryId===scope.item));
  const notes=ownerCommitments({realm,store,now,rows});
  if(method==='commitment'||method==='evidence')return notes.apply(input,method==='evidence');
  const ids=new Set(rows.map(r=>r.entryId));
  const unavailable=[];
  function supplement(name,read){try{return read();}catch{unavailable.push(name);return {items:[],truncated:true};}}
  const artifactView=supplement('reports',()=>board.artifacts(null,{limit:200}));
  const reports=artifactView.items.filter(r=>ids.has(r.value.workEntryId));
  if(method==='expertise'){
    if(!within(input.query?.trim?.(),300))throw Error('Enter a topic of up to 300 characters');
    const terms=new Set([...tokens(input.query)].filter(t=>!stop.has(t)));
    if(!terms.size)throw Error('Include at least one specific topic word');
    const sources=new Map();
    for(const s of engine.catalog){
      if(s.scopeId!==p.id||s.account!==p.account||!engine.workspace.sessionAllowed(s))continue;
      const g=engine.permissions(s);if(g.enrolled&&g.retrieve&&g.share)sources.set(s.id,s);
    }
    const ledger=new Map();
    const link=(actor,id,label,detail,digest,kind,workId,weight)=>{
      if(!sources.has(actor))return;
      const words=tokens(label+' '+detail),matched=[...terms].filter(t=>words.has(t));
      if(!matched.length)return;
      const list=ledger.get(actor)??[];list.push({id,label:compact(label,180),digest,kind,workId,matched,score:weight*matched.length});ledger.set(actor,list);
    };
    for(const r of rows)for(const v of r.results)link(v.value.actor,v.entryId,v.value.summary??r.value.title,r.value.title,v.hash,'work result',r.entryId,3);
    for(const r of reports)link(r.value.source.participantId,r.entryId,r.value.name,'',r.value.artifact.digest,'report',r.value.workEntryId,5);
    // Thread metadata can belong to several projects. Only the portfolio searches it.
    if(!scope.repositories.length)for(const s of sources.values())link(s.id,s.id,s.title,(s.topics??[]).join(' '),null,'thread metadata',null,1);
    const items=[...ledger].map(([id,refs])=>{
      refs.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
      return {id,title:scope.repositories.length?id:sources.get(id).title,provider:sources.get(id).provider,score:refs.slice(0,3).reduce((n,r)=>n+r.score,0),references:refs.slice(0,3),availability:'unverified'};
    }).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
    return {items:items.slice(0,20),partial:!!(items.length>20||artifactView.truncated||all.coverage.truncated||rows.some(r=>r.resultsTruncated)||engine.workspace.index.hasMore),observedAt:now};
  }
  const found=supplement('decisions',()=>board.decisions(null,{limit:200}));
  const decisions=found.items.filter(d=>!scope.repositories.length||d.value.blockedWork?.length&&d.value.blockedWork.every(id=>ids.has(id)));
  const groups=new Map(),versions=new Map(),details=new Map();
  const observe=(kind,id,label,version)=>{const k=kind+'/'+id;versions.set(k,hash(version));details.set(k,{kind,id,label});};
  const work=rows.map(r=>{
    const c=r.checkpoint,last=r.results.at(-1);
    const followUp=notes.describe(r);
    observe('work',r.entryId,r.value.title,[r.hash,r.status,r.holder,r.nextStageEntryId,c?.revision,c?.expired,r.resultCount,last?.hash,followUp.commitmentRevision,followUp.commitment?.state]);
    return {...followUp,id:r.entryId,title:r.value.title,repository:r.value.repository,status:r.status,open:c?.open??0,blocked:c?.blocked??0,expiredCheckpoint:!!c?.expired,
      revision:c?.revision??0,stage:r.value.workflow?.stage??null,nextStageId:r.nextStageEntryId??null,
      handoff:r.status==='completed'&&!r.nextStageEntryId&&r.value.workflow?.template==='research-build-review'&&['research','build'].includes(r.value.workflow.stage)&&last?.value.status==='completed'?{stage:r.value.workflow.stage==='research'?'build':'review',head:last.value.head,resultId:last.entryId}:null,latest:last?{id:last.entryId,hash:last.hash,head:last.value.head??'',evidencePreview:compact(last.value.evidence,240),summary:compact(last.value.summary,360),at:last.value.at}:null};
  });
  for(const d of decisions){
    observe('decision',d.entryId,d.value.title,[d.hash,d.status,d.approvalDelivery,d.answer?.entryId,d.revocation?.entryId]);
    if(d.status!=='open')continue;
    const title=d.value.title,groupKey=title.trim().toLowerCase().replace(/\s+/g,' ');
    const group=groups.get(groupKey)??{title,requests:[]};
    group.requests.push({id:d.entryId,hash:d.hash,question:compact(d.value.question,1000),approval:!!d.value.approval,blocked:(d.value.blockedWork??[]).filter(id=>ids.has(id))});groups.set(groupKey,group);
  }
  for(const r of reports)observe('report',r.entryId,r.value.name,[r.hash,r.value.artifact.digest]);
  const fingerprints=Object.fromEntries([...versions].sort(([a],[b])=>a.localeCompare(b)));
  const snapshot=hash([key,prefs.revision??0,fingerprints,!!all.coverage.truncated,!!all.coverage.malformed,!!found.truncated,!!artifactView.truncated,rows.some(r=>r.resultsTruncated)]);
  if(method==='forget'){
    if(snapshot!==input.snapshot)throw Error('Briefing changed. Refresh before clearing this scope.');
    store.data.coordinatorPreferences=live.filter(r=>r.key!==key);
    try{store.save();}catch(err){store.data.coordinatorPreferences=records;throw err;}
    return {cleared:true};
  }
  if(method==='review'){
    if(unavailable.length)throw Error('Some evidence is unavailable. Refresh before marking reviewed.');
    if(snapshot!==input.snapshot)throw Error('Briefing changed. Read the current evidence before marking reviewed.');
    persist({review:{at:now,fingerprints}});return {reviewedAt:now};
  }
  const previous=prefs.review;
  const changes=[...versions].filter(([k,v])=>!previous||previous.fingerprints[k]!==v).map(([k])=>({...details.get(k),change:previous?.fingerprints[k]?'updated':'new'}));
  const moves=[];
  for(const group of groups.values())for(const req of group.requests) moves.push({priority:0,page:'decisions',id:req.id,label:group.title,reason:'Open decision'+(req.blocked.length?' linked to '+req.blocked.length+' visible work item(s).':'.')});
  for(const w of work){
    if(w.commitment?.state==='accepted')continue;
    if(['superseded','overdue'].includes(w.commitment?.state))
      moves.push({priority:1,page:'board',id:w.id,label:w.title,reason:w.commitment.state==='overdue'?'Follow-up overdue. Review the next step.':'Result changed since acceptance. Review the latest evidence.'});
    else if(w.expiredCheckpoint)moves.push({priority:1,page:'board',id:w.id,label:w.title,reason:'The commitment record expired. Verify the remaining work.'});
    else if(w.blocked)moves.push({priority:1,page:'board',id:w.id,label:w.title,reason:w.blocked+' blocked commitment(s). Inspect the recorded reason.'});
    else if(w.status==='available'&&w.open)moves.push({priority:2,page:'board',id:w.id,label:w.title,reason:'Unresolved commitments with no current claim. Review ownership.'});
    else if(w.status==='completed'&&w.latest)moves.push({priority:3,page:'board',id:w.id,label:w.title,reason:'Completion reported. Inspect its evidence before acceptance.'});
  }
  moves.sort((a,b)=>a.priority-b.priority||a.id.localeCompare(b.id));
  const partial=!!(all.coverage.truncated||all.coverage.malformed||found.truncated||artifactView.truncated||rows.some(r=>r.resultsTruncated));
  const target=prefs.target;
  let measure=null;
  if(target){
    const value=target.metric==='decisions'?[...groups.values()].reduce((n,g)=>n+g.requests.length,0):work.reduce((n,w)=>n+(target.metric==='blocked'?w.blocked:w.open),0);
    const missing=all.coverage.truncated||all.coverage.malformed||(target.metric==='decisions'?found.truncated:!rows.length||rows.some(r=>r.checkpoint?.expired||(!r.checkpoint&&r.status!=='completed')));
    measure={...target,value,state:missing?'incomplete':value<=target.maximum?'within-target':'above-target'};
  }
  return {unavailable,priorCoverageChanged:!!previous&&Object.keys(previous.fingerprints).some(k=>!versions.has(k)),role:prefs.role??'lead',measure,moves:moves.slice(0,8),movesOmitted:Math.max(0,moves.length-8),level:scope.item?'Workstream':scope.repositories.length>1?'Program':scope.repositories.length?'Project':'Portfolio',objective:prefs.objective??'',revision:prefs.revision??0,
    observedAt:now,snapshot,reviewedAt:previous?.at??null,changes,work,decisions:[...groups.values()],reports:reports.map(r=>({id:r.entryId,name:r.value.name,digest:r.value.artifact.digest,workId:r.value.workEntryId})),
    partial,authority:'Observe and prepare. Execution and approval stay with the owning tools.'};
}

// Share only the exact work record under the existing source-bound board grant.
// Owner objectives, review bookmarks, other work and approval credentials are never included.
export function workstreamBrief(board,binding,input) {
  fields(input,['entryId']);if(!within(input.entryId,100))throw Error('Exact work item required');
  const item=board.view(binding,{entryId:input.entryId}).items[0];
  if(!item)throw Error('Work item unavailable');
  const {entryId,value,status,checkpoint:c}=item;
  const ds=board.decisions(binding,{limit:200}),reports=board.artifacts(binding,{workEntryId:entryId,limit:20});
  return {entryId,title:value.title,brief:value.brief,repository:value.repository,base:value.base,status,
    checkpoint:c?.expired?{expired:true}:c?{revision:c.revision,approach:c.approach,nextStep:c.nextStep,open:c.open,rows:c.rows.map(r=>({id:r.id,state:r.state,title:r.title,source:r.source}))}:null,
    decisions:ds.items.filter(d=>d.status==='open'&&d.value.blockedWork?.length===1&&d.value.blockedWork[0]===entryId).map(d=>({id:d.entryId,title:d.value.title,hash:d.hash})),
    reports:reports.items.map(r=>({id:r.entryId,name:r.value.name,digest:r.value.artifact.digest})),
    partial:!!(ds.truncated||reports.truncated),authority:'Shared context only. No work was assigned, approved or started.'};
}
