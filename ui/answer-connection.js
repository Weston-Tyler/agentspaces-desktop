// Probe only hosts selected by the owner. An absent SSH configuration must not
// delay a fresh local installation or receive an implicit connection attempt.
export async function findNativeAnswerService({ api, hosts = ['local'], preferredHost, ensureActive = () => {} }) {
  const selected = new Set(Array.isArray(hosts) ? hosts : ['local']);
  const ordered = [...selected].filter(host => typeof host === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(host));
  if (ordered.includes('local')) ordered.unshift(...ordered.splice(ordered.indexOf('local'), 1));
  if (ordered.includes(preferredHost)) ordered.unshift(...ordered.splice(ordered.indexOf(preferredHost), 1));
  for (const host of ordered) {
    ensureActive();
    let providers;
    try { providers = await api('ask/providers', { host }); } catch { continue; }
    ensureActive();
    if (providers.some(provider => provider.provider === 'codex' && provider.available === true)) return { provider: 'codex', host };
  }
  throw new Error('Set up and sign in to Codex under Native chat to use this Codex connection.');
}

// The interactive composer names a single destination before probing or sending.
export async function checkAnswerRoute({api,hosts,host,provider,ensureActive=()=>{}}) {
  const direct=externalApi(provider);
  if(direct ? host!=='companion' : (!hosts.includes(host) || !['codex','claude'].includes(provider))) throw Error('Choose a selected computer and supported answering service.');
  ensureActive();
  const providers=await api('ask/providers',direct?{host,provider}:{host});
  ensureActive();
  const route=providers.find(row=>row.provider===provider);
  if(!route?.available) throw Error(provider+' on '+host+' is unavailable ('+(route?.reason??'unknown')+'). Check the connection or select another route.');
  return direct?{provider,host,model:route.model}:{provider,host};
}

export const directApiChoices = [['openai-api','OpenAI API · own key'],['anthropic-api','Anthropic API · own key']];
export const externalApi = value => directApiChoices.some(([id])=>id===value);
export const apiDisclosure = include => 'The companion sends your question'+(include?' and permitted work excerpts':' only')+
  ' directly to this provider. Its data policy and API charges apply. Token limits do not cap the price.';
