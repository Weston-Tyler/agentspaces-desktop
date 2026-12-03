import test from 'node:test';
import assert from 'node:assert/strict';
import { previewNote } from '../ui/checkpoint-note.js';
test('ten numbered promises survive with an unclassified line and no automatic decisions',()=>{
  const tasks=Array.from({length:10},(_,i)=>'Review item '+(i+1));
  const note=['Maybe add billing later',...tasks.map((s,i)=>(i+1)+'. '+s),'Approach: Keep the signed board','Next: Review the evidence'].join('\n');
  assert.deepEqual(previewNote(note),{tasks,remaining:['Maybe add billing later'],approach:'Keep the signed board',next:'Review the evidence'});
});
test('completed boxes, competing approaches and ambiguous prose remain available for manual review',()=>{
  const d=previewNote('- [x] Done already\n- [ ] New task\nTask: New task\nApproach: One\nApproach: Two\nMaybe later');
  assert.deepEqual(d.tasks,['New task']);assert.equal(d.approach,'');
  assert.deepEqual(d.remaining,['- [x] Done already','Approach: One','Approach: Two','Maybe later']);
});
test('review position expires, is scoped to an item and never stores note content',async()=>{
 const {reviewCursor}=await import('../ui/checkpoint-note.js'),data=new Map();
 const storage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
 const c=reviewCursor(storage,'item-1',100);c.mark(2,200);
 assert.equal(c.read(4),2);assert.equal(reviewCursor(storage,'item-2',101).read(4),0);
 assert.equal(reviewCursor(storage,'item-1',201).read(4),0);
 assert.equal(data.size,0);
});
