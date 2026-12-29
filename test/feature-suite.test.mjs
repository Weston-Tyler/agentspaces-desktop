import assert from 'node:assert/strict';
import {test} from 'node:test';
import {providerDefinitions} from '../app/provider-inventory.mjs';
import {catalog, checkCatalog, assess, suiteInventory, cleanEnvironment, summarize, capabilityTable, scenarioPassed, verifyTotals} from '../scripts/feature-suite.mjs';

const one = {id:'inbox', claim:'Find a reply', guide:'native-connection', tests:['messages'], scenarios:['inbox-browser']};
const disk = {claims:[one.claim], guides:[one.guide], tests:['messages'], scenarios:['inbox-browser']};
const good = {passed:3, skipped:0, failed:0, todo:0, cancelled:0, success:true};
const passing = {messages:good, 'inbox-browser':{...good,passed:1}};

test('the capability table, every test file and every browser journey have a named owner',()=>{
  checkCatalog(catalog,suiteInventory());
  assert.deepEqual(providerDefinitions.map(x=>x.id).sort(),[
    'codex','claude','grok','gemini','agy','cursor-agent','copilot','opencode','aider','qwen','amp',
    'ollama','goose','droid','kimi','chatgpt','codex-app','claude-app','antigravity','antigravity-ide',
    'cursor','code','windsurf','zed','kiro','perplexity','lm-studio','antigravity-remote'
  ].sort(),'Review provider coverage when adding or retiring an integration');
});

test('a new claim, orphan script, duplicate feature, missing evidence or missing guide fails the inventory',()=>{
  checkCatalog([one],disk);
  for (const field of ['tests','scenarios','claims']) {
    assert.throws(()=>checkCatalog([one],{...disk,[field]:[...disk[field],'not-reviewed']}));
  }
  for (const field of ['tests','scenarios','guides']) assert.throws(()=>checkCatalog([one],{...disk,[field]:[]}));
  assert.throws(()=>checkCatalog([one,one],disk));
  for(const name of ['total',...one.tests])
    assert.throws(()=>checkCatalog([{...one,scenarios:[name]}],{...disk,scenarios:[name]}),/result key/);
  assert.throws(()=>checkCatalog([{...one,tests:[]}],disk));
});

test('no missing result, failed subprocess, cancellation, TODO, empty run or silent skip can count as a passing capability',()=>{
  assert.equal(assess([one],passing).ok,true);
  for(const broken of [undefined,{...good,passed:0},{...good,success:false},{...good,cancelled:1},
    {...good,failed:1},{...good,todo:1},{...good,skipped:1},{}, {...good,passed:NaN}]) {
    for(const key of ['messages','inbox-browser']) assert.equal(assess([one],{...passing,[key]:broken}).ok,false);
  }
  assert.equal(assess([one],{messages:good}).features[0].status,'missing');
  assert.match(summarize(assess([one],{messages:good})),/missing.*Find a reply/i);
});

test('feature jobs receive a disposable profile without inheriting account access, hooks or server addresses',()=>{
  const env=cleanEnvironment('/synthetic/home',{PATH:'/system/bin',HOME:'/original',USERPROFILE:'/original',
    GITHUB_TOKEN:'CANARY',CLAUDE_CONFIG_DIR:'CANARY',AGENTSPACES_STATE:'CANARY',GROK_HOME:'CANARY',CODEX_HOME:'CANARY',
    OPENAI_API_KEY:'CANARY',NODE_OPTIONS:'CANARY',SSH_AUTH_SOCK:'CANARY',GIT_CONFIG_COUNT:'CANARY',PLAYWRIGHT_MODULE:'CANARY'});
  assert.equal(env.HOME,'/synthetic/home');
  assert.equal(env.USERPROFILE,env.HOME);
  assert.equal(env.PATH,'/system/bin');
  assert.doesNotMatch(JSON.stringify(env),/CANARY|original/);
});

test('portable Windows fixtures keep OS runtime paths and isolate account and module resolution',()=>{
  const env=cleanEnvironment('D:\\scratch\\fixture',{
    SystemRoot:'C:\\Windows',ProgramData:'C:\\ProgramData',ProgramFiles:'C:\\Program Files',
    SystemDrive:'C:',OS:'Windows_NT',PROCESSOR_ARCHITECTURE:'AMD64',NUMBER_OF_PROCESSORS:'4',
    HOMEDRIVE:'C:',HOMEPATH:'\\original',PSModulePath:'CANARY',USERPROFILE:'CANARY',
    APPDATA:'CANARY',LOCALAPPDATA:'CANARY',CLAUDE_CONFIG_DIR:'CANARY',GITHUB_TOKEN:'CANARY'
  },'win32');
  assert.equal(env.ProgramData,'C:\\ProgramData');
  assert.equal(env.ProgramFiles,'C:\\Program Files');
  assert.equal(env.PROCESSOR_ARCHITECTURE,'AMD64');
  assert.equal(env.HOMEDRIVE,'D:');
  assert.equal(env.HOMEPATH,'\\scratch\\fixture');
  assert.doesNotMatch(JSON.stringify(env),/CANARY|original/);
});

test('changes inside existing feature promises and unexpected table formats cannot slip past review',()=>{
  const table='| Need | Implemented path | Current boundary |\n|---|---|---|\n';
  const current=capabilityTable(table+'|Find a reply|Inbox|By invitation|');
  const change=capabilityTable(table+'|Find a reply|Inbox|For everyone|');
  assert.notEqual(current.digest,change.digest);
  assert.throws(()=>checkCatalog([one],{...disk,...change}),/boundary/);
  for(const name of ['**New feature**','24-hour dispatch','检索']) {
    assert.deepEqual(capabilityTable(table+name+'|Button|Offline').claims,[name]);
  }
  for(const bad of ['|x|y|','|x||y|','|x|y|z|\n|x|y|z|']) assert.throws(()=>capabilityTable(table+bad));
});

test('a job must reach the right assertion receipt and complete all mutation controls',()=>{
  const key='check-journey-browser';
  const run={status:0,stdout:'PASS one manual retry, one work item, linked owner decision, exact result.'};
  assert.ok(scenarioPassed(key,run));
  for(const bad of [{stdout:'PASS'}, {stdout:'no tests'}, {status:2}, {error:new Error()}, {signal:'SIGTERM'}])
    assert.equal(scenarioPassed(key,{...run,...bad}),false);
  assert.equal(scenarioPassed('check-setup-browser',run),false);
  const footer='Verified 5 controls and 5 exact mutation failures.';
  assert.equal(scenarioPassed('check-feature-mutations',{status:0,stdout:footer}),false);
  const controls=['repeated-delivery','thread-wake-limit','revoked-sharing','stale-receipt','output-budget'];
  const receipts=keys=>({status:0,stdout:[...keys.map(k=>'PASS '+k+' · test'),footer].join('\n')});
  assert.equal(scenarioPassed('check-feature-mutations',receipts(controls)),true);
  assert.equal(scenarioPassed('check-feature-mutations',receipts(controls.fill(controls[0]))),false);
});

test('aggregate totals must reconcile with individual suites, including platform skips',()=>{
  const row={...good,tests:3};
  assert.deepEqual(verifyTotals({total:row,one:row},['one']),[]);
  for(const bad of [{success:false},{passed:2},{tests:0},{todo:1},{skipped:1,tests:4}])
    assert.ok(verifyTotals({total:{...row,...bad},one:row},['one']).length);
});
