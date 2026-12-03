// A versioned Finding attached to one signed work request. Checkpoints never
// enter the progress stream or supersede a pending owner decision/continuation.
import { cbor, spaceIdLocal } from '@agentspaces/client';
import { TYPES } from './fabric.mjs';
const SPACE='desktop-work-board', KIND='work-checkpoint-v1';
export const checkpointFields=['entryId','revision','source','approach','nextStep','add','rowId','state','reason'];
const states=['open','blocked','deferred','done','dropped'];
const required=(v,max,label)=>{
  if(typeof v!=='string'||!v.trim()||v.length>max)throw Error('Invalid checkpoint '+label);
  return v.trim();
};
const unresolved=r=>!['done','dropped'].includes(r.state);
export function checkpoints(board, ids) {
  const out=new Map(), space=spaceIdLocal(board.group+'/'+SPACE);
  for(const [entryId,{record,leaseValue,completed}] of board.peer.states){
    if(completed||record?.type!==TYPES.finding||record.spaceId!==space)continue;
    const value=cbor.loads(Buffer.from(record.payload));
    if(value.kind!==KIND||!ids.has(value.workEntryId))continue;
    const versions=out.get(value.workEntryId)??[]; const expiresAt=Number(leaseValue?.expiresAtMillis??record.lease.expiresAtMillis);
    versions.push({entryId,expiresAt,expired:expiresAt<=board.engine.clock(),value});out.set(value.workEntryId,versions);
  }
  for(const values of out.values())values.sort((a,b)=>a.value.revision-b.value.revision);
  return out;
}
export function projectCheckpoint(versions,detail=false){
  if(!versions?.length)return undefined;
  const {entryId,value:v,expiresAt,expired}=versions.at(-1);
  if(expired)return {expired:true,expiresAt};
  const summary={entryId,expiresAt,at:v.at,revision:v.revision,total:v.rows.length,open:v.rows.filter(unresolved).length,
    blocked:v.rows.filter(r=>r.state==='blocked').length,deferred:v.rows.filter(r=>r.state==='deferred').length};
  if(!detail)return summary;
  return {...summary,rows:v.rows,approach:v.approach,approachAt:v.approachAt,nextStep:v.nextStep,nextStepAt:v.nextStepAt,source:v.source,actor:v.actor,at:v.at,
    changes:versions.filter(c=>!c.expired).slice(-20).reverse().map(({entryId,value:c})=>({entryId,revision:c.revision,actor:c.actor,source:c.source,at:c.at,change:c.change})),historyTruncated:versions.length>20||versions.some(c=>c.expired)};
}
export function writeCheckpoint(board,input,actor,agent,retention){
  const id=input.entryId, previous=projectCheckpoint(checkpoints(board,new Set([id])).get(id),true);
  if(previous?.expired)throw Error('Checkpoint expired. Start a new authorized brief.');
  if(!Number.isSafeInteger(input.revision)||input.revision!==(previous?.revision??0))throw Error('Checkpoint changed. Read the current list before editing.');
  const source=required(input.source,400,'source reference');
  const rows=(previous?.rows??[]).map(row=>({...row}));
  const change={}; const revision=input.revision+1;
  if(input.add!==undefined){
    if(!Array.isArray(input.add)||!input.add.length||input.add.length>20||rows.length+input.add.length>40)throw Error('Add 1–20 commitments per save, up to 40 on one work item');
    change.added=[];
    for(const inputTitle of input.add){
      const title=required(inputTitle,240,'title');
      if(rows.some(r=>unresolved(r)&&r.title.toLowerCase()===title.toLowerCase()))throw Error('An unresolved commitment already has that title');
      const rowId=rows.length+1;rows.push({id:rowId,title,source,state:'open',addedRevision:revision});change.added.push(rowId);
    }
  }
  if(input.rowId!==undefined||input.state!==undefined||input.reason!==undefined){
    const row=rows.find(r=>r.id===input.rowId);
    if(!row||!states.includes(input.state)||input.state===row.state)throw Error('Invalid checkpoint row or state transition');
    const reason=required(input.reason,480,'reason or evidence');
    change.transition={id:row.id,from:row.state,to:input.state,reason};
    Object.assign(row,{state:input.state,reason,changedSource:source,changedRevision:revision});
  }
  const approach=input.approach===undefined?previous?.approach??'':required(input.approach,1500,'approach');
  const nextStep=input.nextStep===undefined?previous?.nextStep??'':required(input.nextStep,800,'next step');
  if(input.approach!==undefined&&approach!==previous?.approach)change.approach=approach;
  if(input.nextStep!==undefined&&nextStep!==previous?.nextStep)change.nextStep=nextStep;
  if(!Object.keys(change).length)throw Error('Checkpoint needs a change');
  const origin={source,actor,revision};
  const value={approachAt:change.approach?origin:previous?.approachAt??null,nextStepAt:change.nextStep?origin:previous?.nextStepAt??null,kind:KIND,workEntryId:id,revision,previousEntryId:previous?.entryId??null,actor,at:new Date(board.engine.clock()).toISOString(),source,change,approach,nextStep,rows};
  if(cbor.dumps(value).length>60000)throw Error('Checkpoint is too large. Shorten the new text or use a report reference.');
  const checkpointEntryId=board.peer.writeEntry(SPACE,TYPES.finding,value,'worker',retention,agent);
  return {entryId:id,checkpointEntryId,revision,open:rows.filter(unresolved).length,total:rows.length};
}
