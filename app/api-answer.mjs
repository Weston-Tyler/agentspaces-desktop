import { homedir } from 'node:os';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { answerPrompt } from './agent-evidence.mjs';

const endpoints = {
  'openai-api': 'https://api.openai.com/v1/responses',
  'anthropic-api': 'https://api.anthropic.com/v1/messages',
};
export const isDirectApi = provider => typeof provider === 'string' && Object.hasOwn(endpoints, provider);
const fail = (message, uncertainOutcome = false) => Object.assign(Error(message), {uncertainOutcome});
const validModel = model => typeof model === 'string' && !/^(?:sk-|REPLACE_WITH_)/i.test(model) && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/.test(model);

// Read on explicit selection only. Secrets never pass through an MCP result,
// browser form, native CLI, subprocess environment, or an Ask receipt.
async function configuration(provider, home) {
  if (!isDirectApi(provider)) throw fail('Unknown API provider');
  const root=join(home,'.agentspaces-desktop'), dir=join(root,'ask'), file=join(dir,provider+'.json');
  try {
    for (const path of [root,dir]) {
      const stat=await lstat(path);
      if (!stat.isDirectory() || (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o022)))) throw Error();
    }
    const stat=await lstat(file);
    if (!stat.isFile() || stat.nlink!==1 || stat.size>4096 ||
        (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw Error();
    const handle=await open(file,'r');
    try {
      const actual=await handle.stat();
      if (actual.ino!==stat.ino || actual.dev!==stat.dev || actual.size>4096 || actual.mode!==stat.mode || actual.uid!==stat.uid) throw Error();
      const settings=JSON.parse(await handle.readFile('utf8'));
      if (Object.keys(settings).some(k=>!['apiKey','model'].includes(k)) || !validModel(settings.model) ||
          typeof settings.apiKey!=='string' || settings.apiKey.startsWith('REPLACE_WITH_') || !/^[!-~]{12,2048}$/.test(settings.apiKey) || settings.model.includes(settings.apiKey)) throw Error();
      return settings;
    } finally { await handle.close(); }
  } catch {
    throw fail('Set a model and API key in the companion’s private .agentspaces-desktop/ask/'+provider+'.json file. Keep this file readable only by your account.');
  }
}

export async function directApiStatus(provider,home=homedir()) {
  const base={provider,host:'companion',authentication:'Private key configured. Billing and model access are checked by the provider on send.'};
  try {
    const {model}=await configuration(provider,home);
    return {...base,available:true,model};
  } catch(error) { return {provider,host:'companion',available:false,reason:error.message}; }
}

export function requireApiConsent(provider, consent, hasWork) {
  if (!isDirectApi(provider) || consent?.provider !== provider || consent.billing !== true || !validModel(consent.model))
    throw fail('Confirm API billing for this provider and model before sending.');
  if (hasWork && consent.shareWork !== true) throw fail('Allow sending the selected work excerpts to this API first.');
  return consent.model;
}

async function readResponse(response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error();
  }
  let length=0;
  const chunks=[];
  for await (const chunk of response.body) {
    length+=chunk.byteLength;
    if (length>1024*1024) throw Error();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export class DirectApiAnswer {
  constructor({provider,host,apiConsent,home=homedir(),fetchImpl=fetch}) {
    if (!isDirectApi(provider)||host!=='companion') throw fail('Direct API requests run only on the companion.');
    Object.assign(this,{provider,home,fetchImpl,apiConsent});
  }
  async answer({question,context,budget,signal,beforeDispatch}) {
    const provider=this.provider, model=requireApiConsent(provider,this.apiConsent,context.length>0);
    const config=await configuration(provider,this.home);
    if (config.model!==model) throw fail('The configured model changed. Review the connection before sending.');
    const prompt=answerPrompt(question,context,budget.maxOutputTokens);
    if (prompt.length>budget.inputChars) throw fail('The request exceeds the selected input limit.');
    const openai=provider==='openai-api';
    const headers={'content-type':'application/json',...(openai
      ? {authorization:'Bearer '+config.apiKey}
      : {'x-api-key':config.apiKey,'anthropic-version':'2023-06-01'})};
    const body=openai
      ? {model,input:prompt,store:false,max_output_tokens:budget.maxOutputTokens,tools:[],tool_choice:'none'}
      : {model,messages:[{role:'user',content:prompt}],max_tokens:budget.maxOutputTokens};
    await beforeDispatch();
    if (signal?.aborted) throw fail('Question cancelled before API dispatch.');
    const timeout=AbortSignal.timeout(budget.timeoutMs);
    try {
      const response=await this.fetchImpl(endpoints[provider],{
        method:'POST',body:JSON.stringify(body),headers,redirect:'error',
        signal:signal?AbortSignal.any([timeout,signal]):timeout,
      });
      const value=await readResponse(response);
      let blocks;
      if (openai) {
        if (value.status!=='completed'||!Array.isArray(value.output)||
            value.output.some(item=>item.type!=='reasoning' && (item.type!=='message'||item.role!=='assistant'))) throw Error();
        blocks=value.output.filter(item=>item.type==='message').flatMap(item=>item.content);
      } else {
        if (value.role!=='assistant'||value.stop_reason!=='end_turn') throw Error();
        blocks=value.content;
      }
      if (!Array.isArray(blocks)||blocks.some(block=>block.type!==(openai?'output_text':'text')||typeof block.text!=='string')) throw Error();
      const text=blocks.map(block=>block.text).join('\n').trim();
      if (!text||text.length>budget.outputChars||text.includes(config.apiKey)) throw Error();
      const {input_tokens:inputTokens,output_tokens:outputTokens}=value.usage??{};
      const known=[inputTokens,outputTokens].every(n=>Number.isSafeInteger(n)&&n>=0);
      return {text,model,executionKind:'direct-api',usage:known?{known,inputTokens,outputTokens,totalTokens:inputTokens+outputTokens}:{known}};
    } catch {
      // Do not expose remote error bodies or retry an uncertain paid operation.
      throw fail('The API did not return a complete text answer. Check provider access, limits and billing before trying again.',true);
    }
  }
}
