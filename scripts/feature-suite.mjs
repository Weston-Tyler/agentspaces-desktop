import {readFileSync, readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {reviewedTable} from './feature-catalog.mjs';
import {join,win32} from 'node:path';
import {fileURLToPath} from 'node:url';
export {catalog} from './feature-catalog.mjs';

export const root = fileURLToPath(new URL('../',import.meta.url));

export function capabilityTable(markdown) {
  const cells=line=>line.trim().replace(/^\||\|$/g,'').split('|').map(s=>s.trim());
  const rows=markdown.split(/\r?\n/).filter(line=>line.includes('|')).map(cells);
  if(rows.length<3 || rows[0].join('|')!=='Need|Implemented path|Current boundary'
      || rows[1].length!==3 || !rows[1].every(c=>/^:?-{3,}:?$/.test(c)))
    throw Error('Invalid product capability table');
  const entries=rows.slice(2);
  if(entries.some(row=>row.length!==3 || row.some(cell=>!cell))) throw Error('Malformed capability row');
  const claims=entries.map(row=>row[0]);
  unique(claims,'capability');
  const digest=createHash('sha256').update(JSON.stringify(entries)).digest('hex');
  return {claims,digest};
}

export function suiteInventory() {
  const files = (dir, ending, prefix='') => readdirSync(join(root,dir))
    .filter(n=>n.startsWith(prefix) && n.endsWith(ending)).map(n=>n.slice(0,-ending.length));
  const table=capabilityTable(readFileSync(join(root,'docs/product-capabilities.md'),'utf8'));
  return {...table, guides:files('docs','.md'), tests:files('test','.test.mjs'), scenarios:files('scripts','.mjs','check-')};
}

function unique(items, label) {
  if(!items.length) throw Error('Empty '+label);
  const seen=new Set();
  for(const item of items) {
    if(!item || seen.has(item)) throw Error('Invalid or duplicate '+label+': '+item);
    seen.add(item);
  }
  return seen;
}
export function checkCatalog(groups, inventory) {
  unique(groups.map(g=>g.id),'feature');
  unique(['total',...groups.flatMap(g=>[...g.tests,...g.scenarios])],'result key');
  const claims=unique(groups.map(g=>g.claim),'feature description');
  unique(inventory.claims,'capability');
  for(const name of inventory.claims) if(!claims.has(name)) throw Error('Unmapped product capability: '+name);
  if(inventory.digest && inventory.digest!==reviewedTable)
    throw Error('Review tests for changed capability or boundary before updating reviewedTable to '+inventory.digest);
  for(const g of groups) {
    if(!g.tests.length || !inventory.guides.includes(g.guide)) throw Error('Missing tests or guide for '+g.id);
  }
  for(const key of ['tests','scenarios']) {
    const selected=unique(groups.flatMap(g=>g[key]),key);
    const actual=new Set(inventory[key]);
    for(const name of actual) if(!selected.has(name)) throw Error('Unmapped '+key+': '+name);
    for(const name of selected) if(!actual.has(name)) throw Error('Missing '+key+': '+name);
  }
}

export function cleanEnvironment(home, env=process.env, platform=process.platform) {
  const result={};
  for(const name of ['PATH','SystemRoot','WINDIR','ComSpec','PATHEXT','LANG','LC_ALL','TZ','CI','PLAYWRIGHT_BROWSERS_PATH'])
    if(env[name]) result[name]=env[name];
  if(platform==='win32') {
    // PowerShell and .NET are used by the real ACL and process-birth checks.
    // Preserve the OS runtime, never inherit user profiles or PSModulePath.
    for(const name of ['OS','SystemDrive','ALLUSERSPROFILE','ProgramData','ProgramFiles',
      'ProgramFiles(x86)','ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)',
      'CommonProgramW6432','PROCESSOR_ARCHITECTURE','PROCESSOR_IDENTIFIER','PROCESSOR_LEVEL',
      'PROCESSOR_REVISION','NUMBER_OF_PROCESSORS','COMPUTERNAME','USERDOMAIN','USERNAME'])
      if(env[name]) result[name]=env[name];
    const drive=win32.parse(home).root.replace(/\\$/,'');
    if(drive) {
      result.HOMEDRIVE=drive;
      result.HOMEPATH=home.slice(drive.length);
    }
    if(result.SystemRoot && result.ProgramFiles) result.PSModulePath=[
      win32.join(result.SystemRoot,'System32','WindowsPowerShell','v1.0','Modules'),
      win32.join(result.ProgramFiles,'WindowsPowerShell','Modules')
    ].join(';');
  }
  return {...result,HOME:home,USERPROFILE:home,TMPDIR:home,TMP:home,TEMP:home,
    XDG_CONFIG_HOME:join(home,'.config'),XDG_DATA_HOME:join(home,'.local','share'),XDG_CACHE_HOME:join(home,'.cache'),
    APPDATA:join(home,'AppData','Roaming'),LOCALAPPDATA:join(home,'AppData','Local')};
}

// The Linux release job cannot execute these platform-specific branches.
// Keep an exact file + test allowlist. Any new skip or TODO requires review.
const otherPlatforms=new Map([
  ['windows-install-guard','Windows setup refuses a live bundled companion without terminating it'],
  ['antigravity-hook','Windows private files under normal or elevated creation refuse extra readers'],
  ['antigravity-local-setup','the Windows app can pair without any CLI'],
  ['antigravity-start-install','new-chat options fail before settings access outside Linux'],
  ['business-agent','Windows checks literal paths and refuses widened pairing permissions without repairing a user file'],
  ['install-antigravity-participant','unqualified hosts are refused before reading operator files'],
  ['state-security','Windows protection removes explicit ordinary-account grants before new state inherits them'],
]);

export function assess(groups, results) {
  const features=groups.map(group=>{
    const entries=[...group.tests,...group.scenarios];
    const missing=[], failed=[], exceptions=[];
    let passed=0;
    for(const key of entries) {
      const r=results[key];
      if(!r){missing.push(key);continue;}
      const allowed=process.platform==='linux' && r.skipped===1 && otherPlatforms.has(key)
        && r.skips?.length===1 && r.skips[0]===otherPlatforms.get(key);
      if(allowed) exceptions.push(key);
      if(r.success!==true || r.failed!==0 || r.todo!==0 || r.cancelled!==0 || !Number.isSafeInteger(r.passed)
        || r.passed<0 || (!r.passed && !allowed) || (r.skipped!==0 && !allowed)) failed.push(key);
      else passed+=r.passed;
    }
    const status=failed.length?'failed':missing.length?'missing':!passed?'empty':exceptions.length?'partial':'passed';
    return {...group, status, failed, missing, exceptions, passed};
  });
  return {ok:features.length>0 && features.every(f=>['passed','partial'].includes(f.status)),features};
}

export function summarize(report) {
  const rows=report.features.map(f=>{
    const attention=[...f.failed,...f.missing,...f.exceptions].join(', ')||'—';
    return '| '+[f.status, f.claim, f.passed, attention].join(' | ')+' |';
  });
  const reference = report.modified===null?' (working tree unknown)':report.modified?' with local changes':'';
  const provenance = report.head ? ['Version '+report.version+' · '+report.platform+' '+report.arch+
    ' · Node '+report.node+' · '+report.head+reference,''] : [];
  const discovery = report.results?.['feature-scale']?.discovery;
  const measurements = discovery ? ['Discovery over 10,000 synthetic chats, 40 local samples. Median '+
    discovery.p50+' ms, p95 '+discovery.p95+' ms. Excludes indexing and provider latency.', ''] : [];
  const journeys=report.results ? ['### Scripted checks','', '| Result | Script | Elapsed |','| --- | --- | ---: |',
    ...report.features.flatMap(f=>f.scenarios).sort().map(name=>{
      const result=report.results[name];
      return '| '+(result?.success?'passed':result?'failed':'missing')+' | '+name+' | '+(result?.durationMs??'—')+' ms |';
    }),'']:[];
  const skipped=Object.values(report.results??{}).flatMap(r=>r.skips??[]);
  const exclusions=skipped.length?['### Skips on this platform','',...skipped.map(x=>'- '+x),'']:[];
  return ['## Desktop feature verification', '', ...provenance,...measurements,
    'Automated checks use disposable profiles, local services and simulated provider clients. Partial rows have named platform exclusions.',
    'Live accounts, physical devices, signed distribution and human usability require separate evidence.','',
    '| Result | Capability | Passing checks | Failed, missing or platform-specific suites |',
    '| --- | --- | ---: | --- |', ...rows,'',...journeys,...exclusions].join('\n');
}

// The final assertion receipt is specific to each journey. A normal exit with
// generic stdout (including a help page or a skipped job) is insufficient.
const receipts = {
  'check-accessibility-browser':'PASS first-run keyboard and accessibility checks',
  'check-commitment-browser':'Browser → loopback HTTP → signed board: ten rows captured',
  'check-commitments-browser':'PASS · UTC dates, persisted commitments',
  'check-companion-link-browser':'Passed local address, no automatic contact',
  'check-coordinator-browser':'PASS: portfolio, program & project',
  'check-device-pairing-browser':'Passed local-only pairing, owner approval',
  'check-ecosystem':'PASS persisted limits, A2UI file',
  'check-federation-browser':'PASS · isolated Business pairing, exact scope',
  'check-journey-browser':'PASS one manual retry, one work item, linked owner decision',
  'check-product-browser':'PASS keyboard search, drawer focus',
  'check-review-handoff':'PASS real Desktop handoff, scope',
  'check-roundtrip-baseline':'PASS two matched round trips, six exact fields recovered',
  'check-setup-browser':'Passed fresh launch, install links, redetection',
  'check-usage-controls-browser':'Saved limits, pause, restart, concurrent edit, mobile width and zero provider calls passed.',
};
const mutations=['repeated-delivery','thread-wake-limit','revoked-sharing','stale-receipt','output-budget'];
export function scenarioPassed(name,run) {
  if(run.status!==0 || run.signal || run.error || !run.stdout?.trim()) return false;
  const lines=run.stdout.trim().split(/\r?\n/);
  if(name==='check-feature-mutations') {
    return lines.pop()==='Verified 5 controls and 5 exact mutation failures.' && lines.length===mutations.length
      && mutations.every((id,i)=>lines[i].startsWith('PASS '+id+' · '));
  }
  return Object.hasOwn(receipts,name) && lines.at(-1).startsWith(receipts[name]);
}

const minimumTests={
  'feature-cli':4, 'feature-grok-recovery':6, 'feature-inventory':1, 'feature-update':9,
  'feature-workspace':6, 'feature-suite':7, 'feature-delivery':5, 'feature-compatibility':15, 'feature-release':6,
  'feature-scale':3, 'feature-work-lifecycle':8, 'antigravity-queue-install':5,
};
export function verifyTotals(results,files) {
  const faults=[];
  const total=results.total;
  if(!total?.success || !total.passed) faults.push('No successful aggregate test summary');
  const fields=['passed','failed','skipped','cancelled','todo'];
  for(const key of [...files,'total']) {
    const r=results[key];
    if(!r || !fields.every(f=>Number.isSafeInteger(r[f]) && r[f]>=0) ||
        r.tests!==fields.reduce((n,f)=>n+r[f],0)) faults.push('Invalid test counts for '+key);
    if(process.platform==='linux' && r?.passed<minimumTests[key]) faults.push('Missing regression checks in '+key);
  }
  for(const field of fields) {
    if(total?.[field]!==files.reduce((n,key)=>n+(results[key]?.[field]??0),0))
      faults.push('Aggregate disagrees with file results for '+field);
  }
  return faults;
}
