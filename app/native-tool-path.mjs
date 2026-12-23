import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';

// Discover executable locations only; never inspect provider authentication or
// conversation files. A packaged/background process lacks IDE-injected PATH.
export function addNativeToolPaths({ home = homedir(), platform = process.platform, environment = process.env, stat = statSync } = {}) {
  if (platform === 'darwin' || platform === 'linux') {
    // Desktop launchers do not generally read shell profiles. Keep the owner's
    // selected commands first and add only known, absolute installation folders.
    // This function is also serialized for native execution, so keep it self-contained.
    const previous = (environment.PATH ?? '').split(delimiter).filter(Boolean);
    const candidates = ['/usr/bin', '/bin'];
    if (typeof home === 'string' && /^(?:\/|[A-Za-z]:[\\/])/.test(home) && !home.includes(delimiter))
      candidates.push(join(home, '.local', 'bin'));
    candidates.push(platform === 'darwin' ? '/opt/homebrew/bin' : '/home/linuxbrew/.linuxbrew/bin', '/usr/local/bin');
    if (platform === 'linux') candidates.push('/snap/bin');
    const found = [];
    for (const directory of candidates) {
      if (previous.includes(directory)) continue;
      try { if (stat(directory).isDirectory()) found.push(directory); } catch { /* Missing or inaccessible. */ }
    }
    if (found.length) environment.PATH = [...previous, ...found].join(delimiter);
    return found;
  }
  if (platform !== 'win32' || !home || home.includes(delimiter)) return [];
  const directories = [], root = join(home, 'AppData', 'Local', 'OpenAI', 'Codex', 'bin');
  try {
    const candidates = [];
    for (const name of readdirSync(root)) {
      const path = join(root, name, 'codex.exe');
      try {
        const info = stat(path);
        if (info.isFile()) candidates.push({path, updated:info.mtimeMs});
      } catch { /* Native app updates can remove old versions between checks. */ }
    }
    candidates.sort((a,b) => b.updated - a.updated);
    if(candidates.length) directories.push(dirname(candidates[0].path));
  } catch { /* The app is optional. */ }
  for (const path of [join(home,'.local','bin'), join(home,'AppData','Roaming','npm')]) {
    try { if (stat(path).isDirectory()) directories.push(path); } catch { /* Optional. */ }
  }
  if (directories.length) {
    // Preserve Windows' preferred entry order across repeated setup checks.
    const key = path => path.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
    const preferred = new Set(directories.map(key));
    const previous = (environment.PATH ?? environment.Path ?? '').split(delimiter);
    environment.PATH = [...directories, ...previous.filter(path => path && !preferred.has(key(path)))].join(delimiter);
  }
  return directories;
}
