// Project the existing catalog and grants at read time. Never persist a second
// thread list or poll a provider to fill in a status label.
import {activityMillis} from './agent-selection.mjs';
const registrations=['registered','awaiting-native-use','connector-only','setup-required','needs-reverification'];
const sameScope=(a,b)=>['scopeId','account','project'].every(k=>a[k]===b[k]);
const deviceScope=d=>JSON.stringify([d.host,d.provider,d.scopeId,d.account]);
const iso=value=>value==null?null:new Date(value).toISOString();

export function* permittedSources(engine){
  const data=engine.store.data,registered=new Map(),issued=new Map(),known=new Set();
  const devices=new Set(Object.values(data.nativeRegistrationDevices??{})
    .filter(d=>d.role==='native-registration-only').map(deviceScope));
  for(const row of Object.values(data.connectors??{})){
    if(!issued.has(row.sessionId))issued.set(row.sessionId,[]);
    issued.get(row.sessionId).push(row);
  }
  for(const {identity,connectorKey} of Object.values(data.nativeSourceBindings??{})){
    if(!identity?.sessionId)continue;
    known.add(identity.sessionId);
    const binding=data.connectors?.[connectorKey];
    if(binding?.sessionId===identity.sessionId&&sameScope(binding,identity))registered.set(identity.sessionId,identity);
  }
  for(const s of engine.catalog??[]){
    if(s.fixture||!engine.workspace.sessionAllowed(s))continue;
    const grant=engine.permissions(s);
    if(!(grant.enrolled&&grant.share&&grant.retrieve&&grant.content))continue;
    const r=registered.get(s.id);
    const paired=!!r&&sameScope(r,s)&&['provider','host','nativeThreadId'].every(k=>r[k]===s[k]);
    const registration=paired?'registered':known.has(s.id)?'needs-reverification':
      issued.get(s.id)?.some(c=>sameScope(c,s))?'connector-only':
      devices.has(deviceScope(s))?'awaiting-native-use':'setup-required';
    yield {session:s,paired,registration};
  }
}
function detail(registration,s,wake){
  if(registration==='registered')return wake?.reason??wake?.nextStep??'Registration saved. Check the native route before requesting a reply.';
  if(registration==='needs-reverification')return 'The saved binding or grant changed. Open this exact conversation and check its AgentSpaces connection.';
  if(registration==='setup-required')return 'Set up AgentSpaces for this app on the selected computer first.';
  if(registration==='connector-only')return 'An earlier connector was issued. Use AgentSpaces in this exact chat to verify its current registration.';
  if(s.provider==='claude')return 'The device is configured. This chat can register at its next native session or prompt hook.';
  if(s.provider==='grok')return 'The device is configured. This chat can register through its own Grok connection.';
  if(s.provider==='antigravity')return 'Use the participant connector in this Antigravity chat. A paired review client alone cannot register it.';
  return 'The device is configured. The first AgentSpaces tool call from this Codex chat supplies its thread identity.';
}
export function connectionOverview(engine,{query='',filter='all',offset=0}={}){
  if(!Number.isSafeInteger(offset)||offset<0||typeof query!=='string'||query.length>160||
     !['all','setup',...registrations].includes(filter))throw Error('Invalid directory filter');
  const index=engine.workspace.index;
  const registrationCounts=Object.fromEntries(registrations.map(key=>[key,0]));
  const items=[],needle=query.trim().toLowerCase();let total=0,registered=0,matched=0;
  for(const {session:s,paired,registration} of permittedSources(engine)){
    total++;if(paired)registered++;registrationCounts[registration]++;
    if(filter!=='all'&&(filter==='setup'?paired:registration!==filter))continue;
    if(needle&&![s.title,s.host,s.id,s.provider].some(x=>x?.toLowerCase().includes(needle)))continue;
    if(matched++<offset||items.length>=20)continue;
    const wake=paired?engine.nativeWakeReadiness?.(s.id):null;
    const stamp=activityMillis(s.updatedAt)??activityMillis(s.sourceVersion);
    items.push({id:s.id,title:s.title,provider:s.provider,host:s.host,registered:paired,registration,
      lastActivity:iso(stamp),route:wake?.status??(paired?'unverified':'needs-registration'),
      connected:!!wake?.transportConnected,detail:detail(registration,s,wake)});
  }
  return {total,registered,matched,items,offset,more:matched>offset+items.length,registrationCounts,
    catalogObservedAt:iso(activityMillis(index?.recentMetadataObservedAt)??activityMillis(index?.observedAt)),
    catalogStale:index?.stale===true};
}

export async function inspectConnection(engine,input,inspectCodex){
  if(typeof input?.id!=='string'||Object.keys(input).length!==1)throw Error('Select one registered thread.');
  const current=()=>Array.from(permittedSources(engine)).find(row=>row.paired&&row.session.id===input.id)?.session;
  const source=current();if(!source)throw Error('Registration or thread access changed.');
  const identity=JSON.stringify([source.scopeId,source.account,source.nativeThreadId,source.host,source.provider]);
  const report=source.provider==='codex'?await inspectCodex(source.id):engine.nativeWakeReadiness(source.id);
  const after=current();
  if(!after||identity!==JSON.stringify([after.scopeId,after.account,after.nativeThreadId,after.host,after.provider]))throw Error('Registration or thread access changed.');
  return {state:report.state??report.status,reason:report.reason??report.nextStep??'No delivery confirmation',sent:false};
}
