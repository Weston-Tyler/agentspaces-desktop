// Intentionally restrictive. No work identifiers, free text, credentials or grants travel.
const roles=['lead','workflow','librarian','reviewer','operations','analyst'];
export function readPreset(text){
  if(typeof text!=='string'||text.length>1024)throw Error('Preset must fit in 1 KiB');
  let p;try{p=JSON.parse(text);}catch{throw Error('Use a valid AgentSpaces preset JSON document');}
  if(!p||Object.keys(p).sort().join()!=='kind,role,target,version'||p.kind!=='agentspaces-coordinator-preset'||p.version!==1||!roles.includes(p.role))throw Error('Unknown preset version, role or fields');
  const m=p.target;if(m!==null&&(!m||Object.keys(m).sort().join()!=='maximum,metric'||!['unresolved','blocked','decisions'].includes(m.metric)||!Number.isSafeInteger(m.maximum)||m.maximum<0||m.maximum>10000))throw Error('Invalid preset metric');
  return {role:p.role,target:m};
}
export function writePreset(b){
  const doc={kind:'agentspaces-coordinator-preset',version:1,role:b.role,target:b.measure?{metric:b.measure.metric,maximum:b.measure.maximum}:null};
  const text=JSON.stringify(doc,null,2);readPreset(text);return text;
}
