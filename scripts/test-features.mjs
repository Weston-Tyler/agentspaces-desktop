import {spawnSync} from 'node:child_process';
import {appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir, homedir} from 'node:os';
import {join} from 'node:path';
import {catalog, checkCatalog, suiteInventory, assess, cleanEnvironment, root, summarize, scenarioPassed, verifyTotals} from './feature-suite.mjs';

const out=join(root,'coverage','features');
mkdirSync(out,{recursive:true});
const save=(name,contents)=>writeFileSync(join(out,name),contents);
const startedAt=new Date().toISOString();
save('report.json',JSON.stringify({startedAt,status:'incomplete'}));
save('report.md','Feature run incomplete.\n');
const inventory=suiteInventory();
checkCatalog(catalog,inventory);
if(process.argv.length!==2 || process.platform!=='linux' || process.arch!=='x64' || process.versions.node.split('.')[0]!=='24')
  throw Error('The complete release suite requires Linux x64 and Node 24. For portable tests use npm test.');
const head=spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).stdout?.trim();
const modified=spawnSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'});
const results=Object.create(null);
const faults=[];
const home=mkdtempSync(join(tmpdir(),'desktop-features-'));
function execute(args,job,timeout) {
  const profile=mkdtempSync(join(home,'user-'));
  try {
    const env=cleanEnvironment(profile);
    if(job) {
      env.PLAYWRIGHT_BROWSERS_PATH??=join(process.env.XDG_CACHE_HOME||join(homedir(),'.cache'),'ms-playwright');
    }
    return spawnSync(process.execPath,args,{cwd:root, env, encoding:'utf8', timeout,
      stdio:['ignore','pipe','inherit'], maxBuffer:4*1024*1024, killSignal:'SIGKILL'});
  } finally {
    rmSync(profile,{recursive:true,force:true,maxRetries:3});
  }
}

try {
  console.log('Running '+inventory.tests.length+' test files in isolated Node processes…');
  const suite=execute(['--test','--test-concurrency=4','--test-timeout=120000',
    '--test-reporter='+new URL('./feature-reporter.mjs',import.meta.url).href,
    ...inventory.tests.map(name=>'test/'+name+'.test.mjs')],false,12*60_000);
  if(suite.status!==0) faults.push('Node suite did not complete successfully: '+(suite.error?.code??suite.signal??suite.status));
  for(const line of (suite.stdout??'').split('\n').filter(Boolean)) {
    const {key,...entry}=JSON.parse(line);
    if(results[key]) throw Error('Duplicate result: '+key);
    results[key]=entry;
  }
  faults.push(...verifyTotals(results,inventory.tests));
  const timings=results['feature-scale']?.discovery;
  if(!Number.isFinite(timings?.p50) || !(timings.p95>=timings.p50)) faults.push('Discovery timings missing or invalid');
  console.log('Node checks:',results.total);
  for(const name of inventory.scenarios) {
    if(Object.hasOwn(results,name)) throw Error('Duplicate result: '+name);
    const args=['scripts/'+name+'.mjs'];
    if(name==='check-roundtrip-baseline') args.push(join(home,'pilot'));
    const start=performance.now();
    const run=execute(args,true,120000);
    const ok=scenarioPassed(name,run);
    results[name]={success:ok, passed:Number(ok), failed:Number(!ok), skipped:0, todo:0,
      cancelled:0, durationMs:Math.round(performance.now()-start)};
    console.log(ok?'PASS':'FAIL',name,results[name].durationMs+'ms',run.error?.code??run.signal??'');
    if(!ok) console.error('Scenario failed or final receipt missing for '+name+'. See docs/feature-testing.md.');
  }
} finally {
  rmSync(home,{recursive:true,force:true,maxRetries:3});
}

const summary=assess(catalog,results);
const report={schema:1,scope:'isolated-fixtures',capabilityTableSha256:inventory.digest,
  requiresSeparateEvidence:['native-clients','physical-hosts','packaged-installers','publisher-trust','live-services'],
  startedAt,finishedAt:new Date().toISOString(),head,
  modified:modified.status===0?Boolean(modified.stdout):null,
  platform:process.platform,arch:process.arch,node:process.versions.node,
  version:JSON.parse(readFileSync(join(root,'package.json'))).version,
  ...summary,ok:summary.ok && !faults.length,faults,results};
const total=report.results.total;
const markdown=summarize(report)+'\n'+
  (report.ok?'**Automated checks passed.**':'**Verification failed.**')+
  ' '+(total?.passed??0)+' Node tests passed, '+(total?.skipped??0)+' skipped. '+
  inventory.scenarios.filter(k=>results[k]?.success).length+'/'+inventory.scenarios.length+' scenarios passed.\n'+
  faults.map(text=>'\n- '+text+'\n').join('');
save('report.json',JSON.stringify(report,null,2)+'\n');
save('report.md',markdown);
if(process.env.GITHUB_ACTIONS==='true' && process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY,markdown);
console.log(markdown);
if(!report.ok) process.exitCode=1;
