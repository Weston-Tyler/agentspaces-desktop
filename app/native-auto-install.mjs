import { REMOTE_HOST, SSH_ALIAS, executesHere, sshAliasForHost } from "./remote-host.mjs";
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync, unlinkSync, renameSync, lstatSync, realpathSync, chmodSync, statSync, accessSync, constants } from 'node:fs';
import { join, dirname, resolve, isAbsolute, relative, sep } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const marker = 'agentspaces-automatic-native-v1';
const digest = value => createHash('sha256').update(value).digest('hex');

function noLinks(path) {
  for (let p = resolve(path); ; p = dirname(p)) {
    if (existsSync(p) && lstatSync(p).isSymbolicLink()) throw new Error('Automatic setup refuses linked paths');
    if (dirname(p) === p) break;
  }
}
function savePrivate(path, text) {
  noLinks(path); mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Do not churn the shared pointer or watched modules on a retry. On
  // Windows, a live reader can also hold a transient lock during replacement.
  const old=lstatSync(path,{throwIfNoEntry:false});
  if(old?.isFile() && old.nlink===1 && old.size===Buffer.byteLength(text) &&
     (process.platform==='win32'||(old.uid===process.getuid() && (old.mode&0o777)===0o600)) &&
     readFileSync(path).equals(Buffer.from(text)))return;
  const temp=path+'.'+randomUUID()+'.tmp';
  writeFileSync(temp,text,{flag:'wx',mode:0o600});
  try {
    for(let attempt=0;;attempt++){
      try{renameSync(temp,path);break;}
      catch(error){
        if(process.platform!=='win32'||attempt>=4||!['EBUSY','EPERM','EACCES'].includes(error.code))throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,8<<attempt);
        noLinks(path);
      }
    }
  }catch(error){try{unlinkSync(temp);}catch{}throw error;}
  if (process.platform !== 'win32') chmodSync(path, 0o600);
}
function privateBackup(path) {
  if (existsSync(path)) savePrivate(path + '.agentspaces-' + randomUUID() + '.backup', readFileSync(path));
}
function executable(name) {
  const output = process.platform === 'win32'
    ? execFileSync('where.exe', [name], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
    : execFileSync('sh', ['-c', 'command -v "$1"', 'agentspaces', name], { encoding: 'utf8', timeout: 5000 });
  const candidates = output.trim().split(/\r?\n/);
  const path = candidates.find(candidate => /\.exe$/i.test(candidate)) ?? candidates.find(candidate => /\.cmd$/i.test(candidate)) ?? candidates[0];
  if (!path || !existsSync(path)) throw new Error('Native executable unavailable');
  return realpathSync.native(path);
}
// Background SSH environments may still resolve the old npm installation.
// Prefer Claude's standard per-user native launcher and retain its stable path
// so a native upgrade does not strand lifecycle registration on the old binary.
function claudeLauncher(home) {
  const path = join(home, '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  try {
    if (!statSync(path).isFile()) return undefined;
    accessSync(path, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    return path;
  } catch { return undefined; }
}
function cli(binary, args, { acceptedFailure = false, timeout = 15000, cwd } = {}) {
  // Token values never appear in arguments. Native diagnostics stay private.
  return new Promise((yes, no) => execFile(binary, args, { encoding: 'utf8', timeout, cwd, windowsHide: true, maxBuffer: 1048576 }, (error, stdout) => {
    if (!error) yes(stdout); else if (acceptedFailure) yes(null); else no(new Error('Native registration command unavailable'));
  }));
}
export function mergeClaudeHooks(settings, command, { previousCommand, inboxCommand, previousInboxCommand } = {}) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) || settings.hooks && (typeof settings.hooks !== 'object' || Array.isArray(settings.hooks))) throw new Error('Existing native hook settings are invalid');
  const result = structuredClone(settings); result.hooks ??= {};
  for (const event of ['SessionStart', 'UserPromptSubmit', 'SessionEnd']) {
    let existing = result.hooks[event] ?? [];
    if (!Array.isArray(existing)) throw new Error('Existing native hook settings are invalid');
    if (previousCommand && previousCommand !== command) existing = existing.map(group => ({ ...group, hooks: group.hooks?.filter(hook => hook.command !== previousCommand) })).filter(group => !Array.isArray(group.hooks) || group.hooks.length);
    result.hooks[event] = existing;
    if (!existing.some(group => group.hooks?.some(hook => hook.type === 'command' && hook.command === command))) result.hooks[event] = [...existing, { hooks: [{ type: 'command', command, timeout: 15 }] }];
  }
  if (inboxCommand || previousInboxCommand) {
    const existing = result.hooks.Stop ?? [];
    if (!Array.isArray(existing)) throw new Error('Existing native hook settings are invalid');
    result.hooks.Stop = existing.map(group => ({ ...group, hooks: group.hooks?.filter(hook => hook.command !== previousInboxCommand && hook.command !== inboxCommand) })).filter(group => !Array.isArray(group.hooks) || group.hooks.length);
    if (inboxCommand) result.hooks.Stop.push({ hooks: [{ type: 'command', command: inboxCommand, asyncRewake: true, timeout: 28800 }] });
  }
  return result;
}
// The installed worker and this module share the same resources directory.
// Source checkouts and the serialized SSH installer retain their own setup.
function packagedWorker(binary) {
  const worker = new URL('../../runtime/' + (process.platform === 'win32' ? 'node.exe' : 'node'), import.meta.url);
  return isAbsolute(binary) && relative(fileURLToPath(worker), binary) === '';
}

// The private helpers run outside the application. Pin just their external
// imports to the shipped files before hashing the payload. A pre-existing npm
// tree under the user's home must not change what a packaged helper loads.
function bundledSources(sources, dependencies) {
  const modules = realpathSync.native(fileURLToPath(new URL('../node_modules/', import.meta.url)));
  for (const [name, version] of Object.entries(dependencies)) {
    const pkg = JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf8'));
    if (pkg.name !== name || pkg.version !== version) throw new Error('Bundled native dependency version mismatch');
  }
  const imports = new Map();
  const pin = (line, prefix, _quote, specifier) => {
    if (specifier.startsWith('node:') || specifier.startsWith('./')) return line;
    const pkg = Object.keys(dependencies).find(name => specifier === name || specifier.startsWith(name + '/'));
    if (!pkg) throw new Error('Undeclared bundled native dependency');
    const url = import.meta.resolve(specifier);
    const path = relative(join(modules, pkg), realpathSync.native(fileURLToPath(url)));
    if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep))
      throw new Error('Bundled native dependency outside the application');
    imports.set(specifier, url);
    return prefix + JSON.stringify(url);
  };
  const bound = Object.fromEntries(Object.entries(sources).map(([key, value]) =>
    [key, value?.replace(/^(import[^;\n]*?\sfrom\s+)(['"])([^'"\n]+)\2/gm, pin)]));
  return { bound, imports: [...imports.values()] };
}
export function ensureAutomaticRuntime(base) {
  noLinks(base);
  const owner = join(base, 'OWNER');
  if (existsSync(base)) {
    const stat = lstatSync(owner,{throwIfNoEntry:false});
    if (!stat?.isFile() || stat.nlink !== 1 || stat.size !== marker.length || readFileSync(owner,'utf8') !== marker)
      throw new Error('Unmanaged automatic runtime');
  }
  mkdirSync(base, { recursive: true, mode: 0o700 }); savePrivate(join(base, 'OWNER'), marker);
  if (process.platform === 'win32') {
    const sid = execFileSync('powershell.exe', ['-NoProfile', '-Command', '[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value'], { encoding: 'utf8', windowsHide: true }).trim();
    if (!/^S-\d+(?:-\d+)+$/.test(sid)) throw new Error('Private native runtime owner unavailable');
    execFileSync('icacls.exe', [base, '/inheritance:r', '/grant:r', '*' + sid + ':(OI)(CI)F'], { windowsHide: true, stdio: 'pipe' });
  } else chmodSync(base, 0o700);
}

function deviceExists(provider,home=homedir()) {
  const path=join(home,'.agentspaces-desktop-native','automatic',provider,'device.json');
  try {
    noLinks(path);
    return !!lstatSync(path,{throwIfNoEntry:false});
  }catch{return true;}
}

export async function installOnCurrentHost(options={}) {
  if(!options.firstPairing)return installRuntime(options,savePrivate);
  const provider=options.config?.provider;
  if(!['codex','claude'].includes(provider)||deviceExists(provider,options.home))
    throw Error('Native device already exists or cannot be inspected');
  let created;
  try{
    return await installRuntime(options,(path,text)=>{
      options.checkScope?.();
      noLinks(path);
      mkdirSync(dirname(path),{recursive:true,mode:0o700});
      writeFileSync(path,text,{flag:'wx',mode:0o600});
      created={path,text};
    });
  }catch(error){
    // A fresh failure may be retried. Never remove another installer's bytes.
    if(created)try{
      const {path,text}=created;
      noLinks(path);
      const stat=lstatSync(path);
      if(stat.isFile()&&stat.nlink===1&&stat.size===Buffer.byteLength(text)&&readFileSync(path,'utf8')===text)unlinkSync(path);
    }catch{ /* Leave an uncertain device alone. */ }
    throw error;
  }
}

async function installRuntime({ config, sources, versions, home = homedir(), nodeBinary = process.env.AGENTSPACES_NODE_BINARY ?? (process.versions.electron ? executable('node') : process.execPath), runCLI = cli, resolveExecutable = executable, installDependencies = true, bundled = packagedWorker(nodeBinary) }, saveDevice) {
  if (config?.schemaVersion !== 1 || !['codex', 'claude'].includes(config.provider) || !/^[a-f0-9]{64}$/.test(config.token ?? '') || !sources?.bootstrap || !sources?.hook || !sources?.channel || sources.entry !== undefined && (typeof sources.entry !== 'string' || !sources.entry.length || sources.entry.length > 1048576) || sources.inbox !== undefined && (typeof sources.inbox !== 'string' || !sources.inbox.length || sources.inbox.length > 1048576)) throw new Error('Invalid automatic installation payload');
  if (!versions || ['mcp', 'zod', 'claude','ws'].some(key => {
    const value = versions[key];
    return typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(value) || value.includes('-') && value.slice(value.indexOf('-') + 1).split('.').some(part => /^\d+$/.test(part) && part.length > 1 && part.startsWith('0'));
  })) throw new Error('Exact managed dependency versions payload required');
  const manifest = { private: true, type: 'module', dependencies: { '@modelcontextprotocol/sdk': versions.mcp, zod: versions.zod, '@anthropic-ai/claude-agent-sdk': versions.claude,ws:versions.ws } };
  if (installDependencies && bundled) {
    const pinned = bundledSources(sources, manifest.dependencies);
    const probe = pinned.imports.map(url => 'await import(' + JSON.stringify(url) + ');').join('');
    await runCLI(nodeBinary, ['--input-type=module', '-e', probe], { timeout: 10000 });
    sources = pinned.bound;
  }
  const base = join(home, '.agentspaces-desktop-native', 'automatic'); noLinks(base);
  const settingsPath = join(home, '.claude', 'settings.json'); let settings = {};
  if (config.provider === 'claude') {
    noLinks(settingsPath);
    if (existsSync(settingsPath)) { try { settings = JSON.parse(readFileSync(settingsPath, 'utf8')); } catch { throw new Error('Existing native settings are invalid'); } }
    mergeClaudeHooks(settings, 'preflight-only', { inboxCommand: sources.inbox ? 'preflight-inbox' : undefined });
  }
  ensureAutomaticRuntime(base);
  const bootstrapSource = sources.entry ? '// Managed implementation v1\n' + sources.bootstrap : sources.bootstrap;
  const runtime = join(base, 'runtime-' + digest(bootstrapSource + sources.hook + sources.channel + (sources.inbox ?? ''))); noLinks(runtime); mkdirSync(runtime, { recursive: true, mode: 0o700 });
  savePrivate(join(runtime, 'native-bootstrap-mcp.mjs'), bootstrapSource); savePrivate(join(runtime, 'native-session-hook.mjs'), sources.hook);savePrivate(join(runtime,'native-bootstrap-channel.mjs'),sources.channel);
  if (sources.inbox) savePrivate(join(runtime, 'native-inbox-hook.mjs'), sources.inbox);
  savePrivate(join(base, 'package.json'), JSON.stringify(manifest));
  const dependenciesPresent = () => Object.entries(manifest.dependencies).every(([name, version]) => {
    const path = join(base, 'node_modules', name, 'package.json'); noLinks(path);
    try { return JSON.parse(readFileSync(path, 'utf8')).version === version; } catch { return false; }
  });
  if (installDependencies && !bundled && !dependenciesPresent()) {
    const npm = executable('npm');
    if (/\.(cmd|bat)$/i.test(npm)) {
      const npmJS = join(dirname(npm), 'node_modules', 'npm', 'bin', 'npm-cli.js');
      await runCLI(nodeBinary, [npmJS, 'install', '--prefix', base, '--ignore-scripts', '--no-audit', '--no-fund'], { timeout: 55000 });
    } else await runCLI(npm, ['install', '--prefix', base, '--ignore-scripts', '--no-audit', '--no-fund'], { timeout: 55000 });
  }
  if (installDependencies && !bundled) {
    if (!dependenciesPresent()) throw new Error('Automatic native runtime dependencies are not ready');
    await runCLI(nodeBinary, ['--input-type=module', '-e', "await import('@modelcontextprotocol/sdk/server/index.js');await import('@modelcontextprotocol/sdk/server/stdio.js');await import('zod');await import('@anthropic-ai/claude-agent-sdk');await import('ws');"], { cwd: base, timeout: 10000 });
  }
  const launcher = config.provider === 'claude' ? claudeLauncher(home) : undefined;
  const binary = launcher ? realpathSync.native(launcher) : resolveExecutable(config.provider), folder = join(base, config.provider), configPath = join(folder, 'device.json');
  let nativeVersion = null, hookWakeInstalled = false;
  if (config.provider === 'claude' && sources.inbox) {
    const versionOutput = await runCLI(binary, ['--version'], { acceptedFailure: true, timeout: 5000 });
    nativeVersion = /\b\d+\.\d+\.\d+\b/.exec(String(versionOutput ?? ''))?.[0] ?? null;
    const [major, minor, patch] = (nativeVersion ?? '').split('.').map(Number);
    // Do not install a background-wake option on an unqualified native client:
    // an older parser could otherwise run the long waiter synchronously.
    hookWakeInstalled = major === 2 && (minor > 1 || minor === 1 && patch >= 283);
  }
  const device = { ...config, ...(config.provider === 'claude' ? { nativeExecutable: binary } : {}) };
  delete device.nativeLauncher;
  if (launcher) device.nativeLauncher = launcher;
  // A host can deliberately qualify a different native runtime (for example a
  // remote-session binary). Keep that exact pin while following the standard
  // launcher too. Setup refreshes must not strand its still-running sessions.
  if (config.provider === 'claude' && launcher && existsSync(configPath)) {
    noLinks(configPath);
    let previous; try { previous = JSON.parse(readFileSync(configPath, 'utf8')); } catch { throw new Error('Existing native runtime configuration is invalid'); }
    if (previous.schemaVersion === 1 && previous.host === config.host && previous.provider === config.provider && previous.token === config.token && previous.nativeLauncher === launcher &&
        typeof previous.nativeExecutable === 'string' && isAbsolute(previous.nativeExecutable) && !/(?:^|[\\/])node(?:\.exe)?$/i.test(previous.nativeExecutable)) {
      device.nativeExecutable = previous.nativeExecutable;
      if (previous.nativeExecutables !== undefined) {
        if (!Array.isArray(previous.nativeExecutables) || previous.nativeExecutables.length > 16 || previous.nativeExecutables.some(path => typeof path !== 'string' || !isAbsolute(path) || /(?:^|[\\/])node(?:\.exe)?$/i.test(path))) throw new Error('Existing native runtime qualifications are invalid');
        device.nativeExecutables = [...new Set(previous.nativeExecutables)];
      }
    }
  }
  saveDevice(configPath, JSON.stringify(device));
  const managed = join(base, 'managed'), stableBootstrap = join(managed, 'native-bootstrap-mcp.mjs');
  let bootstrap = sources.entry ? stableBootstrap : join(runtime, 'native-bootstrap-mcp.mjs');const name = 'agentspaces-desktop';
  const nativePath = config.provider === 'codex' ? join(home, '.codex', 'config.toml') : join(home, '.claude.json');
  noLinks(nativePath);
  let existing;
  if (config.provider === 'codex') {
    const response = await runCLI(binary, ['mcp', 'get', name, '--json'], { acceptedFailure: true });
    if (response) { try { existing = JSON.parse(response); } catch { throw new Error('Native MCP registration could not be inspected'); } }
  } else if (existsSync(nativePath)) {
    try { existing = JSON.parse(readFileSync(nativePath, 'utf8')).mcpServers?.[name]; } catch { throw new Error('Native MCP registration could not be inspected'); }
  }
  const transport = existing?.transport ?? existing;
  const oldBootstrap = transport?.args?.find(arg => typeof arg === 'string' && arg.endsWith('native-bootstrap-mcp.mjs'));
  if (oldBootstrap) noLinks(oldBootstrap);
  const oldRuntime = oldBootstrap && dirname(oldBootstrap);
  const oldHook=oldRuntime&&join(oldRuntime,'native-session-hook.mjs');if(oldHook)noLinks(oldHook);
  const oldChannel=oldRuntime&&join(oldRuntime,'native-bootstrap-channel.mjs');if(oldChannel)noLinks(oldChannel);
  const oldInbox = oldRuntime && join(oldRuntime, 'native-inbox-hook.mjs'); if (oldInbox) noLinks(oldInbox);
  const ownedOldRuntime = oldRuntime && dirname(oldRuntime) === base && /runtime-[a-f0-9]{64}$/.test(oldRuntime) && existsSync(oldBootstrap) && existsSync(join(oldRuntime, 'native-session-hook.mjs')) && oldRuntime.endsWith(digest(readFileSync(oldBootstrap, 'utf8') + readFileSync(join(oldRuntime, 'native-session-hook.mjs'), 'utf8') + (existsSync(oldChannel)?readFileSync(oldChannel,'utf8'):'') + (existsSync(oldInbox)?readFileSync(oldInbox,'utf8'):'')));
  const pointerPath=join(managed,'current.json');noLinks(pointerPath);
  let savedPointer;
  if(existsSync(pointerPath)){
    try{savedPointer=JSON.parse(readFileSync(pointerPath,'utf8'));}catch{throw new Error('Managed native entry ownership changed');}
    if(savedPointer.schema!==1||savedPointer.protocol!==1||!/^[a-f0-9]{64}$/.test(savedPointer.entryHash??''))throw new Error('Managed native entry ownership changed');
  }
  const aliasRecords=savedPointer?.aliases??{};
  if(!aliasRecords||typeof aliasRecords!=='object'||Array.isArray(aliasRecords)||Object.keys(aliasRecords).length>100)throw new Error('Managed native aliases are invalid');
  const ownsAlias=dir=>{
    if(!/^runtime-[a-f0-9]{64}$/.test(dir))return false;
    const hashes=aliasRecords[dir],names=Object.keys(hashes??{});
    if(!names.includes('native-bootstrap-mcp.mjs')||names.some(name=>!['native-bootstrap-mcp.mjs','native-session-hook.mjs','native-inbox-hook.mjs'].includes(name)||!/^[a-f0-9]{64}$/.test(hashes[name])))return false;
    return names.every(name=>{const path=join(base,dir,name);noLinks(path);return existsSync(path)&&digest(readFileSync(path,'utf8'))===hashes[name];});
  };
  for(const dir of Object.keys(aliasRecords))if(!ownsAlias(dir))throw new Error('Managed native alias ownership changed');
  const ownedAlias=oldRuntime&&dirname(oldRuntime)===base&&ownsAlias(oldRuntime.slice(base.length+1));
  let ownedStable = false;
  if (oldBootstrap === stableBootstrap) {
    try { ownedStable = !!savedPointer && ['native-bootstrap-mcp.mjs','native-session-hook.mjs','native-inbox-hook.mjs'].every(name => { const path=join(managed,name);noLinks(path);return digest(readFileSync(path,'utf8')) === savedPointer.entryHash; }); } catch { ownedStable = false; }
    if (!ownedStable) throw new Error('Managed native entry ownership changed');
  }
  if (existing && ((!transport?.args?.includes(bootstrap) && !ownedOldRuntime && !ownedStable && !ownedAlias) || !transport?.args?.includes(configPath) || transport?.command !== nodeBinary)) throw new Error('Existing MCP name is not this managed installation');
  // Keep verified existing native commands: migration must not remove/re-add a
  // provider's MCP server or rewrite its global configuration during active work.
  if(sources.entry&&(ownedOldRuntime||ownedAlias)&&oldRuntime!==runtime)bootstrap=oldBootstrap;
  if (sources.entry) {
    noLinks(managed); mkdirSync(managed,{recursive:true,mode:0o700});
    const sourceNames=['native-bootstrap-mcp.mjs','native-session-hook.mjs','native-bootstrap-channel.mjs',...(sources.inbox?['native-inbox-hook.mjs']:[])];
    const pointer={schema:1,protocol:1,runtime:runtime.slice(base.length+1),entryHash:digest(sources.entry),aliases:{},sources:Object.fromEntries(sourceNames.map(name=>[name,digest(readFileSync(join(runtime,name),'utf8'))]))};
    for (const name of ['native-bootstrap-mcp.mjs','native-session-hook.mjs','native-inbox-hook.mjs']) savePrivate(join(managed,name),sources.entry);
    // Publish the verified payload before updating any cached legacy commands.
    // Existing managed payload directories remain immutable for in-flight calls.
    savePrivate(join(managed,'current.json'),JSON.stringify(pointer));
    // Native clients can cache old command paths. Only cryptographically
    // recognized, app-owned artifact directories get a compatibility entry.
    // Loaded processes are untouched; the next native reconnect/hook follows it.
    for (const dir of readdirSync(base).filter(name=>/^runtime-[a-f0-9]{64}$/.test(name)).slice(0,100)) {
      const legacy=join(base,dir);if(legacy===runtime)continue;noLinks(legacy);
      const files=['native-bootstrap-mcp.mjs','native-session-hook.mjs','native-bootstrap-channel.mjs','native-inbox-hook.mjs'];
      if(existsSync(join(legacy,'native-bootstrap-mcp.mjs'))&&readFileSync(join(legacy,'native-bootstrap-mcp.mjs'),'utf8').startsWith('// Managed implementation v1\n'))continue;
      let text='';try{for(const name of files){const path=join(legacy,name);noLinks(path);if(existsSync(path))text+=readFileSync(path,'utf8');else if(files.indexOf(name)<2)throw Error('missing');}}catch{continue;}
      if(!ownsAlias(dir)&&dir!=='runtime-'+digest(text))continue;
      pointer.aliases[dir]={};
      savePrivate(join(legacy,'native-bootstrap-mcp.mjs'),sources.entry);pointer.aliases[dir]['native-bootstrap-mcp.mjs']=digest(sources.entry);
      for(const name of ['native-session-hook.mjs','native-inbox-hook.mjs']) if(existsSync(join(legacy,name))) {
        // Preserve the old module's named exports during concurrent cold starts;
        // executing a cached hook path still uses the current managed payload.
        const target='../'+pointer.runtime+'/'+name;
        const shim="export * from "+JSON.stringify(target)+";\nimport {runManagedEntry} from '../managed/"+name+"';\nimport {pathToFileURL} from 'node:url';\nif(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)runManagedEntry().catch(e=>{process.stderr.write(JSON.stringify({error:e.code??'managed_runtime_unavailable'})+'\\n');process.exitCode=1;});\n";
        savePrivate(join(legacy,name),shim);pointer.aliases[dir][name]=digest(shim);
      }
    }
    savePrivate(join(managed,'current.json'),JSON.stringify(pointer));
  }
  if (!existing || oldBootstrap !== bootstrap) {
    privateBackup(nativePath);
    const args = config.provider === 'codex' ? ['mcp', 'add', name, '--', nodeBinary, bootstrap, '--config', configPath] : ['mcp', 'add', '--scope', 'user', '--transport', 'stdio', name, '--', nodeBinary, bootstrap, '--config', configPath];
    const before = existsSync(nativePath) ? readFileSync(nativePath) : null;
    try {
      if (existing && config.provider === 'claude') await runCLI(binary, ['mcp', 'remove', '--scope', 'user', name]);
      await runCLI(binary, args);
    } catch (error) { if (before) savePrivate(nativePath, before); throw error; }
  }
  if (config.provider === 'claude') {
    const quote = value => process.platform === 'win32' ? '"' + value.replaceAll('"', '') + '"' : "'" + value.replaceAll("'", "'\\''") + "'";
    const helperDir=sources.entry?(bootstrap===oldBootstrap&&oldRuntime!==managed?oldRuntime:managed):runtime;
    const command = [nodeBinary, join(helperDir, 'native-session-hook.mjs'), '--config', configPath].map(quote).join(' ');
    const previousCommand = ownedOldRuntime || ownedStable || ownedAlias ? [nodeBinary, join(oldRuntime, 'native-session-hook.mjs'), '--config', configPath].map(quote).join(' ') : undefined;
    const inboxCommand = hookWakeInstalled ? [nodeBinary, join(existsSync(join(helperDir,'native-inbox-hook.mjs'))?helperDir:managed, 'native-inbox-hook.mjs'), '--config', configPath].map(quote).join(' ') : undefined;
    const previousInboxCommand = (ownedOldRuntime || ownedStable || ownedAlias) && existsSync(oldInbox) ? [nodeBinary, oldInbox, '--config', configPath].map(quote).join(' ') : undefined;
    const merged = mergeClaudeHooks(settings, command, { previousCommand, inboxCommand, previousInboxCommand });
    if (JSON.stringify(merged) !== JSON.stringify(settings)) { privateBackup(settingsPath); savePrivate(settingsPath, JSON.stringify(merged, null, 2)); }
  }
  return { host: config.host, provider: config.provider, status: 'native-config-installed', configPath, bootstrapPath: bootstrap, runtimePath: runtime, helperRefresh: sources.entry ? 'verified-managed-entry' : 'native-reconnect-required', hookWakeInstalled, nativeVersion, activeSessionReloaded: false, inboundChannelConnected: false };
}

export function remoteInstallScript(payload) {
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8').replace(/^import .* from "\.\/remote-host\.mjs";$/m, 'const REMOTE_HOST=' + JSON.stringify(REMOTE_HOST) + ',SSH_ALIAS=' + JSON.stringify(SSH_ALIAS) + ';const executesHere=()=>true;const sshAliasForHost=()=>{throw Error("Not a companion");};');
  return source + '\nconst result=await installOnCurrentHost(' + JSON.stringify(payload) + ');console.log(JSON.stringify(result));';
}
async function remoteInstall(payload) {
  const script = remoteInstallScript(payload);
  return new Promise((yes, no) => {
    const child = spawn('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', sshAliasForHost(payload.config.host), 'node --input-type=module -'], { windowsHide: true, stdio: process.platform === 'win32' ? ['overlapped', 'overlapped', 'overlapped'] : ['pipe', 'pipe', 'pipe'] }); let output = '', settled = false;
    const finish = (error, result) => { if (settled) return; settled = true; clearTimeout(timer); if (error) { child.kill(); no(error); } else yes(result); };
    const timer = setTimeout(() => finish(new Error('Automatic remote setup timed out')), 60000);
    child.stderr.on('data', () => {}); child.stdout.on('data', data => { output += data; if (output.length > 16384) finish(new Error('Automatic remote setup response too large')); });
    child.on('error', () => finish(new Error('Automatic remote setup unavailable')));
    child.on('close', code => { try { if (code !== 0) throw new Error(); finish(null, JSON.parse(output)); } catch { finish(new Error('Automatic remote setup unavailable')); } });
    child.stdin.on('error', () => finish(new Error('Automatic remote setup unavailable'))); child.stdin.end(script);
  });
}
export class NativeAutoInstaller {
  constructor(engine, { sourceBindings, participantConnections, address, installLocal = installOnCurrentHost, installRemote = remoteInstall, refreshNative = async () => ({ status: 'new-session-load-required' }) } = {}) {
    Object.assign(this, { engine, sourceBindings, participantConnections, address, installLocal, installRemote, refreshNative }); this.pending = new Map(); this.hostPending = new Map();
    engine.store.data.nativeAutomaticInstallations ??= {};
  }
  hasLocalDevice(provider) {
    return this.installLocal===installOnCurrentHost && deviceExists(provider);
  }
  async install({ host, provider, checkScope, firstPairing=false }) {
    const key = host + ':' + provider;
    if (this.pending.has(key)) return this.pending.get(key);
    const prior=this.hostPending.get(host)??Promise.resolve();
    const run=prior.catch(()=>{}).then(()=>this.run({host,provider,checkScope,firstPairing})).finally(()=>{this.pending.delete(key);if(this.hostPending.get(host)===run)this.hostPending.delete(host);});
    this.pending.set(key,run);this.hostPending.set(host,run);return run;
  }
  summary() {
    return Object.entries(this.engine.store.data.nativeAutomaticInstallations).map(([key, value]) => ({ host: key.split(':')[0], provider: key.split(':')[1], status: value.status, nativeRefresh: value.nativeRefresh ?? 'not-requested', helperRefresh: value.helperRefresh ?? 'legacy-entry', connectionVerifiedByInstallation: false, activeSessionReloaded: false, inboundChannelConnected: false }));
  }
  async setup() {
    const profile = this.sourceBindings.profile(), results = [];
    for (const host of [...profile.hosts].sort((a,b)=>Number(executesHere(b))-Number(executesHere(a)))) {
      if (!['local', REMOTE_HOST].includes(host)) continue;
      try { await this.engine.probe(host); } catch { results.push({ host, status: 'native-host-unavailable' }); continue; }
      for (const provider of profile.providers) {
        if (!["codex", "claude"].includes(provider)) continue; // Other connectors need their own explicit setup.
        if (!this.engine.tools.some(tool => tool.host === host && tool.provider === provider && tool.installed)) { results.push({ host, provider, status: 'native-app-not-installed' }); continue; }
        try { const value = await this.install({ host, provider }); results.push({ host, provider, status: value.status, nativeRefresh: value.nativeRefresh, activeSessionReloaded: false, inboundChannelConnected: false }); }
        catch { results.push({ host, provider, status: 'native-setup-unavailable', activeSessionReloaded: false, inboundChannelConnected: false }); }
      }
    }
    return { results, modelCalls: 0 };
  }
  async run({ host, provider, checkScope, firstPairing }) {
    const { dependencyVersions } = await import('./dependency-versions.mjs');
    const versions = dependencyVersions();
    const key = host + ':' + provider, records = this.engine.store.data.nativeAutomaticInstallations, old = records[key];
    checkScope?.();
    if(firstPairing && (old || !executesHere(host) || this.hasLocalDevice(provider)))throw Error("Native device already exists or cannot be inspected");
    let device, tunnel;
    if (old?.device) { this.sourceBindings.device(old.device.token); device = old.device; }
    else { const issued = this.sourceBindings.issueDevice({ host, provider }); device = { schemaVersion: 1, ...issued, address: this.address, authority: new URL(this.address).host }; }
    device = { ...device, address: this.address, authority: new URL(this.address).host };
    try {
    if (host === REMOTE_HOST) { tunnel = await this.participantConnections.tunnel(); device = { ...device, address: 'http://127.0.0.1:' + tunnel.remotePort }; }
    const sources = { entry: readFileSync(new URL('./native-managed-entry.mjs', import.meta.url), 'utf8'), bootstrap: readFileSync(new URL('./native-bootstrap-mcp.mjs', import.meta.url), 'utf8'), hook: readFileSync(new URL('./native-session-hook.mjs', import.meta.url), 'utf8'),channel:readFileSync(new URL('./native-bootstrap-channel.mjs',import.meta.url),'utf8'), inbox: readFileSync(new URL('./native-inbox-hook.mjs', import.meta.url), 'utf8') };
      const result = !executesHere(host)
        ? await this.installRemote({ config: device, sources, versions })
        : await this.installLocal({ config: device, sources, versions, ...(firstPairing?{firstPairing,checkScope}:{}) });
      checkScope?.();
      this.sourceBindings.device(device.token); // Recheck after installation; never undo a revocation.
      const refresh = provider === 'codex' ? await this.refreshNative(host) : { status: 'new-session-load-required' };
      result.nativeRefresh = provider === 'claude' && result.helperRefresh === 'verified-managed-entry' ? 'managed-entry-installed-source-check-required' : refresh.status;
      records[key] = { device, status: result.status, nativeRefresh: result.nativeRefresh, helperRefresh: result.helperRefresh, hookWakeInstalled: result.hookWakeInstalled === true, nativeVersion: result.nativeVersion ?? null, activeSessionReloaded: false, inboundChannelConnected: false, at: new Date().toISOString(), configPath: result.configPath, bootstrapPath: result.bootstrapPath }; this.engine.store.save();
      if (host === REMOTE_HOST) this.participantConnections.retain(tunnel);
      return result;
    } catch {
      if (!old?.device) delete this.engine.store.data.nativeRegistrationDevices[digest(device.token)]; this.engine.store.save();
      throw new Error('Automatic native configuration unavailable; native sessions preserved');
    }
  }
}
