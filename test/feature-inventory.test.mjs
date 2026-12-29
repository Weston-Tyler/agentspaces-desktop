import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {observeProviderApps,providerDefinitions} from '../app/provider-inventory.mjs';

// Independent examples keep a spelling regression in the detector from
// propagating to its own fixtures. Empty markers cannot start a real client.
const programs={
  codex:'codex.exe',claude:'claude.cmd',grok:'grok.exe',gemini:'gemini.ps1',
  'cursor-agent':'cursor-agent.exe',agy:'agy.exe',copilot:'copilot.exe',
  opencode:'opencode.cmd',aider:'aider.exe',qwen:'qwen.bat',amp:'amp.exe',
  ollama:'ollama.exe',goose:'goose.exe',droid:'droid.exe',kimi:'kimi.exe',
  chatgpt:'ChatGPT/ChatGPT.exe','codex-app':'Codex/Codex.exe','claude-app':'AnthropicClaude/claude.exe',
  antigravity:'Antigravity/Antigravity.exe','antigravity-ide':'Antigravity IDE/Antigravity IDE.exe',
  cursor:'cursor/Cursor.exe',code:'Microsoft VS Code Insiders/Code - Insiders.exe',
  windsurf:'Windsurf/Windsurf.exe',zed:'Zed/Zed.exe',kiro:'Kiro/Kiro.exe',
  perplexity:'Perplexity/Perplexity.exe','lm-studio':'LM Studio/LM Studio.exe',
  'antigravity-remote':'.antigravity-hub-server/bin/v2/language_server.exe',
};

test('a clean inventory discovers every supported app marker and forgets uninstalled tools without conferring access',async t=>{
  const home=mkdtempSync(join(tmpdir(),'as-inventory-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const bin=join(home,'tools'),local=join(home,'apps');
  const options={platform:'win32',home,env:{PATH:bin,LOCALAPPDATA:local},
    processNames:[],presenceOnly:true};
  const scan=()=>observeProviderApps(providerDefinitions,options);
  const empty={platform:'win32',providers:[],processCheck:true};
  assert.deepEqual(await scan(),empty);
  const ids=Object.keys(programs).sort();
  assert.deepEqual(ids,providerDefinitions.map(d=>d.id).sort());
  const installed=new Map();
  for(const [id,path] of Object.entries(programs)){
    const base=id==='antigravity-remote'?home:path.includes('/')?local:bin;
    const file=join(base,path);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,'',{flag:'wx'});
    installed.set(id,file);
  }
  const result=await scan();
  assert.deepEqual(result.providers.map(p=>p.id).sort(),ids);
  for(const p of result.providers) assert.deepEqual(p,{id:p.id,installed:true,running:false});
  // A process name shared by a CLI and an app cannot prove which one is open.
  const changed=await observeProviderApps(providerDefinitions,{...options,
    processNames:['Claude.exe','Codex.exe','language_server.exe','Grok.exe','unrelated.exe']});
  assert.deepEqual(changed.providers.filter(p=>p.running).map(p=>p.id),['grok']);
  for(const [id,path] of installed) if(id!=='antigravity-ide') rmSync(path);
  assert.deepEqual((await scan()).providers,[{id:'antigravity-ide',installed:true,running:false}]);
  rmSync(installed.get('antigravity-ide'));
  assert.deepEqual(await scan(),empty);
});
