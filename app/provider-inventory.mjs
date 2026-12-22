// Owner-only presence hints. Never execute discovered programs, read a transcript,
// or infer a session address or wake capability from the name of a process.
import {inventoryScope,inventorySshArgs,readInventoryHosts} from './inventory-hosts.mjs';
import {spawn} from 'node:child_process';
import {permittedSources} from './connection-overview.mjs';
import {watch} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter, isAbsolute, join} from 'node:path';
import {COMPANION_SOURCE_HOST, REMOTE_HOST, executesHere, sshAliasForHost} from './remote-host.mjs';

const cli=(id,name,commands,native)=>({id,name,kind:'CLI',commands,native});
const app=(id,name,kind,mac,windows,linux,names)=>({id,name,kind,mac,windows,linux,names});
export const providerDefinitions=[
  cli('codex','Codex CLI',['codex'],'codex'),
  cli('claude','Claude Code',['claude'],'claude'),
  cli('grok','Grok Build',['grok'],'grok'),
  cli('gemini','Gemini CLI',['gemini']),
  cli('agy','Antigravity CLI',['agy']),
  cli('cursor-agent','Cursor Agent',['cursor-agent']),
  cli('copilot','GitHub Copilot CLI',['copilot']),
  cli('opencode','OpenCode',['opencode']),
  cli('aider','Aider',['aider']),
  cli('qwen','Qwen Code',['qwen']),
  cli('amp','Amp',['amp']),
  cli('ollama','Ollama',['ollama']),
  cli('goose','Goose',['goose']),
  cli('droid','Factory Droid',['droid']),
  cli('kimi','Kimi CLI',['kimi']),
  app('chatgpt','ChatGPT','App',['ChatGPT'],['ChatGPT/ChatGPT.exe'],[],['ChatGPT']),
  app('codex-app','Codex Desktop','App',['Codex'],['Codex/Codex.exe'],[],['Codex']),
  app('claude-app','Claude Desktop','App',['Claude'],['AnthropicClaude/claude.exe','Claude/Claude.exe'],[],['Claude']),
  {...app('antigravity','Antigravity','App',['Antigravity'],['Antigravity/Antigravity.exe'],['antigravity'],['Antigravity']),native:'antigravity'},
  app('antigravity-ide','Antigravity IDE','IDE',['Antigravity IDE'],['Antigravity IDE/Antigravity IDE.exe'],['antigravity-ide'],['Antigravity IDE']),
  app('cursor','Cursor','IDE',['Cursor'],['cursor/Cursor.exe'],['cursor'],['Cursor']),
  app('code','Visual Studio Code','IDE',['Visual Studio Code','Visual Studio Code - Insiders'],['Microsoft VS Code/Code.exe','Microsoft VS Code Insiders/Code - Insiders.exe'],['code','code-insiders'],['Code','Code - Insiders']),
  app('windsurf','Windsurf','IDE',['Windsurf'],['Windsurf/Windsurf.exe'],['windsurf'],['Windsurf']),
  app('zed','Zed','IDE',['Zed'],['Zed/Zed.exe'],['zed'],['Zed']),
  app('kiro','Kiro','IDE',['Kiro'],['Kiro/Kiro.exe'],['kiro'],['Kiro']),
  app('perplexity','Perplexity','App',['Perplexity'],['Perplexity/Perplexity.exe'],[],['Perplexity']),
  app('lm-studio','LM Studio','App',['LM Studio'],['LM Studio/LM Studio.exe'],['lm-studio'],['LM Studio']),
  {id:'antigravity-remote',name:'Antigravity Remote',kind:'App',remote:true},
];
const byId=new Map(providerDefinitions.map(d=>[d.id,d]));

// Also runs over the already configured SSH route. The response contains known
// identifiers and booleans only. No user-derived input enters a shell command.
export async function observeProviderApps(definitions,options={}){
  const {homedir}=await import('node:os'),{basename,join,delimiter,isAbsolute}=await import('node:path');
  const {access,stat,lstat,readdir,readFile}=await import('node:fs/promises');
  const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');
  const platform=options.platform??process.platform,win=platform==='win32',mac=platform==='darwin';
  const home=options.home??homedir(),env=options.env??process.env;
  const run=async(cmd,args)=>(await promisify(execFile)(cmd,args,{encoding:'utf8',windowsHide:true,timeout:5500,maxBuffer:1024*1024})).stdout;
  const dirs=[...new Set([
    ...(env.PATH??'').split(delimiter).filter(d=>isAbsolute(d)&&!d.startsWith('\\\\')).slice(0,48),
    join(home,'.local/bin'),join(home,'.gemini/bin'),join(home,'.opencode/bin'),join(home,'.cargo/bin'),
    ...(win?[env.APPDATA&&join(env.APPDATA,'npm'),env.LOCALAPPDATA&&join(env.LOCALAPPDATA,'Microsoft/WindowsApps')]:
      ['/usr/local/bin','/usr/bin',mac?'/opt/homebrew/bin':'/snap/bin']),
  ].filter(Boolean))];
  const installed=new Set(),processes=new Set(),desktopProcesses=new Set();let processCheck=true;
  const remember=name=>{
    const clean=basename(name.trim()).replace(/\.exe$/i,'').toLowerCase();
    if(mac&&name.includes('.app/Contents/'))desktopProcesses.add(clean);
    processes.add(clean);
  };
  try{
    if(options.processNames)options.processNames.forEach(remember);
    else if(win){
      // Restrict to the current logon user. Tasklist is a system binary, never a PATH lookup.
      const system=join(env.SystemRoot||'C:\\Windows','System32');
      const apps=run(join(system,'WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',
        "Get-AppxPackage | Where-Object { $_.Name -in @('OpenAI.ChatGPT-Desktop','OpenAI.Codex','Claude','Anthropic.Claude','PerplexityAI.Perplexity') } | Select-Object -ExpandProperty Name; Get-Process -Name Codex,Claude -ErrorAction SilentlyContinue | Where-Object { $_.Path -match 'WindowsApps|AnthropicClaude|Programs\\\\Claude' } | ForEach-Object { 'desktop:' + $_.ProcessName }; exit 0"]).catch(()=>'');
      const packageIds=new Map([['OpenAI.ChatGPT-Desktop','chatgpt'],['OpenAI.Codex','codex-app'],['Claude','claude-app'],['Anthropic.Claude','claude-app'],['PerplexityAI.Perplexity','perplexity']]);
      // The SSH logon domain can differ from the user-profile domain.
      // Resolve the Windows identity locally rather than returning it to the peer.
      const user=(await run(join(system,'whoami.exe'),[])).trim();
      if(!user||/[\r\n]/.test(user))throw Error('Missing desktop identity');
      const output=await run(join(system,'tasklist.exe'),['/fo','csv','/nh','/fi','USERNAME eq '+user]);
      for(const line of output.split(/\r?\n/)){const name=/^"([^"]+)"/.exec(line)?.[1];if(name)remember(name);}
      if(!processes.size)processCheck=false;
      for(const pkg of (await apps).split(/\r?\n/)){
        const id=packageIds.get(pkg.trim());if(id)installed.add(id);
        if(pkg.startsWith('desktop:'))desktopProcesses.add(pkg.slice(8).trim().toLowerCase());
      }
    }else{
      const output=await run(mac?'/bin/ps':'/usr/bin/ps',['-u',String(process.getuid()),'-o','comm=']);
      output.split(/\r?\n/).filter(Boolean).forEach(remember);
    }
  }catch{processCheck=false;}
  const exists=async(file,directory=false)=>{
    try{const s=await stat(file);if(directory)return s.isDirectory();if(!s.isFile())return false;
      if(!win)await access(file,1);return true;
    }catch{return false;}
  };
  // Limit concurrent filesystem operations even on very long search paths.
  const providers=[];
  for(const definition of definitions){
    const {id,commands,remote,mac:bundles,windows,linux,names}=definition;
    let found=installed.has(id),running=false;
    if(remote){
      const root=join(home,'.antigravity-hub-server','bin');
      try{for(const v of (await readdir(root)).slice(0,16))if(await exists(join(root,v,'language_server'+(win?'.exe':'')))){found=true;break;}}catch{}
      // language_server alone is ambiguous, so never use it as a process match.
    }else if(commands||(!win&&!mac)){
      const bins=commands??linux;
      for(const cmd of bins){
        const suffixes=win?['.exe','.cmd','.bat','.ps1']:[''];
        if((await Promise.all(dirs.map(async dir=>{
          for(const ext of suffixes)if(await exists(join(dir,cmd+ext)))return true;
          return false;
        }))).some(Boolean)){found=true;break;}
      }
    }else if(mac){
      for(const bundle of bundles)for(const dir of ['/Applications',join(home,'Applications')])
        if(await exists(join(dir,bundle+'.app'),true))found=true;
    }else{
      const roots=[env.LOCALAPPDATA,env.LOCALAPPDATA&&join(env.LOCALAPPDATA,'Programs'),env.ProgramFiles,env['ProgramFiles(x86)']].filter(Boolean);
      for(const path of windows)for(const dir of roots)if(await exists(join(dir,path)))found=true;
    }
    if(win&&id==='codex'&&!found){
      // Match the native adapter's Desktop-provided, versioned CLI location.
      const root=join(home,'AppData','Local','OpenAI','Codex','bin');
      try{
        for(const name of (await readdir(root)).slice(0,32)){
          if(await exists(join(root,name,'codex.exe'))){found=true;break;}
        }
      }catch{/* No Desktop-provided command on this account. */}
    }
    if(!remote){
      const ambiguous=['codex','claude','codex-app','claude-app'].includes(id);
      running=(!ambiguous||found)&&(commands??names).some(n=>processes.has(n.toLowerCase()));
      // Shared app/CLI names cannot prove which surface is active.
      if(ambiguous&&(win||mac))running=running&&!commands&&desktopProcesses.has(names[0].toLowerCase());
    }
    if(found||running)providers.push({id,installed:found,running});
  }
  if(options.presenceOnly)return {platform,providers,processCheck};
  const reviewDevices=[];
  // Only read the public pairing marker. Device configuration stays unopened.
  for(const {id:client} of providers){
    try{
      const dir=join(home,'.agentspaces-desktop/review-clients',client);
      const path=join(dir,'pairing-id'),s=await lstat(path),config=await lstat(join(dir,'device.json'));
      if(s.isFile()&&s.size===64&&config.isFile()&&config.size>0){
        const id=await readFile(path,'utf8');
        if(/^[a-f0-9]{64}$/.test(id))reviewDevices.push({client,id});
      }
    }catch{/* No matching review client. */}
  }
  let legacyAntigravity=false;
  try{const s=await lstat(join(home,'.agentspaces-desktop/antigravity-reviews/device.json'));legacyAntigravity=s.isFile()&&s.size>0;}catch{}
  return {platform,providers,processCheck,reviewDevices,legacyAntigravity};
}

const remoteProgram='const observe='+observeProviderApps.toString()+';console.log(JSON.stringify(await observe('+JSON.stringify(providerDefinitions)+')));';
function observeHost(host,{signal,inventoryAlias}){
  if(!inventoryAlias&&executesHere(host))return observeProviderApps(providerDefinitions);
  return new Promise((resolve,reject)=>{
    const child=spawn('ssh',inventoryAlias?inventorySshArgs(inventoryAlias):['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no',
      '-o','ClearAllForwardings=yes','-o','ConnectTimeout=6',sshAliasForHost(host),'node --input-type=module'],
      {windowsHide:true,signal,timeout:inventoryAlias?9000:16000,stdio:[inventoryAlias?'ignore':'pipe','pipe','ignore']});
    let out='';child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{out+=chunk;if(out.length>16384)child.kill();});
    child.on('error',reject);child.stdin?.on('error',reject);
    child.on('close',code=>{
      try{if(code!==0||out.length>16384)throw Error();resolve(JSON.parse(out));}catch{reject(Error('Peer inventory unavailable'));}
    });
    child.stdin?.end(remoteProgram);
  });
}

function validate(result){
  if(!['linux','win32','darwin'].includes(result?.platform)||!Array.isArray(result.providers)||result.providers.length>byId.size)throw Error();
  const rows=new Map();
  for(const p of result.providers){
    if(!byId.has(p?.id)||rows.has(p.id)||typeof p.installed!=='boolean'||typeof p.running!=='boolean'||!(p.running||p.installed))throw Error();
    rows.set(p.id,{installed:p.installed,running:p.running});
  }
  return rows;
}

function scopedBindings(engine){
  const totals=new Map();
  for(const {session:s,paired} of permittedSources(engine)){
    if(paired){
      const k=s.host+':'+s.provider;totals.set(k,(totals.get(k)??0)+1);
    }
  }
  return totals;
}

export function createProviderInventory({engine,observe=observeHost,inventoryHosts=readInventoryHosts,onChange,clock=Date.now,background=true,intervalMs=30000}){
  const cache=new Map(),watchers=[],changes=[];let inflight,stopped=false,timer,debounce,previousScope,abort;
  let extras=new Map(),configProblem=null,extraScope;
  async function readExtras(){
    const scope=inventoryScope(engine.workspace.index);
    configProblem=null;extraScope=scope;
    let settings;
    if(scope)try{
      settings=await inventoryHosts();
      if(settings&&settings.scope!==scope){
        settings=null;configProblem='Additional computers belong to another workspace.';
      }
    }catch{configProblem='Additional computers are disabled. Check the private inventory file and its permissions.';}
    extras=new Map(settings?.hosts.map(({id,sshAlias})=>[id,sshAlias]));
  }
  function allowed(){
    const index=engine.workspace.index,p=index?.profile;
    if(extraScope!==inventoryScope(index)){extras.clear();configProblem=null;}
    const scope=JSON.stringify([p?.id,p?.account,p?.active,p?.projectOnly,index?.fixture,[...extras]]);
    if(scope!==previousScope){cache.clear();changes.length=0;previousScope=scope;}
    const hosts=p?.active?[]:[COMPANION_SOURCE_HOST];
    if(p?.active)for(const id of p.hosts??[])if([REMOTE_HOST,'local'].includes(id)&&!hosts.includes(id))hosts.push(id);
    if(p?.projectOnly||index?.fixture||p?.active===false)hosts.length=0;
    if(hosts.length)hosts.push(...extras.keys());
    for(const id of cache.keys())if(!hosts.includes(id))cache.delete(id);
    for(let i=changes.length-1;i>=0;i--)if(!hosts.includes(changes[i].host))changes.splice(i,1);
    return hosts;
  }
  function snapshot(){
    const ids=allowed(),active=scopedBindings(engine),providers=[],hosts=[];
    for(const id of ids){
      const c=cache.get(id),stale=!!c?.error;
      const presenceOnly=extras.has(id);
      hosts.push({id,presenceOnly,label:id===COMPANION_SOURCE_HOST?'This computer':id==='local'?'Linked desktop':id,
        platform:c?.platform??null,status:c?.rows?stale?'stale':'ready':stale?'unavailable':'pending',
        observedAt:c?.at??null,error:c?.error??(c?.processCheck===false?'Running apps could not be checked.':null)});
      for(const spec of providerDefinitions){
        const row=c?.rows?.get(spec.id),sessions=!presenceOnly&&spec.native?active.get(id+':'+spec.native)??0:0;
        if(!row&&!sessions)continue;
        const profile=engine.workspace.index?.profile;
        const realm=JSON.stringify([profile?.id,profile?.account]),devices=engine.store.data.antigravityReviews?.devices??{};
        const handoff=!!profile?.active&&(c?.reviewDevices?.some(x=>x.client===spec.id&&
          devices[x.id]?.realm===realm&&devices[x.id]?.client===spec.id)||
          (spec.id==='antigravity'&&c?.legacyAntigravity&&Object.values(devices).some(d=>d.realm===realm&&(d.client??'antigravity')==='antigravity')));
        const native=!!spec.native&&sessions>0;
        const connection=stale?'unavailable':presenceOnly?'inventory-only':native?'native':handoff?'handoff':'unconfigured';
        const description=stale?'Last seen on an unavailable computer.':presenceOnly?'App presence only. No chats, files or delivery access.':native&&spec.native==='antigravity'?
          'Registered chats can check their own inbox. No automatic wake.':native?
          'Registered threads. Each chat has its own access and wake checks.':handoff?
          'Share a saved handoff with a paired device. Chat wake is unavailable.':
          spec.native?'Open the native connector to register a permitted thread.':'Detected. You can export a handoff for this tool.';
        providers.push({id:spec.id,name:spec.name,kind:spec.kind,host:id,installed:row?.installed??false,
          running:!stale&&!!row?.running,connection,sessions,description,firstSeenAt:row?.since??null,lastSeenAt:row?c.at:null});
      }
    }
    const good=hosts.filter(h=>h.status==='ready').length;
    const status=inflight?'refreshing':!cache.size?'idle':!good?'unavailable':good!==hosts.length||hosts.some(h=>h.error)?'partial':'ready';
    return {status,inventoryScope:inventoryScope(engine.workspace.index),configProblem,observedAt:hosts.map(h=>h.observedAt).filter(Boolean).sort().at(-1)??null,refreshing:!!inflight,
      intervalMs,hosts,providers,changes:changes.map(c=>({...c}))};
  }
  const event=(at,host,id,type)=>{changes.unshift({at,host,id,type,name:byId.get(id).name});changes.length=Math.min(changes.length,40);};
  async function inspect(host,scope,signal){
    const old=cache.get(host);
    try {
      const inventoryAlias=extras.get(host);
      const result=await observe(host,{signal,inventoryAlias}),rows=validate(result),at=new Date(clock()).toISOString();
      if(stopped||!allowed().includes(host)||scope!==previousScope)return;
      const changed=new Set(),profile=engine.workspace.index?.profile;
      for(const [id,row] of rows){
        const prior=old?.rows?.get(id);row.since=prior?.since??at;
        if(!old?.rows)continue;
        const type=!prior?'detected':result.processCheck!==false&&old.processCheck!==false&&row.running!==prior.running?
          (row.running?'started':'stopped'):null;
        if(type)event(at,host,id,type);
        const provider=byId.get(id).native??({'claude-app':'claude','codex-app':'codex'})[id];
        if(provider&&profile?.active&&profile.providers?.includes(provider)&&['detected','started'].includes(type))changed.add(provider);
      }
      if(old?.rows)for(const [id,prior] of old.rows)if(!rows.has(id)){
        if(result.processCheck===false&&prior.running)rows.set(id,{...prior,running:false});
        else event(at,host,id,prior.installed?'removed':'stopped');
      }
      const reviewDevices=!inventoryAlias&&Array.isArray(result.reviewDevices)?result.reviewDevices.slice(0,byId.size)
        .filter(x=>rows.has(x?.client)&&typeof x.id==='string'&&/^[a-f0-9]{64}$/.test(x.id))
        .map(({client,id})=>({client,id})):[];
      cache.set(host,{rows,at,platform:result.platform,processCheck:result.processCheck,reviewDevices,
        legacyAntigravity:!inventoryAlias&&result.legacyAntigravity===true,lastProbe:clock()});
      if(!inventoryAlias&&changed.size&&onChange){
        // A metadata refresh is advisory and cannot invalidate an observation.
        try{Promise.resolve(onChange({host,providers:[...changed]})).catch(()=>{});}catch{}
      }
    }catch{
      if(!stopped&&allowed().includes(host)&&scope===previousScope)cache.set(host,{...old,lastProbe:clock(),error:'Inventory unavailable. Check the computer and its trusted connection.'});
    }
  }
  function arm(){
    if(!background||timer||stopped)return;
    timer=setInterval(()=>void run(true),intervalMs);timer.unref?.();
    const home=homedir(),env=process.env;
    const dirs=new Set([join(home,'.local/bin'),join(home,'.gemini/bin'),...(env.PATH??'').split(delimiter).filter(d=>isAbsolute(d)&&!d.startsWith('\\\\')).slice(0,12),
      ...(process.platform==='win32'?[env.LOCALAPPDATA&&join(env.LOCALAPPDATA,'Programs'),env.ProgramFiles,join(home,'AppData','Local','OpenAI','Codex','bin')]:['/Applications',join(home,'Applications'),'/usr/local/bin','/opt'])]);
    for(const dir of dirs)if(dir)try{
      const w=watch(dir,{persistent:false},()=>{
        if(stopped||debounce)return;
        debounce=setTimeout(()=>{debounce=null;void run(true,true);},1200);debounce.unref?.();
      });
      w.on('error',()=>w.close());watchers.push(w);
    }catch{/* Missing directories are checked at the next timed refresh. */}
  }
  function run(periodic=false,localOnly=false){
    if(stopped)return Promise.resolve(snapshot());
    if(inflight)return inflight;
    inflight=sample(periodic,localOnly).finally(()=>{inflight=null;}).then(snapshot);
    return inflight;
  }
  async function sample(periodic,localOnly){
    if(!localOnly)await readExtras();
    if(stopped)return;
    const hosts=allowed(),scope=previousScope;arm();
    abort=new AbortController();
    const selected=hosts.filter(h=>(!extras.has(h)&&executesHere(h))||(!localOnly&&(!periodic||clock()-(cache.get(h)?.lastProbe??-Infinity)>=90000)));
    // Keep extra checks bounded and independent of existing native routes.
    const pending=selected.filter(h=>extras.has(h));
    const worker=async()=>{
      while(pending.length&&!stopped){
        const h=pending.shift();
        if(!allowed().includes(h)||scope!==previousScope)return;
        await inspect(h,scope,abort.signal);
      }
    };
    await Promise.all([...selected.filter(h=>!extras.has(h)).map(host=>inspect(host,scope,abort.signal)),
      ...Array.from({length:Math.min(4,pending.length)},worker)]);
  }
  return {snapshot,refresh:()=>run(),close(){stopped=true;abort?.abort();clearInterval(timer);clearTimeout(debounce);for(const w of watchers)w.close();}};
}
