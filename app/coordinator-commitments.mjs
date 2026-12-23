// Owner-only follow-up notes. The permitted work board always supplies the
// current holder, status and exact result. These records never start work.
const day=86_400_000;
const valid=(s,max)=>typeof s==='string' && s.trim().length>0 && s.length<=max;
const fields={save:['lead','next','dueAt'],accept:['resultId','head','hash'],clear:[]};
const eligible=(row,last)=>row.status==='completed' && !row.resultsTruncated &&
  !row.checkpoint?.open && !row.checkpoint?.expired && last?.value.status==='completed' &&
  valid(last.entryId,200) && /^[a-f0-9]{64}$/.test(last.hash) &&
  valid(last.value.head,200) && valid(last.value.evidence,12000);

export function ownerCommitments({realm,store,now,rows}){
  const records=store.data.coordinatorCommitments??[];
  const live=records.filter(n=>n.until>now);
  const byItem=new Map(live.filter(n=>n.realm===realm).map(n=>[n.id,n]));
  const current=row=>{
    const note=byItem.get(row.entryId);
    return note?.workHash===row.hash?note:null;
  };
  function describe(row){
    const note=current(row),last=row.results.at(-1);
    const acceptable=!!eligible(row,last);
    const result={commitment:null,commitmentRevision:note?.revision??0,acceptable:false};
    if(!note?.lead)return result;
    const {lead,next,dueAt,revision,updatedAt,accepted}=note;
    const acceptanceCurrent=!!(accepted&&acceptable&&accepted.resultId===last.entryId&&
      accepted.hash===last.hash&&accepted.head===last.value.head);
    const state=acceptanceCurrent?'accepted':accepted?'superseded':
      row.status==='completed'?'reported':dueAt<=now?'overdue':
      row.checkpoint?.blocked||last?.value.status==='blocked'||row.status==='blocked'?'waiting':'upcoming';
    result.commitment={lead,next,dueAt,revision,updatedAt,state,acceptedAt:accepted?.at??null,acceptanceCurrent};
    result.acceptable=acceptable&&!acceptanceCurrent;
    return result;
  }
  function apply(input,readOnly=false){
    const row=rows.find(r=>r.entryId===input.id);
    if(!row)throw Error('Work unavailable in this scope. Refresh the board.');
    const last=row.results.at(-1),old=current(row);
    if(readOnly||input.action==='accept'){
      if(!last||last.entryId!==input.resultId||last.hash!==input.hash)
        throw Error('Evidence changed. Refresh the briefing.');
      if(readOnly){
        const {head,branch,at,summary,evidence,limitations}=last.value;
        return {id:last.entryId,hash:last.hash,head,branch,at,summary,evidence,limitations:limitations??''};
      }
    }
    if(!Object.hasOwn(fields,input.action)||typeof input.action!=='string'||
      Object.keys(input).some(k=>!['id','scope','action','revision',...fields[input.action]].includes(k)))
      throw Error('Invalid follow-up action or field.');
    if(input.revision!==(old?.revision??0))throw Error('Follow-up changed. Refresh before editing.');
    let note={};
    if(input.action==='save'){
      if(!valid(input.lead,120)||!valid(input.next,500)||!Number.isSafeInteger(input.dueAt)||
        input.dueAt<now-365*day||input.dueAt>now+3660*day)
        throw Error('Enter a lead, a next step and a valid due date.');
      note={lead:input.lead.trim(),next:input.next.trim(),dueAt:input.dueAt};
    }else if(!old?.lead)throw Error('Follow-up unavailable. Refresh the briefing.');
    else if(input.action==='accept'){
      if(!describe(row).acceptable||last.value.head!==input.head)
        throw Error('Evidence changed or incomplete. Review the latest result before accepting.');
      note={lead:old.lead,next:old.next,dueAt:old.dueAt,
        accepted:{at:now,hash:last.hash,head:last.value.head,resultId:last.entryId}};
    }
    // A short tombstone prevents an old editor from silently restoring a removed note.
    const next=live.filter(n=>n.realm!==realm||n.id!==row.entryId);
    if(next.length>=1000)throw Error('Follow-up storage limit reached.');
    const revision=input.revision+1;
    const until=note.lead&&!note.accepted?Math.max(now,note.dueAt)+90*day:now+30*day;
    next.push({...note,realm,id:row.entryId,workHash:row.hash,revision,updatedAt:now,until});
    if(store.batching)throw Error('Wait for the current workspace update to finish.');
    store.data.coordinatorCommitments=next;
    try{store.save();}catch(e){store.data.coordinatorCommitments=records;throw e;}
    return {revision};
  }
  return {describe,apply};
}
