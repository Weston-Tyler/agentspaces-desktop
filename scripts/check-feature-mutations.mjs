// Offline mutation checks for release-critical behavior. Each scenario starts
// from unmodified first-party sources, uses synthetic adapters and a fresh home,
// and must fail at the intended assertion. No live application is modified.
import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const scenarios=[
  {
    id:'repeated-delivery', module:'delivery-policy',
    name:'durable reservations and holds survive repeated requests, restarts, toggles and midnight',
    from:'now-r.at < duplicateWindow', to:'now-r.at > duplicateWindow',
    assertion:"assert.equal(held.reasonCode,'quiet_duplicate')",
    expected:'quiet_duplicate', actual:'quiet_cooldown',
  },
  {
    id:'thread-wake-limit', module:'delivery-policy',
    name:'one cap follows a recipient across senders, another limits the whole companion',
    from:'.length >= settings.perThreadLimit', to:'.length > settings.perThreadLimit',
    assertion:'assert.equal(f.sent.length,1)', expected:1, actual:2,
  },
  {
    id:'revoked-sharing', module:'delivery-review',
    name:'receipts project original references, respect current grants and omit raw content',
    from:'grant.enrolled&&grant.share&&grant.retrieve', to:'grant.enrolled&&grant.retrieve',
    assertion:'f.grant[key]=false;assert.equal(f.read().total,0)', expected:0, actual:1,
  },
  {
    id:'stale-receipt', module:'delivery-review',
    name:'accepted receipt wins over stale unsent fields only for the matching thread and request',
    from:'row.queuedSubmissionId||row.acceptedAt', to:'row.queuedSubmissionId',
    assertion:"assert.equal(f.read().items[0].state,'accepted')",
    expected:'accepted', actual:'not-sent',
  },
  {
    id:'output-budget', module:'usage-controls',
    name:'limits are opt-in and changes cannot clear daily use or fabricate costs',
    from:'totals.reservedOutputTokens+extra*entry.maxOutputTokens', to:'totals.reservedOutputTokens',
    assertion:'await assert.rejects(f.ask(2),/output.*limit/i)',
    operator:'rejects', message:'Missing expected rejection.',
  },
];

// The same module doubles as a Node test reporter. Only emit the data needed
// to identify the expected behavioral failure, never fixture logs or stacks.
export default async function* reporter(events){
  for await(const {type,data} of events){
    if(type!=='test:pass' && type!=='test:fail')continue;
    const cause=data.details.error?.cause;
    const result={name:data.name,type,skip:!!data.skip||!!data.todo};
    if(cause?.code==='ERR_ASSERTION'){
      result.operator=cause.operator;
      result.line=Number(cause.stack.match(/\.test\.mjs:(\d+):\d+/)?.[1]);
      if(cause.operator==='rejects')result.message=cause.message;
      else{result.expected=cause.expected;result.actual=cause.actual;}
    }
    yield JSON.stringify(result)+'\n';
  }
}

function exercise(folder,scenario,mutated){
  const {module,name,id,expected,actual,operator,message}=scenario;
  const test='test/'+module+'.test.mjs';
  const path=join(folder,mutated?'changed':'original');
  mkdirSync(path,{mode:0o700});
  const run=spawnSync(process.execPath,[
    '--test','--test-reporter='+import.meta.url,'--test-name-pattern=^'+RegExp.escape(name)+'$',test
  ],{
    cwd:folder,encoding:'utf8',timeout:30000,
    env:{HOME:path,USERPROFILE:path,TMPDIR:path,TMP:path,TEMP:path,XDG_CONFIG_HOME:path,
      XDG_DATA_HOME:path,PATH:dirname(process.execPath)},
  });
  if(run.error)throw run.error;
  const phase=id+(mutated?' mutated':' control');
  assert.equal(run.signal,null,phase+' was interrupted');
  const events=run.stdout.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
  assert.equal(events.length,1,phase+' must run exactly one named check');
  const target={name,type:mutated?'test:fail':'test:pass',skip:false};
  if(mutated){
    const body=readFileSync(join(folder,test),'utf8');
    const start=body.indexOf("test('"+name+"'");
    assert.ok(start>=0,phase+' title changed');
    const next=body.indexOf('\ntest(',start+1);
    const section=body.slice(start,next<0?undefined:next);
    assert.equal(section.split(scenario.assertion).length,2,phase+' assertion changed or ambiguous');
    target.line=body.slice(0,start+section.indexOf(scenario.assertion)).split('\n').length;
    if(operator)Object.assign(target,{operator,message});
    else Object.assign(target,{operator:'strictEqual',expected,actual});
  }
  assert.deepEqual(events[0],target,phase+' unexpected test result');
  assert.equal(run.status,mutated?1:0,phase+' unexpected process status');
}

function check(scenario){
  const temp=mkdtempSync(join(tmpdir(),'as-mutation-'));
  try{
    // Copy only first-party modules and this test. Resolve dependencies from
    // the checkout without copying runtime state or changing dependencies.
    copyFileSync(join(root,'package.json'),join(temp,'package.json'));
    symlinkSync(join(root,'node_modules'),join(temp,'node_modules'),'junction');
    for(const dir of ['app','ui']){
      mkdirSync(join(temp,dir));
      for(const file of readdirSync(join(root,dir),{withFileTypes:true})){
        if(file.isFile()&&/\.[cm]?js$/.test(file.name))
          copyFileSync(join(root,dir,file.name),join(temp,dir,file.name));
      }
    }
    mkdirSync(join(temp,'test'));
    const testFile=scenario.module+'.test.mjs';
    copyFileSync(join(root,'test',testFile),join(temp,'test',testFile));
    const path=join(temp,'app',scenario.module+'.mjs');
    const source=readFileSync(path,'utf8');
    assert.equal(source.split(scenario.from).length,2,scenario.id+' mutation site changed or ambiguous');
    assert.notEqual(scenario.from,scenario.to);
    exercise(temp,scenario,false);
    writeFileSync(path,source.replace(scenario.from,scenario.to));
    exercise(temp,scenario,true);
    console.log('PASS '+scenario.id+' · '+scenario.name);
  }finally{
    rmSync(temp,{recursive:true,force:true});
  }
}

// Early Node 24 releases do not expose import.meta.main. Never report a
// successful empty run when called directly on those runtimes.
if(import.meta.main ?? process.argv[1]===fileURLToPath(import.meta.url)){
  for(const scenario of scenarios)check(scenario);
  console.log('Verified '+scenarios.length+' controls and '+scenarios.length+' exact mutation failures.');
}
