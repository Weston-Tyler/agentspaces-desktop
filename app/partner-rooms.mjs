// Private, loopback-only guest preview. No owner endpoints, provider credentials,
// guest-supplied filesystem paths or model calls on this listener.
import {createServer} from 'node:http';
import {randomBytes, randomUUID, createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const day=86400000, random=()=>randomBytes(32).toString('hex');
const hash=value=>createHash('sha256').update(value).digest('hex');
function check(ok,msg='Space or invitation is unavailable',status=403){
  if(!ok)throw Object.assign(Error(msg),{status});
}
function text(s,n=3000){
  check(typeof s==='string' && s.trim() && s.length<=n && !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s),'Check the text and its length',422);
  return s.trim();
}
const labelKey=s=>s.normalize('NFKC').replace(/\p{Cf}/gu,'').replace(/\s+/gu,' ').trim().toLowerCase();
const header=({id,title,purpose,expires})=>({id,title,purpose,expires});
const messageView=({id,label,text,at,state,author})=>({id,label,text,at,state,authorKind:author==='owner'?'owner':'guest'});

export function createPartnerRooms(engine,{canWrite=()=>true}={}){
  const {store}=engine, now=()=>engine.clock();
  // Ephemeral guest URLs cease to be valid when this listener stops, even
  // if a subsequent preview obtains the same port and the same saved rooms.
  const generation=randomUUID();
  let listener, starting, origin, stopped=false;
  function scope(){
    const p=engine.workspace.index?.profile;
    check(p?.active && p.id && p.account,'Connect an active workspace first');
    return hash(JSON.stringify([p.id,p.account]));
  }
  const rooms=()=>store.data.partnerRooms??[];
  function commit(next){
    check(!stopped&&!store.batching&&canWrite(),'Wait for the companion to finish updating',503);
    const old=store.data.partnerRooms;
    store.data.partnerRooms=next;
    try{store.save()}catch{
      if(old===undefined)delete store.data.partnerRooms;
      else store.data.partnerRooms=old;
      check(false,'The change could not be saved. Try again later.',503);
    }
  }
  function prune(){
    const next=rooms().filter(r=>now()<r.expires);
    if(next.length!==rooms().length)commit(next);
  }
  const visible=()=>{prune();const key=scope();return rooms().filter(r=>r.scope===key)};
  function room(id){const r=visible().find(r=>r.id===id);check(r);return r}
  // Changes live only on a private copy until the owner's settings save
  // succeeds. No awaited operation is allowed inside this boundary.
  function edit(r,event,ref,apply,memberId){
    check(!stopped&&rooms().includes(r)&&r.scope===scope()&&now()<r.expires);
    const copy=structuredClone(r);
    apply(copy);
    copy.revision=(copy.revision??0)+1;copy.activity.push({event,ref,at:now(),...(memberId?{memberId}:{})});
    copy.activity=copy.activity.slice(-300);
    commit(rooms().map(item=>item===r?copy:item));
  }
  function status(m){
    if(m.revoked!=null)return 'revoked';
    if(m.left!=null)return 'left';
    if(m.joined==null && now()>=m.inviteEnds)return 'expired';
    if(m.generation!==generation||!listener?.listening)return 'reissue-required';
    return m.joined!=null?'joined':'invited';
  }
  function memberView(m){
    const {id,label,role,joined,revoked,inviteEnds,seenCount=0,lastSeenAt=null}=m;
    return {id,label,role,joined,revoked,inviteEnds,seenCount,lastSeenAt,status:status(m)};
  }
  function identify(value,field){
    check(!stopped && typeof value==='string' && /^[a-f0-9]{64}$/.test(value));
    const fingerprint=hash(value);
    for(const r of visible()){
      const m=r.members.find(m=>m[field]===fingerprint && status(m)===(field==='invite'?'invited':'joined'));
      if(m)return {r,m};
    }
    check(false);
  }
  function redeem(invite){
    const {r,m}=identify(invite,'invite'),token=random();
    edit(r,'joined',m.id,copy=>{
      const member=copy.members.find(x=>x.id===m.id);
      delete member.invite;member.session=hash(token);member.joined=now();
    });
    return {token};
  }
  function read(token){
    const {r,m}=identify(token,'session');
    return {...header(r),member:memberView(m),
      messages:r.messages.filter(x=>x.state==='published').map(x=>({...messageView(x),
        seenAt:x.seenBy?.find(s=>s.memberId===m.id)?.at??null})),
      submissions:r.messages.filter(x=>x.author===m.id && x.state!=='published').map(messageView)};
  }
  function markSeen(token,input){
    const {r,m}=identify(token,'session');
    check(input&&Object.keys(input).length===1&&typeof input.messageId==='string');
    const x=r.messages.find(x=>x.id===input.messageId&&x.state==='published');
    check(x);
    const previous=x.seenBy?.find(row=>row.memberId===m.id);
    if(previous)return {messageId:x.id,at:previous.at};
    const at=now();
    edit(r,'seen',x.id,copy=>{
      const member=copy.members.find(item=>item.id===m.id);
      const message=copy.messages.find(item=>item.id===x.id);
      (message.seenBy??=[]).push({at,label:m.label,memberId:m.id});
      member.seenCount=(member.seenCount??0)+1;member.lastSeenAt=at;
    },m.id);
    return {messageId:x.id,at};
  }
  function remove(r,m,event){
    edit(r,event,m.id,copy=>{
      const member=copy.members.find(item=>item.id===m.id);
      member[event]=now();delete member.invite;delete member.session;
      for(const x of copy.messages)if(x.author===m.id&&x.state==='pending')x.state='declined';
    });
  }
  function leave(token){
    const {r,m}=identify(token,'session');
    remove(r,m,'left');
    return {left:true};
  }
  function append(r,author,label,input,state){
    const value=text(input.text),key=input.deliveryId;
    check(typeof key==='string' && /^[a-zA-Z0-9_-]{16,100}$/.test(key),'A stable submission ID is required',422);
    const prev=r.messages.find(x=>x.author===author && x.key===key);
    if(prev){check(prev.text===value,'Submission changed',409);return {id:prev.id,state:prev.state}}
    check(r.messages.length<300 && r.messages.filter(x=>x.author===author && x.state==='pending').length<10,'Review outstanding submissions first',409);
    const message={id:randomUUID(),key,author,label,text:value,at:now(),state};
    edit(r,state,message.id,copy=>copy.messages.push(message));
    return {id:message.id,state};
  }
  function post(token,input){
    const {r,m}=identify(token,'session');
    check(m.role==='contributor');
    check(input&&Object.keys(input).every(k=>['deliveryId','text'].includes(k)),'Check the submission',422);
    return append(r,m.id,m.label,input,'pending');
  }
  async function owner(input){
    check(!stopped);
    const {action,id}=input;
    if(action==='changes')return {rooms:visible().map(r=>({id:r.id,revision:r.revision??0,pending:r.messages.filter(x=>x.state==='pending').length}))};
    if(action==='list')return {rooms:visible().map(r=>({...header(r),revision:r.revision??0,members:r.members.map(memberView),
      messages:r.messages.map(x=>({...messageView(x),seenBy:structuredClone(x.seenBy??[])})),
      activity:structuredClone(r.activity)})),localOnly:true};
    if(action==='create'){
      prune();check(rooms().length<16,'Close an existing space first');
      const {days}=input;check(Number.isInteger(days)&&days>=1&&days<=30,'Choose 1 to 30 days');
      const r={id:randomUUID(),scope:scope(),title:text(input.title,80),purpose:text(input.purpose,500),expires:now()+days*day,members:[],messages:[],activity:[]};
      r.activity.push({event:'opened',ref:r.id,at:now()});
      commit([...rooms(),r]);return header(r);
    }
    if(action==='invite'){
      const {role}=input,label=text(input.label,64),key=labelKey(label);
      check(key&&!['owner','space owner'].includes(key)&&!/[\n\t\p{Cf}]/u.test(label),'Choose a distinct guest label');
      check(['reader','contributor'].includes(role),'Choose a guest role');
      room(id);await start();check(!stopped);
      const r=room(id),active=m=>['joined','invited'].includes(status(m));
      const live=r.members.filter(active);
      check(live.length<32,'Space closed or full');
      check(!live.some(m=>labelKey(m.label)===key),'This label already has a live invitation or session');
      const invite=random(),memberId=randomUUID(),inviteEnds=Math.min(r.expires,now()+3600000);
      edit(r,'invited',memberId,copy=>{
        // Keep this preview bounded without charging dead links against live seats.
        // Retain authors and readers while the space has their records.
        const referenced=new Set(copy.messages.flatMap(x=>[x.author,...(x.seenBy??[]).map(s=>s.memberId)]));
        copy.members=copy.members.filter((m,i,all)=>i>=all.length-32||active(m)||referenced.has(m.id));
        check(copy.members.length<256,'Start a new space to preserve this guest history');
        copy.members.push({id:memberId,invite:hash(invite),label,role,inviteEnds,generation});
      });
      return {memberId,url:origin+'/#'+invite,inviteEnds,localOnly:true};
    }
    const r=room(id);
    if(action==='close'){
      commit(rooms().filter(x=>x!==r));return {closed:true};
    }
    if(action==='publish'){
      check(input.confirm===true,'Review the text before sharing');
      return append(r,'owner','Space owner',input,'published');
    }
    if(action==='revoke'){
      const m=r.members.find(m=>m.id===input.memberId);
      check(m&&m.revoked==null&&m.left==null);
      remove(r,m,'revoked');return {revoked:true};
    }
    if(action==='review'){
      const x=r.messages.find(x=>x.id===input.messageId);
      check(x?.state==='pending' && typeof input.approve==='boolean','Check the current submission');
      const state=input.approve?'published':'declined';
      edit(r,state,x.id,copy=>{copy.messages.find(item=>item.id===x.id).state=state});
      return {...messageView(x),state};
    }
    throw Error('Unknown space action');
  }
  const assets={'/':['partner-guest.html','text/html'],'/guest.js':['partner-guest.js','text/javascript'],'/guest.css':['partner-guest.css','text/css']};
  const calls=new Map();
  let windowAt=0,requests=0;
  async function serve(req,res){
    res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Opener-Policy','same-origin');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    const reply=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data))};
    try{
      check(!stopped&&'http://'+req.headers.host===origin);
      if(req.method==='GET' && Object.hasOwn(assets,req.url)){
        const [file,mime]=assets[req.url];res.setHeader('Content-Type',mime+'; charset=utf-8');
        return res.end(readFileSync(new URL('../ui/'+file,import.meta.url),'utf8').replace('GUEST_LISTENER_ID',generation));
      }
      if(req.method!=='POST'||!['/read','/post','/redeem','/seen','/leave'].includes(req.url))return reply(404,{});
      check(req.headers.origin===origin);
      if(now()-windowAt>=60000){windowAt=now();requests=0;calls.clear()}
      // Enough for visible guests in all 16 spaces, with a per-token ceiling.
      if(++requests>4096)return reply(429,{});
      const token=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization)?.[1];
      const bucket=token?hash(token):'invite';
      calls.set(bucket,(calls.get(bucket)??0)+1);
      if(calls.get(bucket)>(token?30:512))return reply(429,{});
      const chunks=[];let size=0;
      for await(const chunk of req){size+=chunk.length;check(size<=16384);chunks.push(chunk)}
      const body=JSON.parse(Buffer.concat(chunks).toString()||'{}');
      const methods={'/redeem':()=>redeem(body.invite),'/read':()=>read(token),'/post':()=>post(token,body),'/seen':()=>markSeen(token,body),'/leave':()=>leave(token)};
      reply(200,methods[req.url]());
    }catch(error){
      const status=[409,422,503].includes(error.status)?error.status:403;
      reply(status,{error:'Access or submission unavailable'});
    }
  }
  function start(){
    if(!starting)starting=new Promise((resolve,reject)=>{
      listener=createServer({requestTimeout:10000,headersTimeout:5000},serve);
      listener.on('error',()=>{starting=null;reject(Error('Guest preview unavailable'))});
      listener.listen(0,'127.0.0.1',()=>{origin='http://127.0.0.1:'+listener.address().port;resolve()});
    });
    return starting;
  }
  const cleanup=setInterval(()=>{try{prune()}catch{/* A later read checks expiry before returning any content. */}},60000);
  cleanup.unref();
  return {owner,read,post,redeem,markSeen,leave,async close(){
    stopped=true;clearInterval(cleanup);calls.clear();
    if(starting)await starting.catch(()=>{});
    if(listener?.listening)await new Promise(resolve=>listener.close(resolve));
  }};
}
