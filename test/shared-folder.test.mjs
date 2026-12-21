import test from 'node:test';
import assert from 'node:assert/strict';
import {readHeader,matchFolders} from '../ui/shared-folder.js';
test('opposite outbox plus full name disambiguates repeated numbers, no body returned',()=>{
 const a='2026-02-01_01_A.md',b='2026-02-01_01_B.md';
 const first=readHeader(a,'\ufeff**Statuss:** jauns\r\nTermiņš: 2026-03-01\nAtbilde uz: -\nPRIVATE BODY');
 const second=readHeader(b,'Status: in progress\nDeadline: 2026-02-30');
 const reply=readHeader(b,'Statuss: atbildēts\nAtbilde uz: `'+a+'`\nTermins: -');
 const out=matchFolders([first,second],[reply]);assert.equal(out.length,3);
 assert.equal(out.find(x=>x.side===0&&x.name===a).responses,1);assert.equal(first.status,'New');assert.equal(first.due,'2026-03-01');
 assert.equal(out.find(x=>x.side===0&&x.name===b).responses,0);assert.ok(second.review);
 assert.ok(!JSON.stringify(out).includes('PRIVATE BODY'));assert.equal(reply.parent,a);
});
test('unmatched replies, duplicates and ambiguous headers require human review',()=>{
 const name='2026-01-05_01_a.md';
 for(const header of ['Date: 2026-01-01','Status: new\nReply to: ../x.md','Status: new\nStatus: closed','Status: accepted'])assert.ok(readHeader(name,header).review);
 const reply=readHeader(name,'Status: new\nReply to: other.md');
 assert.ok(matchFolders([], [reply])[0].review);assert.ok(matchFolders([reply,reply],[]).every(x=>x.review));
 assert.ok(readHeader('2026-02-29_01_X.md','Status: closed').review);
});

const message=(name,parent='-',status='New')=>readHeader(name,`Status: ${status}\nReply to: ${parent}\nDue: -`);

test('only a complete leading metadata block is trusted and conflicting values are cleared',()=>{
 for (const header of [
  'Status: New', 'Status: New\nDue: -', 'Status: New\nReply to: -',
  'Status: New\nReply to:\nDue: -', 'Status: New\nReply to: -\nDue:',
 ]) assert.equal(readHeader('a.md',header).review,true);
 for(const head of ['Title','', 'Date: 2026-01-01\n', '# Overview']) {
  const parsed=readHeader('a.md',head+'\nStatus: Closed\nReply to: a.md\nDue: -');
  assert.equal(parsed.status,'Unknown');assert.equal(parsed.parent,null);assert.equal(parsed.review,true);
 }
 const clean=readHeader('a.md','Date: 2026-02-03\n**Statuss:** darbā\nAtbilde uz: -\nTermins: -\n\nStatus: closed');
 assert.equal(clean.status,'In progress');assert.equal(clean.review,false);
 const dup=readHeader('a.md','Status: New\nReply to: a.md\nReply to: b.md\nDeadline: -\nStatus: Closed');
 assert.equal(dup.status,'Unknown');assert.equal(dup.parent,null);assert.equal(dup.review,true);
});

test('duplicate sources and targets, dangling and cyclic links never count as responses',()=>{
 for(const [own,partner] of [
  [[message('a.md','b.md'),message('a.md','b.md')],[message('b.md')]],
  [[message('a.md','b.md')],[message('b.md'),message('b.md')]],
  [[message('a.md','b.md')],[message('b.md','a.md')]],
  [[message('a.md','b.md'),message('c.md','d.md')],[message('b.md','c.md'),message('d.md','a.md')]],
  [[message('a.md','missing.md')],[]]
 ]) {
   const rows=matchFolders(own,partner);
   assert.ok(rows.every(row=>!row.parent && !row.responses && !row.possibleResponses));
   assert.ok(rows.filter(r=>r.name==='a.md').every(row=>row.review));
 }
});

test('valid filename links with uncertain status remain visibly tentative',()=>{
 for(const badSide of [0,1]){
   const rows=matchFolders([message('a.md','-',badSide===0?'other':'New')],[message('b.md','a.md',badSide===1?'unknown':'New')]);
   const original=rows.find(r=>r.side===0);
   assert.equal(original.responses,0);assert.equal(original.possibleResponses,1);
   assert.equal(rows.find(r=>r.side===1).tentative,true);
 }
});

const foldersFor=items=>items.map(list=>({
 async queryPermission(){return 'granted'},
 async *values(){yield* list;}
}));
const fakeFile=(name,time=1)=>({
 kind:'file',name,async getFile(){return {
  name,lastModified:time,size:100,
  slice(start,end){assert.deepEqual([start,end],[0,4096]);return {text:async()=>'Status: New\nReply to: -\nDue: -'}}
 }}
});

test('names only never opens files or recurses, imported and outgoing files do not alert',async()=>{
 const {scanOutboxes}=await import('../ui/shared-folder.js');
 const file={kind:'file',name:'a.md',getFile(){assert.fail('content opened')}};
 const nested={kind:'directory',name:'subdirectory',values(){assert.fail('recursive walk')}};
 const imported=await scanOutboxes(foldersFor([[nested],[file]]));
 assert.equal(imported.incoming,0);assert.equal(imported.rows.length,1);assert.equal(imported.rows[0].status,null);
 const changed=await scanOutboxes(foldersFor([[fakeFile('outgoing.md')],[file,fakeFile('b.md')]]),{prior:imported.index});
 assert.equal(changed.incoming,1);assert.equal(changed.rows.filter(r=>r.changed).length,2);
 const unchanged=await scanOutboxes(foldersFor([[],[file,fakeFile('b.md',2)]]),{prior:changed.index});
 assert.equal(unchanged.incoming,0);
});

test('opted-in headers detect incoming updates, cache unchanged headers and honor disconnect',async()=>{
 const {scanOutboxes}=await import('../ui/shared-folder.js');
 const empty=await scanOutboxes(foldersFor([[],[]]),{headers:true});
 const imported=await scanOutboxes(foldersFor([[],[fakeFile('b.md')]]),{headers:true,prior:empty.index});
 assert.equal(imported.incoming,1);assert.equal(imported.rows[0].status,'New');
 const cached=fakeFile('b.md'),old=cached.getFile;
 cached.getFile=async()=>({...await old(),slice(){assert.fail('reread unchanged')}});
 const unchanged=await scanOutboxes(foldersFor([[],[cached]]),{headers:true,prior:imported.index});
 assert.equal(unchanged.incoming,0);
 const updated=await scanOutboxes(foldersFor([[fakeFile('a.md')],[fakeFile('b.md',2)]]),{headers:true,prior:unchanged.index});
 assert.equal(updated.incoming,1);
 let active=true;
 const aborting=fakeFile('a.md');
 aborting.getFile=async()=>{active=false;return {slice(){assert.fail('disconnected')}}};
 const stopped=await scanOutboxes(foldersFor([[aborting],[]]),{headers:true,active:()=>active});
 assert.equal(stopped,null);
});
