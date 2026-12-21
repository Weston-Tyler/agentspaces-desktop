// Owner-invoked, bounded maintenance of a derived index. No provider credentials,
// model calls, native resumes, scheduled wakes or task authority are involved.
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
const args=process.argv.slice(2),options={};
if(args.includes('--help')){console.log('node scripts/recover-history.mjs --state PRIVATE_STATE [--host HOST] [--max-pages 100] [--minutes 10]');process.exit(0);}
for(let i=0;i<args.length;i+=2){if(!['--state','--host','--max-pages','--minutes'].includes(args[i])||!args[i+1]||options[args[i]]!==undefined)throw Error('Invalid recovery option; use --help');options[args[i]]=args[i+1];}
if(!options['--state'])throw Error('Explicit private state directory required');
const root=resolve(options['--state']),maxPages=Number(options['--max-pages']??100),minutes=Number(options['--minutes']??10);
if(!Number.isInteger(maxPages)||maxPages<1||maxPages>10000||!Number.isFinite(minutes)||minutes<1||minutes>60)throw Error('Invalid recovery budget');
const started=Date.now(),deadline=started+minutes*60000;let pages=0;
while(pages<maxPages&&Date.now()<deadline){
 const runtime=JSON.parse(readFileSync(join(root,'runtime.json'),'utf8')),address=new URL(runtime.address);
 if(address.protocol!=='http:'||address.hostname!=='127.0.0.1')throw Error('Owner runner requires literal loopback companion');
 const response=await fetch(new URL('/api/history/batch',address),{method:'POST',headers:{Authorization:'Bearer '+runtime.admin,'Content-Type':'application/json'},body:JSON.stringify({deliveryId:'recovery-'+randomUUID(),limit:1,olderThanDays:1,...(options['--host']?{host:options['--host']}:{})}),signal:AbortSignal.timeout(45000)});
 if(!response.ok){console.error(JSON.stringify({stopped:true,httpStatus:response.status,pages,reason:'No automatic replay; persisted checkpoints survive. Re-run the owner command after checking service health.'}));process.exitCode=1;break;}
 const result=await response.json();pages+=result.processed;
 console.log(JSON.stringify({pages,elapsedSeconds:Math.round((Date.now()-started)/1000),status:result.status}));
 if(!result.selected)break;
}
console.log(JSON.stringify({stopped:true,pages,budgetMinutes:minutes,modelCalls:0,nativeTurnsStarted:0}));
