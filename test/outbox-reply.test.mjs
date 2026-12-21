import test from 'node:test';
import assert from 'node:assert/strict';
import {makeReply} from '../ui/outbox-reply.js';
import {readHeader} from '../ui/shared-folder.js';
const input={name:'2031-01-08_11_review.md',subject:'review-answer',body:'The field is optional.',day:'2031-01-09',number:'02',language:'lv'};
test('export stays local, references exact original and never marks the other party’s work closed',()=>{
 const {filename,text}=makeReply(input);assert.equal(filename,'2031-01-09_02_review-answer.md');
 const row=readHeader(filename,text);assert.equal(row.parent,input.name);assert.equal(row.status,'New');
 assert.equal(readHeader(filename,makeReply({...input,language:'en'}).text).parent,input.name);
 assert.throws(()=>makeReply({...input,subject:'../other'}));assert.throws(()=>makeReply({...input,name:'title.md\nStatus: Closed'}));
 assert.throws(()=>makeReply({...input,number:'100'}));assert.throws(()=>makeReply({...input,day:'2031-02-29'}));
});
