import test from 'node:test';
import assert from 'node:assert/strict';
import {readCard, handoff} from '../ui/review-handoff.js';
const d={entryId:'w1',repository:'Desktop',title:'Resume setup',base:'abc',status:'claimed',brief:'Original intent',checkpoint:{approach:'Use two checks',nextStep:'Try a clean install',rows:[{id:'x',title:'Check retry',state:'open',source:'Pilot'}]},decisions:[{id:'d1',title:'Invite pilot',hash:'decision-hash'}],reports:[{id:'r1',name:'Test result',digest:'digest'}],partial:true};
test('minimal handoff includes a work reference, coverage and authority boundaries',()=>{
 const t=handoff(d,{purpose:'review'});assert.match(t,/w1/);assert.match(t,/partial/i);assert.match(t,/recorded base/i);assert.doesNotMatch(t,/Invite pilot|digest|Check retry|Original intent|Try a clean install/);assert.match(t,/no authority/i);
});
test('only explicit selections and editable question travel',()=>{
 const t=handoff(d,{purpose:'review',question:'Which tests ran?',include:['brief','next','row:x','report:r1','decision:d1']});for(const s of ['Which tests ran?','Original intent','Try a clean install','Check retry','Pilot','r1','digest','decision-hash'])assert.ok(t.includes(s),s);assert.doesNotMatch(t,/Use two checks/);
});
test('expired checkpoints cannot carry recorded values',()=>{assert.doesNotMatch(handoff({...d,checkpoint:{...d.checkpoint,expired:true}},{include:['next','row:x']}),/Try a clean install|Check retry/);});
test('reads display data only from A2A 0.3 and 1.0 cards',()=>{for(const v of [{protocolVersion:'0.3.0'},{supportedInterfaces:[{protocolVersion:'1.0',url:'https://example.invalid/token'}]}]){const c=readCard(JSON.stringify({...v,name:'Reviewer',skills:[{id:'a',name:'Compare evidence'}],signature:'sensitive'}));assert.deepEqual(c,{name:'Reviewer',skills:['Compare evidence']});}});
test('malformed, oversized and unknown card shapes are rejected',()=>{for(const c of ['{}','null','[]','{','X'.repeat(65537),JSON.stringify({name:'x',skills:[],protocolVersion:'9'})])assert.throws(()=>readCard(c));});
test('research observations stay paired with their source and never trigger a lookup',()=>{
 const t=handoff(d,{sources:[{claim:'Retry takes two seconds',url:'https://example.org/review'}]});assert.match(t,/Retry takes two seconds\nhttps:\/\/example.org\/review/);assert.match(t,/not independently verified/i);
 for(const url of ['javascript:alert(1)','https://user:password@example.org','', 'https://sample.test/\nnew'])assert.throws(()=>handoff(d,{sources:[{claim:'Claim',url}]}));
});
