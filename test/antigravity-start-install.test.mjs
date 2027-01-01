import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const installer = fileURLToPath(new URL('../scripts/install-antigravity-participant.mjs', import.meta.url));
const linux = { skip: process.platform !== 'linux' };
const name = 'agentspaces-participant';
const get = path => JSON.parse(readFileSync(path));
function fixture(t) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "as new chat's test-"));
  t.after(() => rmSync(home,{recursive:true,force:true}));
  const config = join(home,'device.json'), dir = join(home,'.gemini','config');
  const hooks = join(dir,'hooks.json'), mcp = join(dir,'mcp_config.json');
  const token = randomBytes(32).toString('hex');
  writeFileSync(config,JSON.stringify({schemaVersion:1,host:'local',provider:'antigravity',token,
    authority:'127.0.0.1:1',address:'http://127.0.0.1:1',nativeExecutable:join(home,'language_server')}),{mode:0o600});
  writeFileSync(join(home,'hook-key.pem'),generateKeyPairSync('ed25519').privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600});
  const app = join(home,'app'), next = join(home,'updated-app');
  for (const path of [app,next]) {
    mkdirSync(path);
    for (const file of ['native-bootstrap-mcp.mjs','antigravity-hook.mjs'])
      writeFileSync(join(path,file),'throw Error("Fixture must never be run")');
  }
  const run = (path,...args) => {
    const res = spawnSync(process.execPath,[installer,'--config',config,'--app-dir',path,...args],
      {env:{HOME:home, USERPROFILE:home, PATH:process.env.PATH},encoding:'utf8',timeout:15000});
    assert(![token,'PRIVATE KEY'].some(s=>(res.stdout+res.stderr).includes(s)));
    return res;
  };
  const install = (path,...args) => {
    const res = run(path,'--install',...args);
    assert.equal(res.status,0,res.stderr);
    return JSON.parse(res.stdout);
  };
  return {app,next,dir,hooks,mcp,run,install,group:()=>get(hooks)[name]};
}

test('new chat setup is opt-in, previews both files and adds one identical native handler per event',linux,t=>{
  const f=fixture(t);
  const preview=f.run(f.app,'--new-chats');
  assert.equal(preview.status,0,preview.stderr);
  assert.deepEqual(JSON.parse(preview.stdout).files,['hooks.json','mcp_config.json']);
  assert(!existsSync(f.dir));
  const result=f.install(f.app,'--new-chats','--room-tools');
  assert.equal(result.nativeSessionsRestarted,false);
  const group=f.group();
  assert.deepEqual(group.SessionStart,group.PreToolUse[0].hooks);
  assert.deepEqual(group.PreInvocation,group.SessionStart);
  assert.equal(group.Stop,undefined);
  assert.equal(group.SessionStart.length,1);
  assert.equal(f.install(f.app).status,'current');
  assert.equal(f.install(f.app,'--inbox').status,'current');
  assert.equal(f.install(f.app,'--new-chats').status,'current');
  assert.equal(f.run(f.app,'--new-chats','--new-only','--install').status,1);
  const before=get(f.mcp);
  f.install(f.next,'--previous-app-dir',f.app);
  const moved=f.group();
  assert.deepEqual(moved.SessionStart,moved.PreInvocation);
  assert.equal(moved.Stop,undefined);
  assert.deepEqual(moved.SessionStart,moved.PreToolUse[0].hooks);
  assert(moved.SessionStart[0].command.includes('updated-app'));
  assert.deepEqual(get(f.mcp).mcpServers[name].tools,before.mcpServers[name].tools);
});

test('turn status is opt-in, preserved across updates, reversible and refuses custom Stop commands',linux,t=>{
  const f=fixture(t);
  assert.equal(f.run(f.app,'--turn-status').status,1);
  f.install(f.app,'--new-chats');
  assert.equal(f.group().Stop,undefined);
  assert.deepEqual(f.install(f.app,'--turn-status').files,['hooks.json']);
  const group=f.group();
  assert.deepEqual(group.Stop,group.PreInvocation);
  assert.match(group.Stop[0].command,/--turn-status/);
  assert.doesNotMatch(group.SessionStart[0].command,/--turn-status/);
  assert.deepEqual(group.SessionStart,group.PreToolUse[0].hooks);
  assert.equal(f.install(f.app).status,'current');
  f.install(f.next,'--previous-app-dir',f.app);
  assert.match(f.group().Stop[0].command,/updated-app/);
  f.install(f.next,'--no-turn-status');
  assert.equal(f.group().Stop,undefined);
  assert.deepEqual(f.group().SessionStart,f.group().PreInvocation);
  const legacy=get(f.hooks);
  legacy[name].Stop=[{command:'customized'}];
  writeFileSync(f.hooks,JSON.stringify(legacy));
  assert.equal(f.run(f.next,'--install','--turn-status').status,1);
  assert.deepEqual(get(f.hooks),legacy);
});

test('existing settings retain unrelated hooks and tool options through enable and disable',linux,t=>{
  const f=fixture(t);
  mkdirSync(f.dir,{recursive:true});
  const other={enabled:false,SessionStart:[{command:'untouched'}]};
  writeFileSync(f.hooks,JSON.stringify({other}),{mode:0o600});
  f.install(f.app,'--inbox','--eager');
  const before=get(f.hooks), mcp=readFileSync(f.mcp);
  assert.equal(before[name].SessionStart,undefined);
  f.install(f.app,'--new-chats');
  assert.deepEqual(f.group().SessionStart,before[name].PreInvocation);
  f.install(f.app,'--no-new-chats');
  assert.deepEqual(get(f.hooks),before);
  f.install(f.app,'--new-chats');
  f.install(f.app,'--no-new-chats','--no-inbox');
  assert.deepEqual(get(f.hooks),{other,[name]:{PreToolUse:before[name].PreToolUse}});
  assert.deepEqual(readFileSync(f.mcp),mcp);
});

test('conflicting flags and modified installer entries preserve both settings files',linux,t=>{
  const f=fixture(t);
  f.install(f.app,'--new-chats');
  const before=readFileSync(f.hooks), mcp=readFileSync(f.mcp);
  for (const args of [['--new-chats','--no-inbox'],['--no-inbox'],['--new-chats','--no-new-chats']]) {
    assert.equal(f.run(f.app,'--install',...args).status,1);
    assert.deepEqual(readFileSync(f.hooks),before);
    assert.deepEqual(readFileSync(f.mcp),mcp);
  }
  for (const edit of [g=>{g.SessionStart[0].command='private customized hook';},g=>{delete g.PreInvocation;},g=>{g.enabled=false;}]) {
    const changed=JSON.parse(before);
    edit(changed[name]);
    writeFileSync(f.hooks,JSON.stringify(changed));
    assert.equal(f.run(f.next,'--previous-app-dir',f.app,'--install','--no-new-chats').status,1);
    assert.deepEqual(get(f.hooks),changed);
    assert.deepEqual(readFileSync(f.mcp),mcp);
  }
});

test('new-chat options fail before settings access outside Linux', {skip:process.platform==='linux'},()=>{
  for (const flag of ['--new-chats','--no-new-chats']) {
    const res=spawnSync(process.execPath,[installer,flag],{encoding:'utf8'});
    assert.equal(res.status,1);
    assert.match(res.stderr,/Linux/);
  }
});
