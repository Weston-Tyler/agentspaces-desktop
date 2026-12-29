// Isolate before the first application import. Some adapters read settings
// during module initialization, before an individual fixture can redirect HOME.
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {cleanEnvironment,root} from './feature-suite.mjs';

const args=process.argv.slice(2);
const coverage=args[0]==='--coverage';
if(coverage) args.shift();
const home=mkdtempSync(join(tmpdir(),'as-t-'));
try {
  const env=cleanEnvironment(home);
  if(process.platform==='win32') {
    for(const path of [env.APPDATA,env.LOCALAPPDATA]) mkdirSync(path,{recursive:true});
    // One real protected directory before starting hundreds of dependent tests.
    // Report a broken PowerShell environment immediately without weakening ACLs.
    const probe=spawnSync(process.execPath,['--input-type=module','-e',
      "import {protectStateDirectory} from './app/state-security.mjs';"+
      "protectStateDirectory(process.env.HOME+'/acl-probe');"],
      {cwd:root,env,stdio:'inherit',timeout:25_000});
    if(probe.error) throw probe.error;
    if(probe.status!==0) throw Error('Windows fixture profile failed its private-directory ACL check');
  }
  const run=spawnSync(process.execPath,[
    '--test','--test-reporter=tap','--test-concurrency=4','--test-timeout=120000',
    ...(coverage?['--experimental-test-coverage','--test-coverage-include=app/*.mjs']:[]),
    ...args,'test/*.test.mjs',
  ],{cwd:root,env,stdio:'inherit'});
  if(run.error) throw run.error;
  process.exitCode=run.status??1;
} finally {
  rmSync(home,{recursive:true,force:true,maxRetries:5});
}
