import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync} from 'node:fs';
import {Store} from '../app/store.mjs';

test('an old settings snapshot cannot overwrite a later revocation or recreate missing state', t => {
 const dir=mkdtempSync(join(tmpdir(),'as-settings-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const current=new Store(dir);
 current.data.grants.room={allowed:true};current.save();
 const stale=new Store(dir);
 current.data.grants.room={allowed:false};current.save();
 assert.throws(()=>stale.audit('old write'),/changed/);
 const verified=new Store(dir);
 assert.equal(verified.data.grants.room.allowed,false);
 rmSync(verified.path);
 assert.throws(()=>verified.save(),/changed/);
});
