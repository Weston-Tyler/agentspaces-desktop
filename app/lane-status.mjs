import {createHash} from 'node:crypto';
import {activityMillis, PARTICIPANT_PROVIDERS} from './agent-selection.mjs';
import {profiledSource} from './lane-profile.mjs';
import {laneDeliveries} from './lane-delivery.mjs';
export {noteLaneInboxFetch} from './lane-delivery.mjs';

function turnEvidence(engine,source,delivery,now) {
 let {lastTurnStartedAt,lastTurnEndedAt}=delivery;
 let turnProvenance=null, observation=source.executionObservation;
 if(source.provider==='antigravity'){
  const data=engine.store?.data;
  const key=createHash('sha256').update(JSON.stringify([source.host,source.provider,source.nativeThreadId])).digest('hex');
  const record=data?.nativeSourceBindings?.[key],identity=record?.identity,connector=data?.connectors?.[record?.connectorKey];
  if(identity && connector && identity.nativeThreadId===source.nativeThreadId &&
     identity.host===source.host && identity.provider===source.provider &&
     ['sessionId','project','account','scopeId'].every(field=>identity[field]===connector[field] &&
       identity[field]===(field==='sessionId'?source.id:source[field]))){
   const turn=record.turnObservation;
   const valid=value=>Number.isSafeInteger(value)&&value>0&&value<=now?new Date(value).toISOString():null;
   lastTurnStartedAt=valid(turn?.startedAt);
   lastTurnEndedAt=valid(turn?.endedAt);
   if(lastTurnStartedAt||lastTurnEndedAt){
    const started=(lastTurnStartedAt??'')>(lastTurnEndedAt??'');
    turnProvenance={kind:'antigravity-signed-hook',start:'PreInvocation[0]',end:'Stop'};
    observation={source:turnProvenance.kind,state:started?'active':turn.fullyIdle===true?'idle':'unknown',
      observedAt:started?lastTurnStartedAt:lastTurnEndedAt};
   }
  }
 } else if(lastTurnStartedAt||lastTurnEndedAt){
  turnProvenance={kind:'codex-queue-receipt',scope:'visible rooms'};
 }
 return {lastTurnStartedAt,lastTurnEndedAt,turnProvenance,observation};
}
// Derived solely from current permissions, owning work/decision records and
// timestamped native metadata. No chat parsing, model calls or lane registry.
export function laneView(b,binding,options={}) {
 if(Object.keys(options).some(k=>!['limit','query','provider','host','cursor'].includes(k)))throw Error('Unknown lane query field');
 const invalid=(message,code='lane_query_invalid')=>Object.assign(new Error(message),{code});
 const {limit=100,query='',provider='all',host='all',cursor}=options;
 if(!Number.isInteger(limit)||limit<1||limit>200||typeof query!=='string'||query.length>200||!['all',...PARTICIPANT_PROVIDERS].includes(provider)||typeof host!=='string'||host.length>100)throw invalid('Invalid lane query');
 const terms=query.toLowerCase().trim().split(/\s+/).filter(Boolean);
 const work=b.view(binding,{limit:200}),decisions=b.decisions(binding,{limit:200}),artifacts=b.artifacts(binding,{limit:200}),now=b.engine.clock(),profile=b.engine.workspace.index.profile;
 const holders=new Map(Object.values(b.receipts).filter(r=>r.result.holderSource).map(r=>[r.result.holder,r.result.holderSource]));
 const sources=b.engine.catalog.filter(source=>{const p=b.engine.permissions(source);return source.scopeId===profile.id&&source.account===profile.account&&p.enrolled&&p.retrieve&&p.share&&b.engine.workspace.sessionAllowed(source);});
 const selected=sources.map(source=>profiledSource(b.engine,source)).filter(source=>(provider==='all'||source.provider===provider)&&(host==='all'||source.host===host)&&terms.every(term=>[source.id,source.nativeThreadId,source.title,source.nativeTitle,source.cwd,...(source.topics??[])].filter(v=>typeof v==='string').join(' ').toLowerCase().includes(term)));
 const deliveries=laneDeliveries(b.engine,binding,selected,now);
 const allItems=selected.map(source=>{
  const owned=work.items.filter(item=>holders.get(item.holder)===source.id||item.results.some(result=>result.value.actor===source.id));
  const progress=owned.flatMap(item=>item.results.filter(result=>result.value.actor===source.id).map(result=>({...result,workEntryId:item.entryId,activeClaim:holders.get(item.holder)===source.id}))).sort((a,b)=>Date.parse(b.value.at)-Date.parse(a.value.at))[0];
  const pending=decisions.items.find(row=>row.status==='open'&&(row.value.approval?.targetSessionId??row.value.createdBy)===source.id);
  const delivery=deliveries.get(source.id);
  const {lastTurnStartedAt,lastTurnEndedAt,turnProvenance,observation}=turnEvidence(b.engine,source,delivery,now);
  const observedAt=Date.parse(observation?.observedAt);
  const fresh=source.metadataStale!==true&&(observation?.source==='native-thread-list'||turnProvenance?.kind==='antigravity-signed-hook')&&Number.isFinite(observedAt)&&observedAt<=now&&now-observedAt<=60000;
  let status='unknown',provenance={kind:'unavailable',reason:'No fresh native activity or explicit blocking evidence'};
  if(fresh&&observation.state==='active'){status='working';provenance={kind:observation.source,observedAt:observation.observedAt};}
  else if(pending){status='waiting-owner';provenance={kind:'decision-request',entryId:pending.entryId,hash:pending.hash,at:pending.value.createdAt};}
  else if(progress?.activeClaim&&progress.value.status==='blocked'){status='blocked';provenance={kind:'work-result',entryId:progress.entryId,hash:progress.hash,at:progress.value.at};}
  else if(fresh&&observation.state==='idle'){status='idle';provenance={kind:observation.source,observedAt:observation.observedAt};}
  const reports=artifacts.items.filter(row=>row.value.source.participantId===source.id),report=reports[0];
  const version=activityMillis(source.sourceVersion);
  const activity=[
    {at:lastTurnEndedAt,kind:'native-turn-ended'}, {at:lastTurnStartedAt,kind:'native-turn-started'},
    ...(version!==null?[{at:new Date(version).toISOString(),kind:'native-version-timestamp'}]:[]),
    ...(progress?[{at:progress.value.at,kind:'work-result',entryId:progress.entryId}]:[]),
    ...(report?[{at:new Date(report.value.createdAt).toISOString(),kind:'artifact',entryId:report.entryId}]:[])
  ].filter(item=>Number.isFinite(Date.parse(item.at))&&Date.parse(item.at)<=now).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at))[0]??null;
  // Keep branch and head from one revision report. A title-only edit
  // cannot make an older profile revision newer than a work result.
  const lane=source.laneProfile;
  const useLane=lane?.revisionAt && (!progress || Date.parse(lane.revisionAt)>=Date.parse(progress.value.at));
  const revision=useLane?lane:progress?.value;
  const revisionProvenance=useLane?{kind:lane.kind,at:lane.revisionAt}
    :progress?{kind:'source-reported-work-result',entryId:progress.entryId,hash:progress.hash}:null;
  return {sessionId:source.id,nativeThreadId:source.nativeThreadId??null,title:source.title,topics:source.topics??[],
    ...(lane?{nativeTitle:source.nativeTitle,profileProvenance:{kind:lane.kind,at:lane.updatedAt}}:{}),
    provider:source.provider,status,provenance,branch:revision?.branch??null,head:revision?.head??null,revisionProvenance,
    catalogUpdatedAt:source.updatedAt??null,lastActivity:activity,lastTurnStartedAt,lastTurnEndedAt,turnProvenance,
    lastWake:delivery.lastWake,unreadInboxCount:delivery.unreadInboxCount,
    workEntryIds:owned.map(item=>item.entryId),lastReport:report?{entryId:report.entryId,name:report.value.name,version:report.value.version,digest:report.value.artifact.digest}:null};
 });
 const stamp=row=>row.lastActivity?Date.parse(row.lastActivity.at):null;
 const ordered=allItems.sort((a,b)=>(stamp(b)??-1)-(stamp(a)??-1)||a.sessionId.localeCompare(b.sessionId));
 const queryHash=createHash('sha256').update(JSON.stringify([binding?.sessionId??'owner',profile.id,profile.account,terms,provider,host])).digest('hex');
 let remaining=ordered;
 if(cursor!==undefined){
  let after;try{if(typeof cursor!=='string'||cursor.length>2048||!/^[A-Za-z0-9_-]+$/.test(cursor))throw Error();after=JSON.parse(Buffer.from(cursor,'base64url').toString());}catch{throw invalid('Invalid lane cursor','lane_cursor_invalid');}
  if(after.v!==1||after.q!==queryHash||typeof after.id!=='string'||after.id.length>300||!(after.at===null||Number.isFinite(after.at)&&after.at>=0))throw invalid('Invalid lane cursor','lane_cursor_invalid');
  remaining=ordered.filter(row=>(stamp(row)??-1)<(after.at??-1)||(stamp(row)??-1)===(after.at??-1)&&row.sessionId.localeCompare(after.id)>0);
 }
 const items=remaining.slice(0,limit).map(row=>({...row,wakeReadiness:b.engine.nativeWakeReadiness?.(row.sessionId)??{status:'unknown',transportConnected:false}}));
 const hasMore=remaining.length>items.length,last=items.at(-1);
 const nextCursor=hasMore?Buffer.from(JSON.stringify({v:1,q:queryHash,id:last.sessionId,at:stamp(last)})).toString('base64url'):null;
 return {items,total:selected.length,truncated:hasMore,page:{limit,returned:items.length,hasMore,nextCursor,order:'last-activity-desc',live:true},observedAt:new Date(now).toISOString(),coverage:{workTruncated:work.coverage.truncated,decisionsTruncated:decisions.truncated,artifactsTruncated:artifacts.truncated,nativeFreshnessMs:60000,
  deliveryScope:'Currently visible shared rooms only',
  unreadInboxCount:'Addressed inbox items and replies without a recorded exact fetch. Previews do not count as reads. Null for unsupported providers.'},
  authority:'Derived coordination view. Wake acceptance and message retrieval do not attest work or a reply.'};
}
