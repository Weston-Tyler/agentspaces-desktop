import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, realpathSync, chmodSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { installOnCurrentHost, NativeAutoInstaller } from "../app/native-auto-install.mjs";
import { dependencyVersions } from "../app/dependency-versions.mjs";
const TOKEN = "a".repeat(64);
test("automatic startup setup leaves inbox-only clients to their explicit device registration", async () => {
  const providers = ["grok", "antigravity"];
  const engine = {store:{data:{}},probe:async()=>{},tools:providers.map(provider=>({host:"local",provider,installed:true}))};
  const installer = new NativeAutoInstaller(engine,{sourceBindings:{profile:()=>({hosts:["local"],providers})}});
  const attempted = [];
  installer.install = async request => { attempted.push(request); return {}; };
  assert.deepEqual((await installer.setup()).results, []);
  assert.deepEqual(attempted, []);
});
function fixture(provider = "claude") {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "as-auto-install-")), nativePath = join(home, provider === "claude" ? ".claude.json" : ".codex/config.toml"), calls = [];
  const binary = join(home, "native", provider === "claude" ? "versions/2.1.283" : "codex.exe");
  mkdirSync(join(home, ".claude"), { recursive: true }); mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(nativePath, provider === "claude" ? JSON.stringify({ theme: "dark", mcpServers: { another: { command: "other-native-tool" } } }) : "model = \"fixture-model\"\n");
  const settings = { env: { EXAMPLE_ONLY: "fictional" }, hooks: { SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: "existing-hook", timeout: 3 }] }], Stop: [{ hooks: [{ type: "command", command: "preserve-stop" }] }] } };
  writeFileSync(join(home, ".claude/settings.json"), JSON.stringify(settings));
  let codexRegistration = null;
  const runCLI = (path, args) => {
    calls.push({ path, args });
    if (args[0] === "mcp" && args[1] === "get") return codexRegistration ? JSON.stringify(codexRegistration) : null;
    if (args[0] === "mcp" && args[1] === "add") {
      const split = args.indexOf("--"), registration = { command: args[split + 1], args: args.slice(split + 2) };
      if (provider === "claude") { const content = JSON.parse(readFileSync(nativePath, "utf8")); content.mcpServers["agentspaces-desktop"] = registration; writeFileSync(nativePath, JSON.stringify(content)); }
      else codexRegistration = registration;
    }
    return "";
  };
  return { home, nativePath, calls, settings, options: { home, versions: dependencyVersions(), config: { schemaVersion: 1, provider, host: "local", token: TOKEN, address: "http://127.0.0.1:43127", authority: "127.0.0.1:43127" }, sources: { bootstrap: "// Synthetic bootstrap source", hook: "// Synthetic lifecycle source", channel: "// Synthetic channel source" }, resolveExecutable: () => binary, runCLI, installDependencies: false }, binary };
}
test("Automatic Claude setup preserves settings and other MCP names, backs up privately and is idempotent", async () => {
  const f = fixture(), first = await installOnCurrentHost(f.options), second = await installOnCurrentHost(f.options);
  assert.equal(first.status, "native-config-installed"); assert.equal(second.activeSessionReloaded, false);
  const settings = JSON.parse(readFileSync(join(f.home, ".claude/settings.json"), "utf8"));
  assert.deepEqual(settings.env, f.settings.env); assert.deepEqual(settings.hooks.Stop, f.settings.hooks.Stop);
  assert.deepEqual(settings.hooks.SessionStart[0], f.settings.hooks.SessionStart[0]);
  for (const event of ["SessionStart", "UserPromptSubmit", "SessionEnd"]) assert.equal(settings.hooks[event].filter(group => group.hooks.some(h => h.command.includes("native-session-hook.mjs"))).length, 1);
  const global = JSON.parse(readFileSync(f.nativePath, "utf8")); assert.equal(global.theme, "dark"); assert.equal(global.mcpServers.another.command, "other-native-tool");
  assert.equal(f.calls.filter(c => c.args[1] === "add").length, 1);
  assert(!JSON.stringify(f.calls).includes(TOKEN)); assert(!JSON.stringify(first).includes(TOKEN));
  const config = JSON.parse(readFileSync(first.configPath, "utf8")); assert.equal(config.nativeExecutable, f.binary);
  const backups = [...readdirSync(f.home).filter(n => n.endsWith(".backup")).map(n => join(f.home, n)), ...readdirSync(join(f.home, ".claude")).filter(n => n.endsWith(".backup")).map(n => join(f.home, ".claude", n))];
  assert.equal(backups.length, 2);
  if (process.platform !== "win32") for (const path of [first.configPath, ...backups]) assert.equal(statSync(path).mode & 0o777, 0o600);
});
test("Unowned global MCP name is refused without overwriting global settings", async () => {
  const f = fixture();
  const original = JSON.stringify({ mcpServers: { "agentspaces-desktop": { command: "unrelated-command", args: ["unrelated"] } }, preserve: "fictional" });
  writeFileSync(f.nativePath, original);
  await assert.rejects(installOnCurrentHost(f.options), /Existing MCP name/);
  assert.equal(readFileSync(f.nativePath, "utf8"), original);
  assert.equal(f.calls.filter(c => c.args[1] === "add").length, 0);
});
test("Automatic Codex setup uses private path arguments and preserves source config backup", async () => {
  const f = fixture("codex"), result = await installOnCurrentHost(f.options);
  await installOnCurrentHost(f.options);
  assert.equal(f.calls.filter(c => c.args[1] === "add").length, 1);
  assert(!JSON.stringify(f.calls).includes(TOKEN));
  assert.equal(f.calls.find(c => c.args[1] === "add").args.at(-1), result.configPath);
  assert(readdirSync(join(f.home, ".codex")).some(n => n.endsWith(".backup")));
});
test("Managed runtime can update its hashed bootstrap while preserving other native MCP names", async () => {
  const f = fixture(); await installOnCurrentHost(f.options);
  const upgraded = await installOnCurrentHost({ ...f.options, sources: { ...f.options.sources, bootstrap: "// Synthetic updated bootstrap source" } });
  assert.equal(upgraded.status, "native-config-installed");
  assert.equal(JSON.parse(readFileSync(f.nativePath, "utf8")).mcpServers.another.command, "other-native-tool");
  const settings = JSON.parse(readFileSync(join(f.home, ".claude/settings.json"), "utf8"));
  for (const event of ["SessionStart", "UserPromptSubmit", "SessionEnd"]) assert.equal(settings.hooks[event].filter(group => group.hooks.some(h => h.command.includes("native-session-hook.mjs"))).length, 1);
  assert.deepEqual(settings.hooks.SessionStart[0], f.settings.hooks.SessionStart[0]);
});
test("Malformed Claude hook settings refuse before native global registration changes", async () => {
  const f = fixture(); writeFileSync(join(f.home, ".claude/settings.json"), "{invalid-json");
  const original = readFileSync(f.nativePath, "utf8");
  await assert.rejects(installOnCurrentHost(f.options), /Existing native settings/);
  assert.equal(f.calls.filter(c => c.args[1] === "add").length, 0);
  assert.equal(readFileSync(f.nativePath, "utf8"), original);
});
test("Failed managed native registration update restores existing global configuration bytes", async () => {
  const f = fixture(); await installOnCurrentHost(f.options);
  const original = readFileSync(f.nativePath, "utf8"), settingsBefore = readFileSync(join(f.home, ".claude/settings.json"), "utf8");
  const failingCLI = (binary, args, options) => {
    if (args[0] === "mcp" && args[1] === "remove") {
      const value = JSON.parse(readFileSync(f.nativePath, "utf8")); delete value.mcpServers["agentspaces-desktop"]; writeFileSync(f.nativePath, JSON.stringify(value)); return "";
    }
    if (args[0] === "mcp" && args[1] === "add") {
      writeFileSync(f.nativePath, JSON.stringify({ interruptedSyntheticMutation: true }));
      throw new Error("Synthetic native add failure");
    }
    return f.options.runCLI(binary, args, options);
  };
  await assert.rejects(installOnCurrentHost({ ...f.options, runCLI: failingCLI, sources: { ...f.options.sources, bootstrap: "// Synthetic upgrade refused after native removal" } }), /Synthetic native add failure/);
  assert.equal(readFileSync(f.nativePath, "utf8"), original);
  assert.equal(readFileSync(join(f.home, ".claude/settings.json"), "utf8"), settingsBefore);
});
test("Root dependency payload determines all managed runtime versions and rejects ranges before native changes", async () => {
  const f = fixture(), versions = { mcp: "1.33.0", zod: "4.6.6", claude: "0.4.0-beta.1", ws: "8.22.1" };
  await installOnCurrentHost({ ...f.options, versions });
  const manifest = JSON.parse(readFileSync(join(f.home, ".agentspaces-desktop-native/automatic/package.json"), "utf8"));
  assert.deepEqual(manifest.dependencies, { "@modelcontextprotocol/sdk": versions.mcp, zod: versions.zod, "@anthropic-ai/claude-agent-sdk": versions.claude, ws: versions.ws });
  const original = readFileSync(f.nativePath, "utf8"), count = f.calls.length;
  await assert.rejects(installOnCurrentHost({ ...f.options, versions: { ...versions, claude: "^0.4.0" } }), /Exact managed/);
  await assert.rejects(installOnCurrentHost({ ...f.options, versions: undefined }), /Exact managed/);
  assert.equal(f.calls.length, count); assert.equal(readFileSync(f.nativePath, "utf8"), original);
});
test('an existing two-module managed runtime upgrades to the channel runtime without replacing unrelated configuration',async()=>{
 const {createHash}=await import('node:crypto'),{dirname}=await import('node:path'),{renameSync,unlinkSync}=await import('node:fs');
 const f=fixture();await installOnCurrentHost(f.options);
 const config=JSON.parse(readFileSync(f.nativePath,'utf8')),registration=config.mcpServers['agentspaces-desktop'],oldBootstrap=registration.args.find(arg=>arg.endsWith('native-bootstrap-mcp.mjs')),current=dirname(oldBootstrap);
 const digest=createHash('sha256').update(f.options.sources.bootstrap+f.options.sources.hook).digest('hex'),legacy=join(dirname(current),'runtime-'+digest);
 unlinkSync(join(current,'native-bootstrap-channel.mjs'));renameSync(current,legacy);
 registration.args=registration.args.map(arg=>arg.startsWith(current)?legacy+arg.slice(current.length):arg);writeFileSync(f.nativePath,JSON.stringify(config));
 const result=await installOnCurrentHost(f.options);assert.ok(result);
 const updated=JSON.parse(readFileSync(f.nativePath,'utf8'));assert.deepEqual(updated.mcpServers.another,config.mcpServers.another);
 const installed=updated.mcpServers['agentspaces-desktop'].args.find(arg=>arg.endsWith('native-bootstrap-mcp.mjs'));assert.notEqual(installed,registration.args.find(arg=>arg.endsWith('native-bootstrap-mcp.mjs')));assert.equal(readFileSync(join(dirname(installed),'native-bootstrap-channel.mjs'),'utf8'),f.options.sources.channel);
});

test("Claude setup migrates a stale PATH pin to the installed per-user native launcher", async () => {
  const f = fixture();
  const first = await installOnCurrentHost(f.options);
  assert.equal(JSON.parse(readFileSync(first.configPath)).nativeExecutable, f.binary);
  const launcher = join(f.home, ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude");
  const version = join(f.home, "native-version");
  const actual = join(version, process.platform === "win32" ? "claude.exe" : "claude");
  mkdirSync(version); mkdirSync(join(f.home, ".local"));
  writeFileSync(actual, "synthetic native executable, never executed"); chmodSync(actual, 0o700);
  symlinkSync(version, join(f.home, ".local", "bin"), process.platform === "win32" ? "junction" : "dir");
  const refreshed = await installOnCurrentHost(f.options);
  const config = JSON.parse(readFileSync(refreshed.configPath));
  assert.equal(config.nativeExecutable, realpathSync.native(launcher));
  assert.equal(config.nativeLauncher, launcher);
  assert.equal(refreshed.activeSessionReloaded, false);
  assert.equal(refreshed.inboundChannelConnected, false);
  assert.equal(f.calls.filter(c => c.args[1] === "add").length, 1);
  assert.equal(config.token, TOKEN);
});

test("Claude setup falls back to PATH when the standard launcher is not an executable file", async () => {
  const f = fixture();
  const launcher = join(f.home, ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude");
  mkdirSync(launcher, { recursive: true });
  const installed = await installOnCurrentHost(f.options);
  const device = JSON.parse(readFileSync(installed.configPath));
  assert.equal(device.nativeExecutable, f.binary);
  assert.equal(device.nativeLauncher, undefined);
});

test('managed setup preserves an explicitly qualified runtime alongside the standard launcher', async () => {
  const f = fixture(), name = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const launcher = join(f.home,'.local','bin',name), remote = join(f.home,'approved-remote-runtime',name);
  for(const p of [launcher,remote]){mkdirSync(join(p,'..'),{recursive:true});writeFileSync(p,'fictional executable');chmodSync(p,0o755);}
  const first = await installOnCurrentHost(f.options);
  const prior = JSON.parse(readFileSync(first.configPath,'utf8'));prior.nativeExecutable=remote;prior.nativeExecutables=[f.binary];
  writeFileSync(first.configPath,JSON.stringify(prior),{mode:0o600});
  await installOnCurrentHost({...f.options,sources:{...f.options.sources,bootstrap:'// Fictional helper update'}});
  const current = JSON.parse(readFileSync(first.configPath,'utf8'));
  assert.equal(current.nativeExecutable,remote);
  assert.deepEqual(current.nativeExecutables,[f.binary]);
  assert.equal(current.nativeLauncher,launcher);
  assert.equal(current.token,TOKEN);
  assert.equal(f.calls.at(-1).path,realpathSync.native(launcher),'management commands still use the standard launcher');
  // A different device capability must not inherit this runtime qualification.
  await installOnCurrentHost({...f.options,config:{...f.options.config,token:'b'.repeat(64)}});
  assert.equal(JSON.parse(readFileSync(first.configPath,'utf8')).nativeExecutable,realpathSync.native(launcher));
  assert.equal(JSON.parse(readFileSync(first.configPath,'utf8')).nativeExecutables,undefined);
});

test('qualified Claude setup adds an asynchronous native Stop wake without launch flags',async()=>{
 const f=fixture();const original=f.options.runCLI;
 const options={...f.options,sources:{...f.options.sources,inbox:'// Synthetic native inbox hook'},runCLI:(binary,args,rest)=>args[0]==='--version'?'2.1.283 (Claude Code)':original(binary,args,rest)};
 const result=await installOnCurrentHost(options);
 const settings=JSON.parse(readFileSync(join(f.home,'.claude/settings.json'),'utf8'));
 assert.deepEqual(settings.hooks.Stop[0],f.settings.hooks.Stop[0]);
 const hooks=settings.hooks.Stop.flatMap(g=>g.hooks).filter(h=>h.command.includes('native-inbox-hook.mjs'));
 assert.equal(hooks.length,1);assert.equal(hooks[0].asyncRewake,true);assert.equal(hooks[0].timeout,28800);
 assert.equal(result.hookWakeInstalled,true);
 await installOnCurrentHost(options);
 assert.equal(JSON.parse(readFileSync(join(f.home,'.claude/settings.json'),'utf8')).hooks.Stop.length,2);
 assert(!JSON.stringify(f.calls).includes('dangerously-load-development-channels'));
});

test('unknown or older native clients never receive a potentially blocking wake hook',async()=>{
 for(const version of ['2.1.113 (Claude Code)','unavailable']){
  const f=fixture();const original=f.options.runCLI;
  const result=await installOnCurrentHost({...f.options,sources:{...f.options.sources,inbox:'// Synthetic inbox source'},runCLI:(binary,args,rest)=>args[0]==='--version'?version:original(binary,args,rest)});
  assert.equal(result.hookWakeInstalled,false);
  assert.deepEqual(JSON.parse(readFileSync(join(f.home,'.claude/settings.json'),'utf8')).hooks.Stop,f.settings.hooks.Stop);
 }
});
test('invalid existing Stop hook settings refuse before registration or private setup writes',async()=>{
 const f=fixture();writeFileSync(join(f.home,'.claude/settings.json'),JSON.stringify({hooks:{Stop:'invalid'}}));
 const original=readFileSync(f.nativePath,'utf8');
 await assert.rejects(installOnCurrentHost({...f.options,sources:{...f.options.sources,inbox:'// Synthetic inbox'}}),/Existing native hook settings/);
 assert.equal(f.calls.length,0);assert.equal(readFileSync(f.nativePath,'utf8'),original);
});

test('stable native entries keep registration paths and hooks unchanged across helper updates',async()=>{
 const f=fixture(),options={...f.options,sources:{...f.options.sources,entry:'// Synthetic stable entry protocol 1'}};
 const first=await installOnCurrentHost(options),before=readFileSync(join(f.home,'.claude/settings.json'),'utf8');
 const oldPayload=readFileSync(join(first.runtimePath,'native-bootstrap-mcp.mjs'),'utf8');
 const second=await installOnCurrentHost({...options,sources:{...options.sources,bootstrap:'// Synthetic updated implementation'}});
 assert.equal(readFileSync(join(first.runtimePath,'native-bootstrap-mcp.mjs'),'utf8'),oldPayload,'in-flight implementations remain immutable');
 assert.equal(second.bootstrapPath,first.bootstrapPath);assert.equal(f.calls.filter(c=>c.args[1]==='add').length,1);
 assert.equal(readFileSync(join(f.home,'.claude/settings.json'),'utf8'),before);
 const pointer=JSON.parse(readFileSync(join(f.home,'.agentspaces-desktop-native/automatic/managed/current.json'),'utf8'));
 assert.equal(pointer.protocol,1);assert.notEqual(pointer.runtime,first.runtimePath?.split(/[\\/]/).at(-1));
});
test('verified legacy helper paths forward cached native configurations to the managed entry',async()=>{
 const f=fixture(),first=await installOnCurrentHost(f.options),entry='// Synthetic managed compatibility entry';
 const originalConfig=readFileSync(f.nativePath,'utf8'),originalHooks=readFileSync(join(f.home,'.claude/settings.json'),'utf8');
 await installOnCurrentHost({...f.options,sources:{...f.options.sources,entry}});
 assert.equal(readFileSync(first.bootstrapPath,'utf8'),entry);
 const settings=JSON.parse(readFileSync(join(f.home,'.claude/settings.json'),'utf8'));
 assert(settings.hooks.UserPromptSubmit.some(g=>g.hooks.some(h=>h.command.includes(first.bootstrapPath.replace('native-bootstrap-mcp.mjs','native-session-hook.mjs')))));
 assert.equal(readFileSync(f.nativePath,'utf8'),originalConfig);assert.equal(readFileSync(join(f.home,'.claude/settings.json'),'utf8'),originalHooks);
 await installOnCurrentHost({...f.options,sources:{...f.options.sources,entry:entry+' v2',bootstrap:'// another implementation'}});
 assert.equal(readFileSync(f.nativePath,'utf8'),originalConfig);assert.equal(f.calls.filter(c=>c.args[1]==='add').length,1);
 assert.equal(readFileSync(first.bootstrapPath,'utf8'),entry+' v2');
});

test('same-host helper installs serialize their shared manifest without serializing native work',async()=>{
 const data={nativeAutomaticInstallations:{},nativeRegistrationDevices:{}},engine={store:{data,save(){}}};let active=0,max=0;
 const installer=new NativeAutoInstaller(engine,{address:'http://127.0.0.1:43127',sourceBindings:{issueDevice:({host,provider})=>({host,provider,token:TOKEN}),device:()=>({})},installLocal:async()=>{active++;max=Math.max(max,active);await new Promise(resolve=>setTimeout(resolve,10));active--;return {status:'native-config-installed'};}});
 await Promise.all([installer.install({host:'local',provider:'codex'}),installer.install({host:'local',provider:'claude'})]);assert.equal(max,1);
});

test('a client using a cached legacy command reaches updates without native configuration changes',async t=>{
 const {Client}=await import('@modelcontextprotocol/sdk/client/index.js'),{StdioClientTransport}=await import('@modelcontextprotocol/sdk/client/stdio.js');
 const f=fixture();
 const code=version=>`export async function createNativeBootstrap(){return {listTools:()=>[{name:'fixture',description:'Synthetic metadata',inputSchema:{type:'object'}}],callTool:async()=>({content:[{type:'text',text:'${version}'}]})};}`;
 const first=await installOnCurrentHost({...f.options,sources:{...f.options.sources,bootstrap:code('old')}}),nativeBefore=readFileSync(f.nativePath,'utf8');
 const entry=readFileSync(new URL('../app/native-managed-entry.mjs',import.meta.url),'utf8');
 const options={...f.options,sources:{...f.options.sources,bootstrap:code('old'),entry}};
 await installOnCurrentHost(options);
 const base=join(f.home,'.agentspaces-desktop-native','automatic');symlinkSync(realpathSync(new URL('../node_modules',import.meta.url)),join(base,'node_modules'),process.platform==='win32'?'junction':'dir');
 const transport=new StdioClientTransport({command:process.execPath,args:[first.bootstrapPath,'--config',first.configPath],stderr:'pipe'}),client=new Client({name:'legacy-fixture-client',version:'1.0.0'});
 await client.connect(transport);t.after(()=>client.close());const pid=transport.pid;
 assert.equal((await client.callTool({name:'fixture',arguments:{}})).content[0].text,'old');
 await installOnCurrentHost({...options,sources:{...options.sources,bootstrap:code('new')}});
 assert.equal((await client.callTool({name:'fixture',arguments:{}})).content[0].text,'new');assert.equal(transport.pid,pid);
 assert.equal(readFileSync(f.nativePath,'utf8'),nativeBefore);assert.equal(f.calls.filter(c=>c.args[1]==='add').length,1);
});

test('fresh packaged setup loads the installed dependencies offline and serves the real tool catalog', async t => {
  const { existsSync, rmSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const f = fixture('codex');
  let client;
  t.after(async()=>{
    try{ await client?.close(); }
    finally{ rmSync(f.home,{recursive:true,force:true,maxRetries:4}); }
  });
  const read = name => readFileSync(new URL('../app/native-' + name + '.mjs', import.meta.url), 'utf8');
  const sources = { entry: read('managed-entry'), bootstrap: read('bootstrap-mcp'), channel: read('bootstrap-channel'), hook: read('session-hook'), inbox: read('inbox-hook') };
  const options = {
    ...f.options, sources, nodeBinary: process.execPath, installDependencies: true, bundled: true,
    runCLI(binary, args, options) {
      if (binary === f.binary) return f.options.runCLI(binary, args, options);
      assert.equal(binary, process.execPath, 'no package manager or shell is required');
      assert.equal(args[0], '--input-type=module');
      return execFileSync(binary, args, options);
    }
  };
  const setup = await installOnCurrentHost(options);
  const base = join(f.home, '.agentspaces-desktop-native', 'automatic');
  assert.equal(existsSync(join(base, 'node_modules')), false);
  const transport = new StdioClientTransport({command:process.execPath, args:[setup.bootstrapPath, '--config', setup.configPath], cwd:f.home, stderr:'pipe'});
  client = new Client({name:'offline-setup-test',version:'1.0.0'});
  await client.connect(transport);
  const selection=join(base,'managed','current.json');
  const before=statSync(selection,{bigint:true}).mtimeNs;
  assert.ok((await client.listTools()).tools.some(tool => tool.name === 'ensure_native_connection'));
  await installOnCurrentHost(options);
  assert.equal(statSync(selection,{bigint:true}).mtimeNs,before,'An identical setup must leave the live pointer alone');
  assert.equal(f.calls.filter(c=>c.args[1]==='add').length, 1);
  assert.ok((await client.listTools()).tools.some(tool => tool.name === 'register_native_source'));
});

test('packaged setup refuses a stale bundled dependency before changing native configuration', async t => {
  const { rmSync } = await import('node:fs');
  const f = fixture('claude');
  t.after(() => rmSync(f.home,{recursive:true,force:true}));
  const before = readFileSync(f.nativePath, 'utf8');
  await assert.rejects(installOnCurrentHost({...f.options,installDependencies:true,bundled:true,versions:{...f.options.versions,ws:'0.0.1'}}), /Bundled native dependency/);
  assert.equal(f.calls.length, 0);
  assert.equal(readFileSync(f.nativePath, 'utf8'), before);
});

test('first pairing preserves another companion’s device and leaves no device after a failed CLI write',async t=>{
  const {existsSync,rmSync}=await import('node:fs');
  for(const provider of ['claude','codex']){
    const f=fixture(provider),opts={...f.options,firstPairing:true};
    t.after(()=>rmSync(f.home,{recursive:true,force:true}));
    const base=join(f.home,'.agentspaces-desktop-native','automatic');
    const first=await installOnCurrentHost(f.options);
    const original=readFileSync(first.configPath,'utf8');
    await assert.rejects(installOnCurrentHost({...opts,config:{...opts.config,token:'b'.repeat(64)}}),/device already exists/);
    assert.equal(readFileSync(first.configPath,'utf8'),original);
    assert.equal(readFileSync(join(base,'OWNER'),'utf8'),'agentspaces-automatic-native-v1');
    const g=fixture(provider);
    t.after(()=>rmSync(g.home,{recursive:true,force:true}));
    const device=join(g.home,'.agentspaces-desktop-native','automatic',provider,'device.json');
    await assert.rejects(installOnCurrentHost({...g.options,firstPairing:true,runCLI:(file,args)=>{
      if(args[1]==='add')throw Error('failed add');
      return g.options.runCLI(file,args);
    }}),/failed add/);
    assert.equal(existsSync(device),false);
    assert.equal((await installOnCurrentHost({...g.options,firstPairing:true})).status,'native-config-installed');
  }
});
