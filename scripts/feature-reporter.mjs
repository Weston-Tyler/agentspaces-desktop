import {basename} from 'node:path';

// Consume Node's structured results. Never infer success from a log substring
// or save child stdout, message bodies, environment variables or raw failures.
export default async function* report(events) {
  const skips=new Map();
  let discovery;
  for await(const {type,data} of events) {
    const key=data.file && basename(data.file,'.test.mjs');
    if(type==='test:diagnostic' && key==='feature-scale') {
      const match=/^discovery-ms (\d+\.\d+) (\d+\.\d+)$/.exec(data.message);
      if(match) discovery={p50:Number(match[1]),p95:Number(match[2])};
    }
    if(type==='test:pass' && data.skip) {
      if(!skips.has(key)) skips.set(key,[]);
      skips.get(key).push(data.name);
    }
    if(type==='test:fail') {
      console.error('Failed:',key,'line',data.line,data.name);
      console.error(data.details.error?.cause?.code ?? data.details.error?.code ?? 'test failure');
    }
    if(type==='test:summary') {
      yield JSON.stringify({key:key??'total',success:data.success,...data.counts,
        discovery:key==='feature-scale'?discovery:undefined,
        durationMs:Math.round(data.duration_ms),skips:skips.get(key)??[]})+'\n';
    }
  }
}
