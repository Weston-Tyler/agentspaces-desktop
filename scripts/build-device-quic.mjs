// Build only from the product's module. The packaged helper never needs a Go
// installation, a module cache, a private profile or a provider installation.
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import packageContents from './package-contents.cjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'transport', 'device-quic');
const runtime = join(root, 'build', 'runtime');
const { assertRuntimeContents, quicBinary, quicLicenses, probeQuic } = packageContents;
const binary = quicBinary(process.platform);
mkdirSync(runtime, { recursive: true });
assertRuntimeContents(runtime, process.platform, { complete: false });

const env = {
  ...process.env, GOENV: 'off', GOFLAGS: '', GOWORK: 'off', CGO_ENABLED: '0',
  GOTOOLCHAIN: 'local', GOOS: process.platform === 'win32' ? 'windows' : process.platform,
  GOARCH: process.arch === 'x64' ? 'amd64' : process.arch,
};
function go(...args) {
  try {
    return execFileSync('go', args, { cwd: source, env, encoding: 'utf8', timeout: 300_000 }).trimEnd();
  } catch (error) {
    if (error.code === 'ENOENT') throw Error('Install Go matching transport/device-quic/go.mod to build the private pairing helper.');
    throw error;
  }
}

function notices() {
  const { GOROOT, GOVERSION } = JSON.parse(go('env', '-json', 'GOROOT', 'GOVERSION'));
  const licenses = [];
  function include(label, folder) {
    for (const name of ['LICENSE', 'PATENTS', 'NOTICE']) {
      const file = join(folder, name);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat && name !== 'LICENSE') continue;
      if (!stat?.isFile() || stat.size === 0 || stat.size > 1024 * 1024)
        throw Error('Missing or invalid ' + name + ' for ' + label);
      licenses.push(label + ' — ' + name + '\n\n' + readFileSync(file, 'utf8'));
    }
  }
  include('Go ' + GOVERSION, GOROOT);
  // Use the linked production graph for this OS. Never copy the module cache,
  // source directories, user paths or test-only dependencies into the release.
  const template = '{{with .Module}}{{if not .Main}}{{.Path}}\t{{.Version}}\t{{.Dir}}\t{{if .Replace}}replacement{{else}}pinned{{end}}{{end}}{{end}}';
  const rows = go('list', '-mod=readonly', '-deps', '-f', template, '.').split(/\r?\n/).filter(Boolean);
  for (const line of [...new Set(rows)].sort()) {
    const [name, version, folder, type] = line.split('\t');
    if (!name || !version || !folder || type !== 'pinned') throw Error('The QUIC release requires pinned Go modules.');
    include(name + ' ' + version, folder);
  }
  return licenses.join('\n');
}

const stage = mkdtempSync(join(dirname(runtime), 'quic-build-'));
try {
  const text = notices();
  go('mod', 'verify');
  go('build', '-mod=readonly', '-trimpath', '-buildvcs=false', '-ldflags=-s -w', '-o', join(stage, binary), '.');
  probeQuic(stage);
  writeFileSync(join(stage, quicLicenses), text, { flag: 'wx' });
  for (const name of [binary, quicLicenses]) renameSync(join(stage, name), join(runtime, name));
  console.log('Built private pairing helper and dependency notices for ' + process.platform + '/' + process.arch);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
