import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, writeFileSync, readFileSync, realpathSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';

test('owner separates the Antigravity pairing key from a non-exported registration device', {skip:process.platform==='darwin'},t=>{
  const home=mkdtempSync(join(realpathSync(tmpdir()),'as-antigravity-pair-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const run=(args,input='')=>execFileSync(process.execPath,['scripts/pair-antigravity-participant.mjs',...args],{
    env:{...process.env,HOME:home,USERPROFILE:home,AGENTSPACES_HOST_CONFIG:''},encoding:'utf8',input,stdio:'pipe'});
  const key=run(['--prepare']).trim();
  assert.match(key,/^[A-Za-z0-9+/]{59}=$/);
  assert.equal(run(['--prepare']).trim(),key);
  const token=randomBytes(32).toString('hex'), native=join(home,process.platform==='win32'?'agy.exe':'agy');
  writeFileSync(native,'inert fixture',{mode:0o700});
  const args=['--accept','--address','http://127.0.0.1:1234','--native',native];
  const device={host:'local',provider:'antigravity',token,hookKey:key,authority:'127.0.0.1:4321'};
  for(const changed of [{provider:'claude'},{hookKey:'no'}])
    assert.throws(()=>run(args,JSON.stringify({...device,...changed})));
  const out=run(args,JSON.stringify(device));
  assert(!out.includes(token));
  const saved=JSON.parse(readFileSync(join(home,'.agentspaces-desktop-native','automatic','antigravity','device.json')));
  assert.equal(saved.token,token);
  assert.equal(saved.authority,device.authority);
  assert.equal(saved.address,'http://127.0.0.1:1234');
  assert.throws(()=>run(args,JSON.stringify(device)));
});
