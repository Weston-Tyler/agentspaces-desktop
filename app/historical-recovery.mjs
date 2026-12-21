import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync,renameSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {activityMillis} from './agent-selection.mjs';
const digest=value=>createHash('sha256').update(value).digest('hex');
const strict=(input,keys)=>{if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!keys.includes(k)))throw Error('Invalid historical recovery field');};
const safeText=text=>String(text).replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|Bearer\s+\S+)/gi,'[redacted credential]').replace(/((?:password|api[_ -]?key|access[_ -]?token)\s*[:=]\s*)\S+/gi,'$1[redacted]');
export function selectHistoricalEvidence(messages,previous=[]){
 const rows=[...previous];
 for(const message of messages){
  if(!['assistant','user'].includes(message.role)||typeof message.text!=='string')continue;
  const hash=digest(message.text),lines=message.text.split(/\n+/).map(s=>s.trim()).filter(Boolean);
  const salient=lines.filter(line=>/\b(decid|chose|chosen|reject|fail|block|unfinish|pending|result|test|implement|investigat|finding|proved|verified|conclu|handoff|abandon|learn|TODO|next step|question)/i.test(line));
  // Excerpts are source statements, never inferred current capabilities or decisions.
  for(const [index,line] of (salient.length?salient:lines.slice(0,1)).slice(0,3).entries()){
   const text=safeText(line).slice(0,320),score=salient.length?2:1;
   const item={messageId:String(message.id).slice(0,200),at:message.at??null,role:message.role,sha256:hash,text,score};
   if(!rows.some(r=>r.sha256===hash&&r.text===text))rows.push(item);
  }
 }
 return rows.sort((a,b)=>b.score-a.score).slice(0,16);
}
// A regenerable projection of permitted native records, not a work registry,
// AgentCard publication, authority grant or native execution controller.
export class HistoricalRecovery {
 constructor(engine){this.engine=engine;this.running=false;this.path=join(engine.store.root,'historical-findings.json');this.saved=null;}
 access(binding){
  const p=this.engine.workspace.index?.profile;
  if(!p?.active||p.policy!=='local-retrieval')throw Error('Active retrieval workspace required');
  if(binding){const caller=this.engine.discussions.participant(binding);if(caller.scopeId!==p.id||caller.account!==p.account||!this.engine.permissions(caller).retrieve)throw Error('Historical source scope denied');}
  return p;
 }
 data(){
  const p=this.access(null);
  if(!this.saved&&existsSync(this.path)){const info=lstatSync(this.path);if(!info.isFile()||info.isSymbolicLink()||info.size>32*1024*1024)throw Error('Invalid historical index');this.saved=JSON.parse(readFileSync(this.path,'utf8'));}
  const saved=this.saved;
  if(saved&&(saved.schema!==1||saved.scopeId!==p.id||saved.account!==p.account))throw Error('Historical index belongs to another scope');
  return saved??{schema:1,scopeId:p.id,account:p.account,records:{},batches:{}};
 }
 source(id,binding=null){
  const p=this.access(binding),s=this.engine.session(id),g=this.engine.permissions(s);
  if(s.fixture||!['codex','claude'].includes(s.provider)||s.scopeId!==p.id||s.account!==p.account||!s.cwd||!g.enrolled||!g.content||!g.share||!g.retrieve||!this.engine.workspace.sessionAllowed(s))throw Error('Historical source unavailable');
  return s;
 }
 save(data){this.access(null);const bytes=JSON.stringify(data);if(Buffer.byteLength(bytes)>32*1024*1024||Object.keys(data.records).length>5000)throw Error('Historical index capacity reached');writeFileSync(this.path+'.tmp',bytes,{mode:0o600});renameSync(this.path+'.tmp',this.path);this.saved=data;}
 status(input={},binding=null){
  strict(input,[]);this.access(binding);const saved=this.data(),counts={pending:0,partial:0,scanned:0,unavailable:0,source_changed:0,blocked:0};let eligible=0,latestPages=0;
  for(const s of this.engine.catalog){try{this.source(s.id,binding);eligible++;const r=saved.records[s.id];counts[r?.state??'pending']++;latestPages+=r?.pages??0;}catch{if(!binding)counts.blocked++;}}
  return {eligible,counts,latestPages,running:this.running,modelCalls:0,authority:'Derived historical evidence only; native sources and current grants remain authoritative',coverage:'scanned means the supported text-message pagination ended, not semantic completeness or current correctness'};
 }
 search(input={},binding=null){
  strict(input,['query','limit','sourceId']);this.access(binding);const {query='',limit=20,sourceId}=input;
  if(typeof query!=='string'||query.length>500||!Number.isInteger(limit)||limit<1||limit>50||sourceId!==undefined&&(typeof sourceId!=='string'||sourceId.length>300))throw Error('Invalid historical query');
  if(sourceId)this.source(sourceId,binding);
  const words=query.toLowerCase().trim().split(/\s+/).filter(Boolean),items=[];
  for(const [id,row]of Object.entries(this.data().records)){
   if(sourceId&&id!==sourceId)continue;
   let source;try{source=this.source(id,binding);}catch{continue;}
   const text=[source.title,...row.evidence.map(e=>e.text)].join(' ').toLowerCase();if(!words.every(w=>text.includes(w)))continue;
   const value={sourceId:id,nativeThreadId:source.nativeThreadId,title:source.title,provider:source.provider,sourceVersion:row.sourceVersion??null,sourceUpdatedAt:row.sourceUpdatedAt??null,capturedAt:row.capturedAt,state:row.state,historical:true,stale:row.catalogVersion!==source.sourceVersion,pages:row.pages,extractionBudgetReached:row.pages>=256&&row.state==='partial',messagesObserved:row.messagesObserved,reason:row.reason??null,excerpt:row.evidence[0]?.text??'',evidenceCount:row.evidence.length,contentTrust:'untrusted historical source statements',capabilitiesVerified:false,coverage:{paginationEnded:row.state==='scanned',completeHistory:false,selectedExcerpts:true,toolOutputsIncluded:false}};
   if(sourceId){value.evidence=row.evidence;value.provenanceChain=row.provenanceChain;value.previousCheckpointHash=row.previousCheckpointHash??null;}
   items.push(value);
  }
  items.sort((a,b)=>b.capturedAt.localeCompare(a.capturedAt)||a.sourceId.localeCompare(b.sourceId));
  return {items:items.slice(0,limit),total:items.length,truncated:items.length>limit,modelCalls:0};
 }
 async batch(input={},binding=null){
  strict(input,['deliveryId','limit','host','olderThanDays','retryUnavailable']);if(binding)throw Error('Historical backfill is owner-only');this.access(null);
  const {deliveryId,limit=5,host,olderThanDays=1,retryUnavailable=false}=input;
  if(typeof deliveryId!=='string'||!/^[A-Za-z0-9-]{8,100}$/.test(deliveryId)||!Number.isInteger(limit)||limit<1||limit>5||!Number.isInteger(olderThanDays)||olderThanDays<0||olderThanDays>3650||typeof retryUnavailable!=='boolean'||host!==undefined&&(typeof host!=='string'||host.length>100))throw Error('Invalid historical batch');
  const data=this.data(),fingerprint=digest(JSON.stringify([limit,host??null,olderThanDays,retryUnavailable]));
  if(data.batches[deliveryId]){const prior=data.batches[deliveryId];if(prior.fingerprint!==fingerprint)throw Error('Historical delivery ID conflict');if(prior.result)return {...prior.result,duplicate:true};}
  if(this.running)throw Error('Historical batch already running');this.running=true;
  const touched=[];
  try{
   const before=data.batches[deliveryId];
   const selected=before?.selected??this.engine.catalog.filter(s=>{
    try{this.source(s.id);}catch{return false;}
    const at=activityMillis(s.updatedAt)??activityMillis(s.sourceVersion),row=data.records[s.id];
    return (row?.pages??0)<256&&(!host||s.host===host)&&at!==null&&at<=this.engine.clock()-olderThanDays*86400000&&(!row||row.state==='partial'||retryUnavailable&&row.state==='unavailable');
   }).sort((a,b)=>(data.records[a.id]?.pages??0)-(data.records[b.id]?.pages??0)||(activityMillis(a.updatedAt)??0)-(activityMillis(b.updatedAt)??0)||a.id.localeCompare(b.id)).slice(0,limit).map(s=>s.id);
   data.batches[deliveryId]??={fingerprint,selected,completed:[]};this.save(data);
   for(const id of selected){
    if(data.batches[deliveryId].completed.includes(id))continue;
    let adapter,source;
    try{
     source=this.source(id);const row=data.records[id];
     if(row?.pages>=256)continue;
     adapter=this.engine.nativeFactory({host:source.host,provider:source.provider});await adapter.open();this.source(id);
     if(typeof adapter.historyPage!=='function')throw Error('unsupported');
     const page=await adapter.historyPage(source,this.engine.target(source),row?.cursor??null,row?.sourceVersion??null);
     const current=this.source(id);if(current.nativeThreadId!==source.nativeThreadId||current.cwd!==source.cwd||current.sourceVersion!==source.sourceVersion)throw Error('changed');
     if(!page||!Array.isArray(page.messages)||page.messages.length>100||JSON.stringify(page).length>262144||typeof page.sourceVersion!=='string'||page.messages.some(m=>typeof m.id!=='string'||typeof m.text!=='string')||page.nextCursor!==null&&(typeof page.nextCursor!=='string'||page.nextCursor.length>2048))throw Error('unsupported');
     if(row?.sourceVersion&&page.sourceVersion!==row.sourceVersion||page.nextCursor!==null&&page.nextCursor===row?.cursor)throw Error('changed');
     const pageHash=digest(JSON.stringify(page));
     data.records[id]={state:page.nextCursor===null?'scanned':'partial',sourceVersion:page.sourceVersion,catalogVersion:source.sourceVersion,sourceUpdatedAt:activityMillis(page.sourceVersion)!==null?new Date(activityMillis(page.sourceVersion)).toISOString():source.updatedAt??null,cursor:page.nextCursor,pages:(row?.pages??0)+1,messagesObserved:(row?.messagesObserved??0)+page.messages.length,evidence:selectHistoricalEvidence(page.messages,row?.evidence),capturedAt:new Date(this.engine.clock()).toISOString(),provenanceChain:digest((row?.provenanceChain??'')+pageHash),previousCheckpointHash:row?digest(JSON.stringify(row)):null};
    }catch(error){
     // Revocation during a read discards its bytes; errors never retain private provider diagnostics.
     let allowed=false;try{this.source(id);allowed=true;}catch{}
     if(allowed){const row=data.records[id];data.records[id]={...row,state:error.message==='changed'?'source_changed':'unavailable',sourceVersion:row?.sourceVersion??null,catalogVersion:source?.sourceVersion??null,pages:row?.pages??0,messagesObserved:row?.messagesObserved??0,evidence:row?.evidence??[],reason:error.message==='changed'?'native_version_or_cursor_changed':'native_read_unavailable_or_unsupported',capturedAt:new Date(this.engine.clock()).toISOString()};}
    }finally{adapter?.close();}
    data.batches[deliveryId].completed.push(id);touched.push(id);this.save(data);
   }
   const result={processed:touched.length,selected:selected.length,status:{...this.status(),running:false},modelCalls:0,nativeTurnsStarted:0};data.batches[deliveryId].result=result;
   const keys=Object.keys(data.batches);for(const key of keys.slice(0,Math.max(0,keys.length-100)))delete data.batches[key];this.save(data);return result;
  }finally{this.running=false;}
 }
}
