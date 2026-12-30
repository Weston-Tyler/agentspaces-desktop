const { assertRuntimeContents, quicManifest, probeQuic } = require("./package-contents.cjs");
const { existsSync, readFileSync, readdirSync, realpathSync, mkdtempSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
module.exports = async context => {
  const resources = context.electronPlatformName === "darwin"
    ? join(context.appOutDir, "AgentSpaces Desktop.app", "Contents", "Resources")
    : join(context.appOutDir, "resources");
  const app = join(resources, "app");
  const publicPolicy = context.packager?.config?.extraResources?.find?.(row => row?.to === "update-policy.json");
  const packagedPolicy = join(resources, "update-policy.json");
  if (publicPolicy && !readFileSync(publicPolicy.from).equals(readFileSync(packagedPolicy)))
    throw new Error("Packaged update policy differs from signed release input");
  if (!publicPolicy && existsSync(packagedPolicy)) throw new Error("Unexpected update policy in preview build");
  const runtime = join(resources, "runtime"), binary = join(runtime, process.platform === "win32" ? "node.exe" : "node");
  assertRuntimeContents(runtime, context.electronPlatformName);
  const manifest = JSON.parse(readFileSync(join(runtime, "build-manifest.json"), "utf8"));
  if (manifest.platform !== context.electronPlatformName || manifest.architecture !== process.arch)
    throw new Error("Bundled worker runtime does not match the package target");
  if (!manifest.sourceFiles?.["ui/setup-guide.txt"]) throw new Error("Application source manifest must include the offline setup guide");
  if (!manifest.sourceFiles?.["scripts/machine-run.py"]) throw new Error("Application source manifest must include the machine runner");
  for (const name of ["scripts/business-agent.mjs", "scripts/pair-review-client.mjs", "scripts/antigravity-mcp.mjs", "scripts/install-antigravity-participant.mjs", "scripts/pair-antigravity-participant.mjs", "scripts/install-router.mjs"])
    if (!manifest.sourceFiles?.[name]) throw new Error("Application source manifest must include review client script " + name);
  for (const name of ["scripts/install-grok.mjs", "scripts/install-antigravity-queue.mjs", "scripts/antigravity-queue.mjs", "docs/native-connection.md", "docs/provider-interactions.md"])
    if (!manifest.sourceFiles?.[name]) throw new Error("Application source manifest must include provider helper " + name);
  for (const name of ["app/relay-recovery.mjs", "scripts/start-relay.ps1", "docs/native-quic.md"])
    if (!manifest.sourceFiles?.[name]) throw new Error("Application source manifest must include recovery component " + name);
  if (!manifest.sourceFiles?.["app/desktop.mjs"] || createHash("sha256").update(JSON.stringify(manifest.sourceFiles)).digest("hex") !== manifest.sourceSHA256) throw new Error("Application source manifest is absent or inconsistent");
  if (createHash("sha256").update(readFileSync(binary)).digest("hex") !== manifest.nodeSHA256) throw new Error("Bundled Node runtime hash differs from the preparation manifest");
  const quic = quicManifest(runtime, context.electronPlatformName);
  if (Object.entries(quic).some(([name, value]) => manifest.deviceQuic?.[name] !== value))
    throw new Error("Bundled QUIC helper or notices differ from the preparation manifest");
  for (const [relative, expected] of Object.entries(manifest.sourceFiles ?? {})) {
    // electron-builder deliberately rewrites package metadata and does not
    // ship the lockfile; application code/assets must match the observed bytes.
    if (["package.json", "package-lock.json"].includes(relative)) continue;
    if (createHash("sha256").update(readFileSync(join(app, relative))).digest("hex") !== expected) throw new Error("Packaged source changed after the build manifest was prepared: " + relative);
  }
  if (manifest.version !== JSON.parse(readFileSync(join(app, "package.json"), "utf8")).version)
    throw new Error("Packaged version differs from the preparation manifest");
  if (process.env.GITHUB_ACTIONS === "true" && (manifest.gitDirty || manifest.gitHead !== process.env.GITHUB_SHA))
    throw new Error("CI package requires a clean checkout of the workflow revision");
  for (const path of [join(app, "app", "desktop.mjs"), join(app, "ui", "index.html"), join(app, "assets", "agentspaces.png"), join(app, "LICENSE"), join(app, "NOTICE"), join(runtime, "NODE-LICENSE.txt")])
    if (!existsSync(path)) throw new Error("Required packaged application file is absent");
  for (const path of [".local", ".state", "sessions", "transcripts", "exports", "logs", ".env", "auth.json", "credentials.json"])
    if (existsSync(join(app, path))) throw new Error("Private state is present in packaged app contents");
  probeQuic(runtime);
  execFileSync(binary, ["--input-type=module", "-e", "await import('@agentspaces/client'); await import('node-pty'); await import('@modelcontextprotocol/sdk/server/mcp.js'); await import('@anthropic-ai/claude-agent-sdk');"], { cwd: app, stdio: "inherit", timeout: 20000 });
  // An installed desktop has Node and its own dependencies, but may have
  // neither npm nor a developer shell. Exercise the fresh connector with the
  // actual worker and a simulated provider in a disposable, empty account.
  const home = mkdtempSync(join(realpathSync(require("node:os").tmpdir()), "as-setup-proof-"));
  try {
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    for (const name of Object.keys(env)) if (/^(?:AGENTSPACES_|NODE_OPTIONS$|NODE_PATH$)/i.test(name)) delete env[name];
    const probe = { cwd: app, env, encoding: "utf8", timeout: 15000 };
    // Exercise path resolution from the installed application, including the
    // case-sensitive macOS Resources folder. Never accept fallback for this proof.
    execFileSync(binary, ["--input-type=module", "-e", `
      import { once } from 'node:events';
      import { createServer } from 'node:net';
      import { createSocket } from 'node:dgram';
      import { hostQuic, viewerQuic } from './app/device-quic.mjs';
      const signal = AbortSignal.timeout(28000), address = '127.0.0.1';
      const target = createServer(s => s.once('data', b => s.end(b)));
      target.listen(0, address);
      await once(target, 'listening');
      const udp = createSocket('udp4');
      udp.bind(0, address);
      await once(udp, 'listening');
      const port = udp.address().port;
      await new Promise(resolve => udp.close(resolve));
      let host, viewer, socket;
      try {
        host = await hostQuic({ address, port, target:target.address().port, signal });
        if (!host?.available) throw Error('Installed QUIC listener unavailable');
        viewer = viewerQuic({ address, port }, host.offer, async () => host.offer);
        async function echo(text) {
          while (!(socket = await viewer.connect())) {
            signal.throwIfAborted();
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          const reply = once(socket, 'data', {signal});
          socket.write(text);
          if ((await reply)[0].toString() !== text) throw Error('Installed QUIC echo failed');
          socket.destroy();
        }
        await echo('Q');
        const previous = host.offer;
        await host.close();
        host = await hostQuic({ address, port, target:target.address().port, signal });
        if (!host?.available || host.offer.token === previous.token) throw Error('Expected a fresh QUIC listener');
        await echo('R');
        console.log('Packaged QUIC verified before and after replacing the private loopback listener.');
      } finally {
        socket?.destroy();
        await viewer?.close();
        await host?.close();
        target.close();
      }
    `], { ...probe, timeout: 35000, stdio: "inherit" });
    for (const [script, option] of [["install-grok.mjs", "AGENTSPACES_STATE"], ["install-antigravity-queue.mjs", "--new-chats"]]) {
      const help = execFileSync(binary, [join(app, "scripts", script), "--help"], probe);
      if (!help.includes(option)) throw new Error("Packaged setup help unavailable for " + script);
    }
    execFileSync(binary, ["--input-type=module", "-e", "const m = await import('./scripts/antigravity-queue.mjs'); if (typeof m.queueClient !== 'function') throw Error('Missing queue client')"], probe);
    execFileSync(binary, ["--input-type=module", "-e", `
      const home = process.argv[1];
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import { execFileSync } from "node:child_process";
      import { NativeAutoInstaller, installOnCurrentHost } from "./app/native-auto-install.mjs";
      const fakeProvider = join(home, "synthetic-provider");
      const installer = new NativeAutoInstaller({ store: { data: {}, save() {} } }, {
        address: "http://127.0.0.1:1",
        sourceBindings: { issueDevice: scope => ({...scope, token: "a".repeat(64)}), device() {} },
        installLocal: options => installOnCurrentHost({
          ...options, home, resolveExecutable: () => fakeProvider,
          runCLI(binary, args, options) {
            if (binary === fakeProvider && args[0] === "mcp") return null;
            if (binary !== process.execPath || args[0] !== "--input-type=module")
              throw new Error("Packaged setup attempted to use an external package manager");
            return execFileSync(binary, args, options);
          }
        })
      });
      const installed = await installer.install({host:"local", provider:"codex"});
      const { ManagedNativeRuntime } = await import(pathToFileURL(installed.bootstrapPath).href);
      const helper = new ManagedNativeRuntime({configPath: installed.configPath});
      if (!(await helper.listTools()).some(tool => tool.name === "ensure_native_connection"))
        throw new Error("Packaged offline connector failed");
      await helper.close();
      console.log("Packaged connector starts offline without npm or a real provider.");
    `, home], { cwd: app, env, stdio: "inherit", timeout: 30000 });
  } finally { rmSync(home, { recursive: true, force: true }); }
  const jose = join(app, "node_modules", "jose");
  if (!manifest.sourceFiles["app/business-sealed.mjs"] || !existsSync(join(jose, "LICENSE.md")) ||
      JSON.parse(readFileSync(join(jose, "package.json"), "utf8")).version !== require("../package.json").dependencies.jose)
    throw new Error("Missing Business encryption, pinned JOSE dependency or its license");
  const businessHelp = execFileSync(binary, [join(app, "scripts", "business-agent.mjs"), "--help"],
    { cwd:app, encoding:"utf8", timeout:15000 });
  if (!businessHelp.includes("business_inbox")) throw new Error("Packaged Business client did not start");
  // Exercise the distributed runtime and dependency tree with ephemeral keys.
  const encryptionProof = [
    "import {makeKeys,sealContent,openContent,manifest} from './app/business-sealed.mjs';",
    "const sponsor=await makeKeys(),partner=await makeKeys();",
    "const context=manifest('https://project.example.invalid','fixture',1,'released','sponsor','sample','demo');",
    "const envelope=await sealContent(sponsor,context,{sponsor:sponsor.public,partner:partner.public},'packaged round trip');",
    "if(await openContent(partner,'partner',envelope,context,sponsor.public)!=='packaged round trip')throw Error('Packaged encryption verification failed');",
    "console.log('Packaged Business client and encrypted two-party round trip verified offline.');"
  ].join("\n");
  execFileSync(binary, ["--input-type=module", "-e", encryptionProof], { cwd:app, stdio:"inherit", timeout:15000 });
  const terminalProof = [
    "import pty from 'node-pty';",
    "import {join} from 'node:path';",
    "const marker='AGENTSPACES_PACKAGED_PTY_OK';",
    "const shell=process.platform==='win32'?join(process.env.SystemRoot||process.env.WINDIR,'System32','cmd.exe'):'/bin/sh';",
    "const child=pty.spawn(shell,process.platform==='win32'?['/d','/c','echo '+marker]:['-c','printf '+marker],{name:'xterm-256color',cols:80,rows:24,cwd:process.cwd(),env:process.env,...(process.platform==='win32'?{useConpty:true}:{})});",
    "await new Promise((resolve,reject)=>{let output='';const timer=setTimeout(()=>{child.kill();reject(Error('Packaged PTY proof timed out'));},8000);child.onData(data=>{output=(output+data).slice(-8192);});child.onExit(event=>{clearTimeout(timer);event.exitCode===0&&output.includes(marker)?resolve():reject(Error('Packaged PTY proof failed'));});});",
    "console.log('Packaged native PTY synthetic echo verified; no provider/model invoked.');",
    "process.exit(0);",
  ].join("\n");
  execFileSync(binary, ["--input-type=module", "-e", terminalProof], { cwd: app, stdio: "inherit", timeout: 12000 });
  const client = join(app, "node_modules", "@agentspaces", "client");
  for (const name of ["LICENSE", "NOTICE"]) if (!existsSync(join(client, name))) throw new Error("Upstream AgentSpaces " + name + " notice missing");
  if (!existsSync(join(resources, "notices", "CLAUDE-AGENT-SDK-README.md"))) throw new Error("Claude SDK redistribution terms missing");
  if (!existsSync(join(resources, "notices", "CLAUDE-AGENT-SDK-LICENSE.md"))) throw new Error("Claude SDK license notice missing");
  if (readdirSync(join(app, "node_modules", "@anthropic-ai")).some(name => name.startsWith("claude-agent-sdk-"))) throw new Error("Optional Claude native provider executables must not be bundled");
  console.log("Packaged Node runtime, addon ABI, dependencies, required notices and private-state exclusion verified.");
};
