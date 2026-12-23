// Local admission policy for the existing encrypted Business service. Only
// the participant's current binding selects a thread. Owner records hold no
// service tokens, private keys, message bodies or remote read credentials.
import {createHash,randomUUID} from 'node:crypto';
import {join,basename,dirname,resolve} from 'node:path';

const digest=value=>createHash('sha256').update(value).digest('hex');
const day=86400000;
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const valid=s=>typeof s==='string'&&s.trim()&&!/[\p{C}]/u.test(s);
const denied='This company connection is unavailable. Check its scope, expiry and sharing permissions.';
function need(test,message=denied){if(!test)throw Error(message);}
function fields(input,allowed){
  need(input&&typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).every(k=>k==='action'||allowed.includes(k)));
}
const sourceKey=s=>digest(JSON.stringify([s.id,s.nativeThreadId,s.project,s.account,s.scopeId,s.provider,s.host]));
export function createFederation(engine,{backend,fetchImpl=fetch,canWrite=()=>true}={}){
  const {store}=engine;
  let pairing=false;
  const service=()=>backend??import('../scripts/business-agent.mjs');
  const now=()=>engine.clock();
  function realm(){
    const p=engine.workspace.index?.profile;
    need(p?.active&&p.id&&p.account&&p.policy==='local-retrieval'&&!engine.workspace.index.fixture,
      'Connect a private workspace before pairing a company project.');
    return digest(JSON.stringify([p.id,p.account]));
  }
  function permitted(s){
    const profile=engine.workspace.index.profile;
    if(!s||s.fixture||!s.nativeThreadId||s.account!==profile.account||s.scopeId!==profile.id||
        !engine.workspace.sessionAllowed(s))return false;
    const g=engine.permissions(s);
    return !!(g.enrolled&&g.retrieve&&g.content&&g.share);
  }
  function source(id){
    const row=engine.catalog.find(s=>s.id===id);
    return permitted(row)?row:null;
  }
  const records=()=>store.data.companyGrants??[];
  const visible=()=>{const scope=realm();return records().filter(r=>r.realm===scope);};
  function status(record){
    if(record.revokedAt)return 'revoked';
    if(record.expiresAt<=now())return 'expired';
    const s=source(record.sourceId);
    return s&&sourceKey(s)===record.sourceKey?'active':'unavailable';
  }
  function grant(id,mode){
    const g=visible().find(r=>r.id===id);
    need(g&&uuid(g.id)&&status(g)==='active'&&(!mode||g.mode===mode));
    return g;
  }
  function persist(next,action,grantId,sha256){
    need(canWrite()&&!store.batching,'The companion is updating. Wait before changing a connection.');
    const old=store.data.companyGrants,previous=store.data.audit;
    const event={at:new Date(now()).toISOString(),action,grantId,...(sha256?{sha256}:{})};
    store.data.audit=[...(previous??[]),event].slice(-300);
    store.data.companyGrants=next;
    try{store.save();}catch{
      if(previous===undefined)delete store.data.audit;else store.data.audit=previous;
      if(old===undefined)delete store.data.companyGrants;else store.data.companyGrants=old;
      throw Error('Could not save the local connection. Check the Business project before trying again.');
    }
  }
  function summary(g){
    const {id,label,company,title,createdAt,expiresAt,mode}=g;
    return {id,label,company,title,mode,createdAt,expiresAt};
  }
  function list(){
    const grants=visible().map(g=>{
      const state=status(g);
      return {...summary(g),origin:g.origin,sourceId:g.sourceId,active:state==='active',status:state};
    });
    const sources=engine.catalog.filter(permitted).map(({id,title,provider})=>({id,title,provider}));
    return {grants,sources,partial:!!engine.workspace.index.hasMore};
  }
  const directory=id=>join(store.root,'company-pairings',id);
  function options(g){
    need(uuid(g.id)&&/^agent-[a-f0-9]{24}$/.test(g.folder));
    return {file:join(directory(g.id),g.folder,'device.json'),agentId:g.agentId,spaceId:g.spaceId,
      company:g.company,origin:g.origin,managed:true,fetchImpl};
  }
  async function pair(input){
    fields(input,['label','origin','code','sourceId','mode','days']);
    const {label,code,sourceId,mode='read',days=7}=input;
    const scope=realm(),s=source(sourceId);
    need(!pairing&&s&&canWrite()&&!store.batching);
    const key=sourceKey(s);
    need(['read','reply'].includes(mode)&&Number.isSafeInteger(days)&&days>=1&&days<=30&&
      valid(label)&&label.length<=80&&typeof code==='string'&&code.startsWith('as3:')&&code.length<=400,
      'Use an encrypted project code and an access period of 1 to 30 days.');
    need(typeof input.origin==='string'&&input.origin.length<=300&&/^https:\/\/[^/\\?#@\s]+\/?$/i.test(input.origin),
      'Use the exact HTTPS origin supplied by your company.');
    let origin;
    try{origin=new URL(input.origin).origin;}catch{throw Error('Check the company website address.');}
    const id=randomUUID(),dir=directory(id);
    need(!visible().some(g=>g.origin===origin&&g.label===label.trim()&&g.expiresAt>now()&&!g.revokedAt),
      'Choose a distinct connection name.');
    const retained=g=>Math.min(g.revokedAt??Infinity,g.expiresAt)+30*day>now();
    need(records().filter(retained).length<256,'Local company connection limit reached.');
    pairing=true;
    try{
      const api=await service();
      const paired=await api.createManagedPairing({directory:dir,origin,label:label.trim(),code,fetchImpl});
      const folder=basename(dirname(paired.file));
      const current=source(sourceId);
      need(realm()===scope&&current&&sourceKey(current)===key&&uuid(paired.agentId)&&uuid(paired.spaceId)&&
        /^agent-[a-f0-9]{24}$/.test(folder)&&resolve(paired.file)===resolve(dir,folder,'device.json'));
      const createdAt=now();
      persist([...records().filter(retained),{realm:scope,id,origin,folder,agentId:paired.agentId,spaceId:paired.spaceId,
        company:paired.company,title:paired.title,label:label.trim(),mode,sourceId,sourceKey:key,createdAt,expiresAt:createdAt+days*day}],'Company thread paired',id);
      return list();
    }catch{
      throw Error('Pairing was not confirmed. Check the project, the encrypted code and this thread’s sharing settings. Revoke any incomplete pairing on the company site.');
    }finally{pairing=false;}
  }
  async function owner(input){
    const {action,id}=input;
    if(action==='list'){fields(input,[]);return list();}
    if(action==='pair')return pair(input);
    fields(input,action==='export'?['id','reference','sha256']:action==='question'?['id','text','deliveryId']:['id']);
    if(action==='revoke'){
      const g=visible().find(r=>r.id===id);
      need(g);
      if(!g.revokedAt)persist(records().map(r=>r===g?{...g,revokedAt:now()}:r),'Company thread access revoked',id);
      return list();
    }
    need(['inspect','drafts','question','export'].includes(action));
    const g=grant(id,action==='inspect'?null:'reply'),params=options(g);
    const api=await service();
    try{
      if(action==='inspect'){
        const client=await api.openBusinessAgent(params);
        grant(id);
        const {otherCompany,total,revision}=await client.call('business_inbox',{limit:1});
        need(grant(id)===g);
        return {company:g.company,title:g.title,otherCompany,total,revision};
      }
      if(action==='question'){
        const {text,deliveryId}=input;
        const assertActive=()=>need(grant(id,'reply')===g&&canWrite());
        assertActive();
        need(typeof text==='string'&&text.trim()&&text.length<=3000&&
          typeof deliveryId==='string'&&/^[a-zA-Z0-9_-]{16,96}$/.test(deliveryId));
        await api.stageOwnerQuestion({...params,text,deliveryId,assertActive});
        assertActive();
      }
      if(action==='drafts'||action==='question'){
        const drafts=await api.listManagedDrafts(params);
        need(grant(id,'reply')===g);
        return {drafts};
      }
      const {reference,sha256}=input;
      need(hex(reference)&&hex(sha256));
      const file=await api.exportManagedDraft({...params,reference,sha256});
      need(grant(id,'reply')===g&&digest(file.contents)===sha256);
      persist(records(),'Signed company draft exported',id,sha256);
      return {name:'draft-'+reference+'.json',contents:file.contents};
    }catch{throw Error('The company connection or draft could not be verified. Refresh and check project access.');}
  }
  async function agent(binding,input){
    need(binding?.sessionId);
    const {action,id}=input;
    const bound=()=>{
      realm();
      const s=source(binding.sessionId);
      need(s&&s.account===binding.account&&s.scopeId===binding.scopeId&&s.project===binding.project);
      return s;
    };
    const s=bound();
    if(action==='list'){
      fields(input,[]);
      return {grants:visible().filter(g=>g.sourceId===s.id&&status(g)==='active').map(summary),authority:'none'};
    }
    const authorized=()=>{
      const g=grant(id,action==='draft'?'reply':null);
      need(g.sourceId===bound().id);
      return g;
    };
    const g=authorized();
    let name,args;
    switch(action){
      case 'inbox':{
        fields(input,['id','limit','offset','ifRevision']);
        const {limit=10,offset=0,ifRevision}=input;
        need(Number.isSafeInteger(limit)&&limit>0&&limit<=20&&Number.isSafeInteger(offset)&&offset>=0&&offset<=10000&&
             (ifRevision===undefined||offset===0&&hex(ifRevision)));
        name='business_inbox';args={limit,offset,ifRevision};break;
      }
      case 'read':
        fields(input,['id','messageId']);need(uuid(input.messageId));name='business_read';args={id:input.messageId};break;
      case 'draft':{
        fields(input,['id','replyTo','text','deliveryId']);
        const {replyTo,text,deliveryId}=input;
        need(canWrite()&&uuid(replyTo)&&typeof text==='string'&&text.trim()&&text.length<=3000&&
          typeof deliveryId==='string'&&/^[a-zA-Z0-9_-]{16,96}$/.test(deliveryId));
        name='business_draft';args={replyTo,text,deliveryId,classification:'SUMMARY_ONLY',kind:'summary'};break;
      }
      default:throw Error(denied);
    }
    try{
      const assertActive=()=>need(authorized()===g&&(action!=='draft'||canWrite()));
      const client=await (await service()).openBusinessAgent({...options(g),assertActive});
      need(authorized()===g);
      const result=await client.call(name,args);
      need(authorized()===g);
      return {...result,authority:'none'};
    }catch{throw Error('Partner request unavailable. Check the project, released message and sharing rules. No automatic resend.');}
  }
  return {owner,agent};
}
