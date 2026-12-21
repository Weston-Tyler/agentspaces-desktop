import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const order=['Desktop A → Markdown B','Markdown B → Desktop A','Markdown A → Desktop B','Desktop B → Markdown A'];
export function score(rows){
 const seen=new Set(),seconds=[],full={desktop:0,markdown:0};let disclosures=0,returned=0,followups=0;
 for(const r of rows){
  if(r.schema!=='agentspaces.pilot.v1'||!Number.isInteger(r.slot)||r.slot<1||r.slot>12||seen.has(r.slot)||r.order!==order[(r.slot-1)%4]||![null,true,false].includes(r.returned))throw Error('Invalid, duplicate or inconsistent participant slot.');
  seen.add(r.slot);if(r.returned!==null)followups++;if(r.returned)returned++;
  for(const arm of ['markdown','desktop']){
   const a=r[arm];if(!a||!Number.isFinite(a.activeSeconds)||a.activeSeconds<=0||!Number.isFinite(a.waitSeconds)||a.waitSeconds<0||!Array.isArray(a.facts)||a.facts.length!==4||!a.facts.every(v=>typeof v==='boolean')||typeof a.disclosure!=='boolean')throw Error('Missing paired measurements.');
   if(a.facts.every(Boolean))full[arm]++;if(a.disclosure)disclosures++;
  }
  seconds.push(1-r.desktop.activeSeconds/r.markdown.activeSeconds);
 }
 seconds.sort((a,b)=>a-b);const n=seconds.length,median=n?(seconds[(n-1)>>1]+seconds[n>>1])/2:null;
 return {participants:n,allFourFacts:full,medianPairedActiveTimeReduction:median,disclosures,completedFollowups:followups,voluntaryReturns:returned,
  disposition:disclosures?'stop for disclosure':n!==12||followups!==12?'incomplete':full.desktop>=9&&median>=0.3-1e-10&&returned>=6?'pilot gates met':'pilot gates missed'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){console.log(JSON.stringify(score(process.argv.slice(2).map(f=>JSON.parse(readFileSync(f,'utf8')))),null,2));}
