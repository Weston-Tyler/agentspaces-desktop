// Shared between the browser, the outbound Business client and the worker.
// JOSE implements all key management and authenticated encryption. The service
// sees routing headers and checks the releasing owner's signature, never plaintext.
import { GeneralEncrypt, generalDecrypt, CompactSign, compactVerify, base64url } from "jose";
const utf8 = new TextEncoder();
const decoder = new TextDecoder("utf-8", {fatal:true});
const alg = "ECDH-ES+A256KW", enc = "A256GCM", typ = "agentspaces+jwe";
const curve = { name:"ECDH", namedCurve:"P-256" };
const required = (ok) => { if (!ok) throw Error("Encrypted item could not be verified. Review the project keys and refresh."); };
const exact = (v,keys) => v && typeof v==="object" && !Array.isArray(v) &&
 Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k));
const b64 = s => typeof s==="string" && /^[A-Za-z0-9_-]+$/.test(s);
const stable = v => Array.isArray(v) ? v.map(stable) :
  v && typeof v==="object" ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])) : v;
const encode = v => utf8.encode(JSON.stringify(stable(v)));
const hash = async data => new Uint8Array(await crypto.subtle.digest("SHA-256",data));
const publicKey = async key => base64url.encode(new Uint8Array(await crypto.subtle.exportKey("spki",key)));
async function load(s,verify=false) {
 required(b64(s)&&s.length===122);
 const key=await crypto.subtle.importKey("spki",base64url.decode(s),verify?{...curve,name:"ECDSA"}:curve,true,verify?["verify"]:[]);
 required(await publicKey(key)===s);
 return key;
}
export async function makeKeys(){
 const [r,w]=await Promise.all([crypto.subtle.generateKey(curve,false,["deriveBits"]),crypto.subtle.generateKey({...curve,name:"ECDSA"},false,["sign","verify"])]);
 return {reader:r.privateKey,signer:w.privateKey,public:{read:await publicKey(r.publicKey),verify:await publicKey(w.publicKey)}};
}
export async function validateOwner(value){
 required(exact(value,["read","verify"]) && value.read!==value.verify);
 await Promise.all([load(value.read),load(value.verify,true)]);
}
export async function validateReader(value){ await load(value); }
export function manifest(origin,project,epoch,stage,side,ref,digest) {
 return {origin,project,epoch,stage,side,ref,digest};
}
export async function safetyNumber(origin,project,epoch,directory) {
 const bytes=await hash(encode([typ,origin,project,epoch,directory]));
 return Array.from(bytes.slice(0,16),b=>b.toString(16).padStart(2,"0")).join("").toUpperCase().match(/.{4}/g).join(" ");
}
export async function sealContent(keys,context,directory,plaintext) {
 required(typeof plaintext==="string"&&plaintext.length>0&&plaintext.length<=16384);
 const jwe=new GeneralEncrypt(utf8.encode(plaintext)).setProtectedHeader({enc,typ,context});
 for(const id of Object.keys(directory).sort()) {
   jwe.addRecipient(await load(directory[id].read)).setUnprotectedHeader({alg,kid:id});
 }
 const box=await jwe.encrypt();
 const proof=await new CompactSign(await hash(encode(box))).setProtectedHeader({alg:"ES256",typ:"agentspaces+jws"}).sign(keys.signer);
 return {box,proof};
}
function validEpk(key){
 return exact(key,["kty","crv","x","y"])&&key.kty==="EC"&&key.crv==="P-256"&&
   [key.x,key.y].every(v=>b64(v)&&v.length===43);
}
export async function validateEnvelope(sealed,context,directory,owner) {
 required(exact(sealed,["box","proof"]));
 const {box,proof}=sealed;
 required(exact(box,["iv","tag","protected","recipients","ciphertext"])&&
   [box.iv,box.tag,box.protected,box.ciphertext].every(b64)&&box.iv.length===16&&box.tag.length===22&&
   box.ciphertext.length<=32768 && box.protected.length<4096 && typeof proof==="string" && proof.length<512);
 const {payload,protectedHeader}=await compactVerify(proof,await load(owner.verify,true),{algorithms:["ES256"],typ:"agentspaces+jws"});
 required(exact(protectedHeader,["alg","typ"]) && base64url.encode(payload)===base64url.encode(await hash(encode(box))));
 const header=JSON.parse(decoder.decode(base64url.decode(box.protected)));
 const single=box.recipients?.length===1;
 required(exact(header,single?["enc","typ","context","epk"]:["enc","typ","context"]) &&
   header.enc===enc && header.typ===typ && (!single||validEpk(header.epk)) &&
   JSON.stringify(stable(header.context))===JSON.stringify(stable(context)));
 required(Array.isArray(box.recipients)&&box.recipients.length>=1&&box.recipients.length<=66);
 const ids=box.recipients.map(r=>{
   required(exact(r,["header","encrypted_key"])&&b64(r.encrypted_key)&&r.encrypted_key.length===54);
   const h=r.header;
   required(exact(h,single?["kid","alg"]:["kid","alg","epk"])&&h.alg===alg&&
     typeof h.kid==="string"&&/^(?:sponsor|partner|[0-9a-f-]{36})$/.test(h.kid)&&(single||validEpk(h.epk)));
   return h.kid;
 });
 required(new Set(ids).size===ids.length);
 if(directory)required(JSON.stringify(ids)===JSON.stringify(Object.keys(directory).sort()));
}
export async function openContent(keys,id,sealed,context,owner) {
 await validateEnvelope(sealed,context,null,owner);
 const recipients=sealed.box.recipients.filter(r=>r.header.kid===id);
 required(recipients.length===1);
 const result=await generalDecrypt({...sealed.box,recipients},keys.reader,{
   keyManagementAlgorithms:[alg],contentEncryptionAlgorithms:[enc],maxDecompressedLength:32768
 });
 return decoder.decode(result.plaintext);
}

export function recipients(directory,stage,author) {
  return Object.fromEntries(Object.entries(directory).filter(([id])=>
    stage==='pending' ? id===author :
    stage==='awaiting-partner' ? ['sponsor','partner'].includes(id) : true));
}
export function messageContext(origin,project,row){
  return manifest(origin,project,row.epoch,row.phase,row.proposer,
    [row.id,row.agentId,row.reference,row.classification,row.kind,row.replyTo,row.verifier],row.digest);
}
export function reviewer(row) {
  return row.phase==='released'&&row.classification==='SHARED_JV'
    ? (row.proposer==='sponsor'?'partner':'sponsor') : row.proposer;
}
export async function decodeMessage(keys,id,origin,project,row,directory) {
  required(row.state===row.phase||row.state==='declined');
  const raw=await openContent(keys,id,row.sealed,messageContext(origin,project,row),directory[reviewer(row)]);
  const digest=Array.from(await hash(utf8.encode(raw)),b=>b.toString(16).padStart(2,'0')).join('');
  required(digest===row.digest);
  const [fields,proof]=JSON.parse(raw);
  required(Array.isArray(fields)&&fields.length===10&&fields[0]==='agentspaces-business-draft-v1'&&
    fields[1]===origin&&fields[2]===project&&fields[3]===row.agentId&&fields[4]===row.reference&&
    fields[5]===row.classification&&fields[6]===row.kind&&typeof fields[7]==='string'&&fields[8]===row.replyTo);
  const author=await load(row.verifier,true);
  required(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},author,Uint8Array.from(atob(proof),c=>c.charCodeAt(0)),utf8.encode(JSON.stringify(fields))));
  return {raw,text:fields[7]};
}
