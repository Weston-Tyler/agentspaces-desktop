import {roleBriefs} from "./coordinator-tools.js";
// Export plain text only. Identifiers are evidence references, never grants or instructions.
export function portableBrief(b){
  const lines=['AgentSpaces · '+b.level+' handoff', 'As of '+new Date(b.observedAt).toISOString(), 'Objective · '+(b.objective||'Unspecified'),roleBriefs[b.role]??'',b.authority,
    b.partial?'Coverage is partial. Additional records may exist.':'Current visible board window.', '', 'Work'];
  for(const w of b.work){lines.push(w.title+' ['+w.id+']',w.repository+' · '+w.status+' · '+w.open+' unresolved');
    if(w.latest)lines.push('Source report · '+w.latest.summary+' ['+w.latest.id+'] '+w.latest.hash);}
  lines.push('','Open decisions');for(const g of b.decisions)for(const r of g.requests)lines.push(g.title+' ['+r.id+'] '+r.hash);
  lines.push('','Report references');for(const r of b.reports)lines.push(r.name+' ['+r.id+'] SHA-256 '+r.digest);
  return lines.join('\n')+'\n';
}
