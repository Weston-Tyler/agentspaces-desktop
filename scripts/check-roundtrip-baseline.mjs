// Controlled comparison of record fidelity. No inference or human timing is simulated.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {Store} from '../app/store.mjs';import {Engine} from '../app/engine.mjs';
import {reviewAction,reviewView} from '../app/handoff-return.mjs';
import {workstreamBrief} from '../app/coordinator.mjs';import {handoff} from '../ui/review-handoff.js';
const out=resolve(process.argv[2]??'outputs/roundtrip-pilot');mkdirSync(out,{recursive:true});
const scenarios=[
 {key:'A',title:'Remember the selected installer',question:'Does a retry keep the package that was selected?',constraint:'Use the saved package selection.',source:'https://example.org/fixtures/retry#case-4',open:'Offline installation has no test.',answer:'The retry preserved the selected package.',reason:'The recorded retry covers case 4. Offline behavior stays open.'},
 {key:'B',title:'Keep citations in the research export',question:'Does exporting preserve the claim-to-source link?',constraint:'Keep the citation next to the claim.',source:'https://example.org/fixtures/export#case-3',open:'Multiple citations on one claim remain untested.',answer:'The export kept the citation beside the claim.',reason:'Case 3 covers the single-source case. Multi-source coverage needs a follow-up.'}
];
const tmp=mkdtempSync(join(tmpdir(),'compare-return-'));
const e=new Engine(new Store(tmp),{diagnostics:()=>({}),close(){}},{nativeFactory(){throw Error('No native route in a pilot fixture.');}});
e.workspace.index={profile:{id:'fixture',account:'fixture',active:true,policy:'local-retrieval'}};const b=e.workBoard,scope={repositories:['Sample project']},results=[];
try{for(const c of scenarios){
 const md=['# '+c.title,'','## Question',c.question,'','## Constraint',c.constraint,'','## Source',c.source,'','## Open point',c.open,'','## Returned answer',c.answer,'','## Owner review','Accept answer. '+c.reason].join('\n')+'\n';
 const path=join(out,'Markdown-'+c.key+'.md');writeFileSync(path,md);
 const workId=(await b.mutate({action:'create',title:c.title,repository:'Sample project',base:'fixture-base',allowedFiles:c.key+'.md',brief:c.constraint,deliveryId:'compare-create-'+c.key},null)).entryId;
 const draft={purpose:'review',question:c.question,include:['brief'],sources:[{claim:c.open,url:c.source}]};
 const expected=handoff(workstreamBrief(b,null,{entryId:workId}),draft),send=(op,x)=>reviewAction(b,op,{scope,workId,...x});
 const requestId=(await send('track',{expected,draft})).entryId;
 const reply={requestId,source:'Fixture reviewer',answer:c.answer,evidence:c.source,disputes:c.open};
 const replyId=(await send('reply',reply)).entryId;
 assert.equal((await send('reply',reply)).entryId,replyId);
 const read=()=>reviewView(b,{scope,workId}).requests[0],r=read();
 await send('decide',{requestId,replyId,replyHash:r.replies[0].hash,sourceHash:r.currentHash,outcome:'accept',reason:c.reason});
 const v=read(),a=v.replies[0],saved=[v.text,a.answer,a.evidence,a.disputes,a.decision.reason].join('\n');
 const assess=text=>Object.fromEntries(['question','constraint','source','open','answer','reason'].map(k=>[k,text.includes(c[k])]));
 const result={scenario:c.key,markdown:assess(readFileSync(path,'utf8')),desktop:assess(saved),desktopReplyCountAfterRetry:v.replies.length,workStatusAfterAcceptance:b.view(null,{entryId:workId}).items[0].status};
 assert.ok([...Object.values(result.markdown),...Object.values(result.desktop)].every(Boolean));assert.equal(result.workStatusAfterAcceptance,'available');
 results.push(result);
 const task=['# Task '+c.key,c.title,'',c.question,c.constraint,c.source,c.open,'','Reviewer response',c.answer,c.open,'','Owner review',c.reason].join('\n');writeFileSync(join(out,'Task-'+c.key+'.md'),task);
}
writeFileSync(join(out,'comparison.json'),JSON.stringify({method:'Scripted exact-field recovery of two fictional tasks. Both arms receive identical facts and a supplied response. No people, timing, models or provider delivery.',scenarios:results,modelCalls:e.modelCalls},null,2));
console.log('PASS two matched round trips, six exact fields recovered in both arms, replay deduplicated, work remains open.');}
finally{b.close();rmSync(tmp,{recursive:true,force:true});}
