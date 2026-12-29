const { lstatSync, readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const quicBinary = platform => platform === 'win32' ? 'device-quic.exe' : 'device-quic';
const quicLicenses = 'DEVICE-QUIC-LICENSES.txt';
const protocol = 'agentspaces-device-quic/1';

function quicManifest(directory, platform) {
  const hash = name => createHash('sha256').update(readFileSync(join(directory, name))).digest('hex');
  return { protocol, binarySHA256: hash(quicBinary(platform)), licensesSHA256: hash(quicLicenses) };
}

function probeQuic(directory) {
  const actual = execFileSync(join(directory, quicBinary(process.platform)), ['--version'],
    { encoding: 'utf8', timeout: 10_000, windowsHide: true });
  if (actual.trim() !== protocol) throw Error('Incompatible private pairing QUIC protocol');
}

// Reject rather than deleting unexpected files: a build must never scoop up
// old private material or follow a link while preparing redistributable bytes.
function assertRuntimeContents(directory, platform, { complete = true } = {}) {
  if (!['linux', 'win32', 'darwin'].includes(platform)) throw new Error('Unsupported bundled runtime platform');
  const root = lstatSync(directory);
  if (root.isSymbolicLink() || !root.isDirectory()) throw new Error('Bundled runtime must be a real directory');
  const expected = new Set([platform === 'win32' ? 'node.exe' : 'node', 'NODE-LICENSE.txt', 'build-manifest.json', quicBinary(platform), quicLicenses]);
  const names = readdirSync(directory);
  for (const name of names) {
    if (!expected.has(name)) throw new Error('Bundled runtime contains an unexpected entry');
    const stat = lstatSync(join(directory, name));
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) throw new Error('Bundled runtime entries must be unlinked regular files');
  }
  if (complete && expected.size !== names.length) throw new Error('Bundled runtime is missing required files');
}

module.exports = { assertRuntimeContents, quicBinary, quicLicenses, quicManifest, probeQuic };
