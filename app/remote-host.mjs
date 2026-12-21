import { homedir } from 'node:os';
import { readFileSync, lstatSync, existsSync } from "node:fs";
import { isAbsolute, dirname, join } from "node:path";
// Identity is part of durable source IDs, grants and native delivery receipts.
// Configure it before startup; changing an existing identity is not a migration.
export function remoteHostConfiguration(env = process.env, home = homedir()) {
  let saved = {};
  const defaultPath = join(home, '.agentspaces-desktop', 'host.json');
  const configuredPath = env.AGENTSPACES_HOST_CONFIG || (existsSync(defaultPath) ? defaultPath : undefined);
  if (configuredPath) {
    const path = configuredPath;
    if (!isAbsolute(path)) throw new Error('Remote host config requires an absolute private file');
    for (let part = path; ; part = dirname(part)) {
      const stat = lstatSync(part);
      if (stat.isSymbolicLink()) throw new Error('Remote host config refuses linked paths');
      if (part === path && (!stat.isFile() || stat.size > 4096 || process.platform !== 'win32' && ((stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid()))) throw new Error('Remote host config requires an owner-private file');
      if (dirname(part) === part) break;
    }
    saved = JSON.parse(readFileSync(path, 'utf8'));
    if (!saved || saved.schema !== 1 || Object.keys(saved).some(key => !['schema', 'remoteHost', 'sshAlias', 'localSshAlias', 'localPlatform', 'companionHost', 'companionRole'].includes(key))) throw new Error('Invalid remote host configuration schema');
  }
  const remoteHost = env.AGENTSPACES_REMOTE_HOST || (saved.remoteHost ?? 'remote');
  const sshAlias = env.AGENTSPACES_SSH_ALIAS || (saved.sshAlias ?? remoteHost);
  const valid = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value) && value !== 'local';
  if (!valid(remoteHost) || !valid(sshAlias)) throw new Error('Invalid remote host configuration; use a non-local host label or SSH config alias');
  const localSshAlias = env.AGENTSPACES_LOCAL_SSH_ALIAS || saved.localSshAlias;
  const localPlatform = env.AGENTSPACES_LOCAL_PLATFORM || saved.localPlatform;
  if (localSshAlias !== undefined && !valid(localSshAlias)) throw new Error('Invalid local execution SSH alias');
  if (localPlatform !== undefined && !['win32', 'linux', 'darwin'].includes(localPlatform)) throw new Error('Invalid local source platform');
  if (localSshAlias && !localPlatform) throw new Error('Relocated local sources require their original platform');
  const companionRole = env.AGENTSPACES_COMPANION_ROLE || saved.companionRole;
  if (companionRole !== undefined && !['primary','client'].includes(companionRole)) throw new Error('Invalid companion role');
  const companionHost = env.AGENTSPACES_COMPANION_HOST || saved.companionHost;
  if (companionHost !== undefined && !['local', remoteHost].includes(companionHost)) throw new Error('Invalid companion host identity');
  if (companionHost === remoteHost && (!localSshAlias || !localPlatform)) throw new Error('Relocated companion requires original local source routing');
  return Object.freeze({ remoteHost, sshAlias, ...(companionRole ? {companionRole} : {}), ...(companionHost ? {companionHost} : {}), ...(localSshAlias ? {localSshAlias} : {}), ...(localPlatform ? {localPlatform} : {}) });
}
const configured = remoteHostConfiguration();
export const REMOTE_HOST = configured.remoteHost;
export const SSH_ALIAS = configured.sshAlias;
export const COMPANION_SOURCE_HOST = configured.companionHost ?? 'local';
export const COMPANION_ROLE = configured.companionRole ?? 'primary';
export const LOCAL_SOURCE_PLATFORM = configured.localPlatform ?? null;
// Source labels remain durable identities even when the companion moves.
export function executesHere(host) {
  if (!['local', REMOTE_HOST].includes(host)) throw new Error('Unsupported execution host');
  return host === (configured.companionHost ?? 'local') && (host !== 'local' || !configured.localSshAlias);
}
export function sshAliasForHost(host) {
  if (host === REMOTE_HOST) return SSH_ALIAS;
  if (host === 'local' && configured.localSshAlias) return configured.localSshAlias;
  throw new Error('Source host has no SSH execution route');
}

export function assertSavedHostIdentity(settings, index) {
  const hosts = [...(settings.desktopPreferences?.hosts ?? []), ...(index?.fixture ? [] : index?.profile?.hosts ?? [])];
  const retained = [
    ...Object.values(settings.nativeRegistrationDevices ?? {}),
    ...Object.values(settings.nativeSourceBindings ?? {}).map(binding => binding.identity),
    ...Object.values(settings.codexDiscussionNativeReceipts ?? {}),
    ...Object.values(settings.codexDiscussionProofs ?? {}),
    ...(settings.discussions ?? []).flatMap(room => room.members ?? []),
    ...(index?.fixture ? [] : index?.sessions ?? []),
    settings.participantBridge,
  ];
  for (const record of retained) if (record && !record.fixture && record.host !== undefined) hosts.push(record.host);
  if (hosts.some(host => host !== 'local' && host !== REMOTE_HOST)) throw new Error('Saved remote host identity differs from startup configuration. Set AGENTSPACES_REMOTE_HOST or AGENTSPACES_HOST_CONFIG to retain the existing identity; no state migration was performed.');
}
