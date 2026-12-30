import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const packagedRoot = fileURLToPath(new URL('../', import.meta.url));
const regular = path => {
  const stat = lstatSync(path, {throwIfNoEntry:false});
  return stat?.isFile() && stat.nlink === 1;
};

// Only the separate, already-provisioned Windows relay needs Task Scheduler.
// Normal paired devices supervise their own bundled helper on every platform.
export async function recoverManagedRelay({
  platform = process.platform, env = process.env, root = packagedRoot,
  exec = promisify(execFile), warn = console.warn,
} = {}) {
  if (platform !== 'win32' || basename(root) !== 'app' ||
      basename(dirname(root)).toLowerCase() !== 'resources' ||
      !isAbsolute(env.LOCALAPPDATA || '') || !isAbsolute(env.SystemRoot || '')) return 'skipped';
  try {
    const launcher = join(env.LOCALAPPDATA,'AgentSpacesFabric','native-relay','start-relay.ps1');
    if (!regular(launcher)) return 'skipped';
    const name = 'scripts/start-relay.ps1';
    const source = join(root,name);
    const manifest = join(root,'../runtime/build-manifest.json');
    if (!regular(source) || !regular(manifest)) throw Error();
    const build = JSON.parse(readFileSync(manifest,'utf8'));
    if (build.platform !== 'win32' || build.sourceFiles?.[name] !==
        createHash('sha256').update(readFileSync(source)).digest('hex')) throw Error();
    // Only run this build's installer. No command, path or arguments from
    // another device, the private relay or the scheduled task are executed.
    const program = join(env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const {stdout} = await exec(program, [
      '-NoLogo','-NoProfile','-NonInteractive','-File',source,'-InstallRecovery',
    ], {windowsHide:true, shell:false, maxBuffer:65536});
    const result = /^relay-recovery: (installed|repaired|current|skipped)$/.exec(stdout.trim());
    if (result) return result[1];
  } catch {
    // PowerShell diagnostics may contain private paths or identities.
  }
  warn('AgentSpaces could not verify the optional Windows relay schedule. Check the native QUIC guide.');
  return 'failed';
}
