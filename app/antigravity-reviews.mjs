import { scopedEvidence } from './agent-evidence.mjs';
// Compatibility endpoint and state key for narrow, owner-paired MCP reviews.
// Neither a pairing nor its display label authenticates a native chat.
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {reviewView,saveConnectorReview} from './handoff-return.mjs';

export const reviewClients=Object.freeze({
  antigravity:'Antigravity',gemini:'Gemini CLI',cursor:'Cursor',claude:'Claude',codex:'Codex',
  grok:'Grok Build',code:'Visual Studio Code',windsurf:'Windsurf',copilot:'GitHub Copilot',
  opencode:'OpenCode',zed:'Zed',kiro:'Kiro',mcp:'Other MCP client',
});
const hash=s=>createHash('sha256').update(s).digest('hex');
const fail=()=>{throw Error('Paired review unavailable');};
const paired=e=>e.store.data.antigravityReviews??{devices:{},shares:{}};
function realm(e){
  const p=e.workspace.index.profile;
  if(!p?.active||e.workspace.index.fixture||!p.id||!p.account)fail();
  return JSON.stringify([p.id,p.account]);
}
function clientInfo(d){
  const client=d.client===undefined?'antigravity':d.client;
  if(typeof client!=='string'||!Object.hasOwn(reviewClients,client))fail();
  return {client,clientName:reviewClients[client]};
}
export function device(e,t){
  if(typeof t!=='string'||!/^agreview_[a-f0-9]{64}$/.test(t))return null;
  const key=hash(t),d=paired(e).devices[key];
  return d&&d.realm===realm(e)?key:null;
}
export function issue(e,label,client='antigravity'){
  if(typeof label!=='string'||!label.trim()||label.length>80||/[\x00-\x1f\x7f]/.test(label))fail();
  clientInfo({client});
  const data=paired(e),scope=realm(e);
  if(Object.keys(data.devices).length>=16)throw Error('Paired device limit reached');
  const token='agreview_'+randomBytes(32).toString('hex');
  data.devices[hash(token)]={realm:scope,label:label.trim(),client};
  e.store.data.antigravityReviews=data;e.store.save();return token;
}
export function targets(e){
  if(!Object.keys(paired(e).devices).length)return [];
  const s=realm(e);
  return Object.entries(paired(e).devices).filter(([,d])=>d.realm===s)
    .map(([id,d])=>({id,label:d.label,...clientInfo(d)}));
}
export function revoke(e,deviceId){
  const db=paired(e),scope=realm(e);
  if(typeof deviceId!=='string'||!/^[a-f0-9]{64}$/.test(deviceId)||db.devices[deviceId]?.realm!==scope)fail();
  delete db.devices[deviceId];
  for(const [id,x] of Object.entries(db.shares))if(x.deviceId===deviceId)delete db.shares[id];
  e.store.save();return {status:'unpaired'};
}
export function changeShare(e,input){
  const db=paired(e),now=e.clock(),scope=realm(e);
  for(const [id,x] of Object.entries(db.shares))if(x.expires<=now)delete db.shares[id];
  if(typeof input.deviceId!=='string'||db.devices[input.deviceId]?.realm!==scope)fail();
  const same=Object.entries(db.shares).find(([,x])=>x.deviceId===input.deviceId&&x.realm===scope&&x.workId===input.workId&&x.requestId===input.requestId);
  if(input.revoke===true){if(same)delete db.shares[same[0]];e.store.save();return {status:'withdrawn'};}
  if(input.confirm!==true)fail();
  const r=reviewView(e.workBoard,{scope:input.scope,workId:input.workId}).requests.find(x=>x.id===input.requestId);
  if(!r||r.stale||r.recipientId)fail();
  if(same&&same[1].sourceHash===r.sourceHash)return {status:'shared'};
  if(Object.keys(db.shares).length>=32)throw Error('Withdraw an existing shared review first');
  db.shares[randomUUID()]={deviceId:input.deviceId,realm:scope,scope:input.scope,workId:input.workId,requestId:r.id,sourceHash:r.sourceHash,expires:now+86400000};
  e.store.save();return {status:'shared'};
}
export async function exchange(e,token,op,input){
  const key=device(e,token);if(!key)fail();
  const info=clientInfo(paired(e).devices[key]);
  const find=id=>{
    const row=paired(e).shares[id];
    if(!row||row.deviceId!==key||row.expires<=e.clock()||row.realm!==realm(e)||!device(e,token))fail();
    return {...row,...info};
  };
  if(op==='status')return {...info,connected:true,access:'explicitly shared reviews only',threadRegistered:false,wake:false};
  if(op==='list'){
    const rows=[];
    for(const [id,x] of Object.entries(paired(e).shares)){
      if(x.deviceId!==key)continue;
      try{
        const row=find(id),r=reviewView(e.workBoard,{scope:row.scope,workId:row.workId}).requests.find(x=>x.id===row.requestId);
        if(r&&!r.stale&&!r.recipientId&&r.sourceHash===row.sourceHash){
          const answered=r.replies.some(a=>a.source===info.clientName&&a.origin?.startsWith('Paired '));
          rows.push(scopedEvidence({id,handoff:r.text,answered,expires:row.expires},{type:'shared-review',id}));
        }
      }catch{/* revoked sources disappear */}
    }
    return {reviews:rows};
  }
  if(op==='reply'){
    if(typeof input?.id!=='string'||Object.keys(input).some(k=>!['id','answer','evidence','disputes'].includes(k)))fail();
    await saveConnectorReview(e.workBoard,input,()=>find(input.id));
    return {status:'answer saved for owner review'};
  }
  fail();
}
