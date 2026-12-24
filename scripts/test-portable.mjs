// Isolate before the first application import. Some adapters read settings
// during module initialization, before an individual fixture can redirect HOME.
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {cleanEnvironment,root} from './feature-suite.mjs';

const args=process.argv.slice(2);
const coverage=args[0]==='--coverage';
if(coverage) args.shift();
const home=mkdtempSync(join(tmpdir(),'as-t-'));
try {
  const run=spawnSync(process.execPath,[
    '--test','--test-concurrency=4','--test-timeout=120000',
    ...(coverage?['--experimental-test-coverage','--test-coverage-include=app/*.mjs']:[]),
    ...args,'test/*.test.mjs',
  ],{cwd:root,env:cleanEnvironment(home),stdio:'inherit'});
  if(run.error) throw run.error;
  process.exitCode=run.status??1;
} finally {
  rmSync(home,{recursive:true,force:true,maxRetries:5});
}
