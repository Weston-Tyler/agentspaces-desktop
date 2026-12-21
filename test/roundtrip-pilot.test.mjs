import test from 'node:test';import assert from 'node:assert/strict';import {score} from '../scripts/score-roundtrip-pilot.mjs';
const seq=['Desktop A → Markdown B','Markdown B → Desktop A','Markdown A → Desktop B','Desktop B → Markdown A'];
const arm=sec=>({activeSeconds:sec,waitSeconds:0,facts:[true,true,true,true],disclosure:false});
const cohort=()=>Array.from({length:12},(_,i)=>({schema:'agentspaces.pilot.v1',slot:i+1,order:seq[i%4],returned:i<6,desktop:arm(70),markdown:arm(100)}));
test('matched reduction, thresholds and no fabricated human results',()=>{assert.equal(score([]).disposition,'incomplete');let c=cohort();assert.equal(score(c).disposition,'pilot gates met');c[0].returned=null;assert.equal(score(c).disposition,'incomplete');c[0].desktop.disclosure=true;assert.equal(score(c).disposition,'stop for disclosure');});
test('reject repeated slots and wrong order, insufficient accuracy misses gate',()=>{let c=cohort();assert.throws(()=>score([c[0],c[0]]));c[0].order='unknown';assert.throws(()=>score(c));c=cohort();for(const r of c.slice(0,4))r.desktop.facts[3]=false;assert.equal(score(c).disposition,'pilot gates missed');});
