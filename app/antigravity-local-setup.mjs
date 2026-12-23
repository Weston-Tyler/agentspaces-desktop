// Local, owner-initiated first pairing. Only the bundled helpers are executed.
// Known user installations provide pins. Never use PATH or browser-selected files.
import { execFile } from 'node:child_process';
import { accessSync, constants, lstatSync, readFileSync, realpathSync, unlinkSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { undoFreshParticipant } from '../scripts/install-antigravity-participant.mjs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertUnlinkedParents } from './native-connections.mjs';
import { linuxHubInstallation } from './antigravity-hook.mjs';
import { readDeviceConfig } from './native-session-hook.mjs';
import { executesHere } from './remote-host.mjs';

const win = process.platform === 'win32';
const deviceFile = () => join(homedir(), '.agentspaces-desktop-native', 'automatic', 'antigravity', 'device.json');
const pairing = fileURLToPath(new URL('../scripts/pair-antigravity-participant.mjs', import.meta.url));
const installer = fileURLToPath(new URL('../scripts/install-antigravity-participant.mjs', import.meta.url));
const node = process.versions.electron ? join(process.resourcesPath, 'runtime', win ? 'node.exe' : 'node') : process.execPath;
const blocked = 'Check the Antigravity installation and private settings on this computer.';
const result = (status, detail, surfaces = [], paired = false) =>
  ({status, available:status === 'available', detail, installed:surfaces.length > 0, surfaces, paired});

function inspectPin(path) {
  assertUnlinkedParents(dirname(path));
  const stat = lstatSync(path, {throwIfNoEntry:false, bigint:true});
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1n ||
      (!win && (Number(stat.uid) !== process.getuid() || (stat.mode & 0o022n)))) throw Error(blocked);
  accessSync(path, constants.X_OK);
  const {dev,ino,size,mtimeNs,ctimeNs} = stat;
  return {path:realpathSync.native(path),dev,ino,size,mtimeNs,ctimeNs};
}

// https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli
// The desktop app also installs a CLI under .gemini. Never pin a generic
// language_server found elsewhere or without its companion application.
// Kept separate from the UI result, which contains no executable paths.
export function antigravityBinaries(platform = process.platform) {
  const home = homedir(), windows = platform === 'win32';
  const local = join(home,'AppData','Local');
  const pins = [
    inspectPin(windows ? join(local,'agy','bin','agy.exe') : join(home,'.local','bin','agy')),
    inspectPin(join(home,'.gemini','bin',windows ? 'agy.exe' : 'agy')),
  ].filter(Boolean);
  const surfaces = pins.length ? ['cli'] : [];
  if (platform==='linux') {
    const hub=linuxHubInstallation();
    if(hub){
      const server=inspectPin(hub.path);
      if(!server||server.dev!==hub.dev||server.ino!==hub.ino)throw Error(blocked);
      pins.push(server);
      surfaces.push('app');
    }
  }
  if (windows) {
    const base = join(local,'Programs','Antigravity');
    const app = inspectPin(join(base,'Antigravity.exe'));
    const server = inspectPin(join(base,'resources','bin','language_server.exe'));
    if (app && server) {
      pins.push(app,server);
      surfaces.push('app');
    }
  }
  return {surfaces,pins};
}

export function localAntigravityStatus({sourceBindings} = {}) {
  if (!['win32','linux'].includes(process.platform) || !executesHere('local'))
    return result('unsupported','Automatic Antigravity setup needs a local Windows or Linux companion.');
  try {
    const config = deviceFile();
    assertUnlinkedParents(dirname(config));
    const {surfaces} = antigravityBinaries(), file = lstatSync(config,{throwIfNoEntry:false});
    if (sourceBindings?.hasLocalAntigravityDevice() || file) {
      // Presence only. Status checks never read keys or start a provider.
      let paired = false;
      if (sourceBindings && file?.isFile() && file.nlink === 1) {
        try { paired = sourceBindings.hasLocalAntigravityDevice(sourceBindings.profile()); }
        catch { /* An inactive workspace cannot confirm this pairing. */ }
      }
      return result('existing','A pairing record already exists. Check the connection inside your Antigravity chat.',surfaces,paired);
    }
    if (!surfaces.length) return result('missing','Install Antigravity in its standard location, then check again.');
    return result('available','Add the participant tools and check for messages during normal turns. Idle chats stay asleep.',surfaces);
  } catch { return result('blocked',blocked); }
}

function run(script, args, input = '') {
  return new Promise((resolve, reject) => {
    const env = {...process.env};
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    const child = execFile(node, [script,...args], {
      env, timeout:60000, maxBuffer:8192, windowsHide:true, encoding:'utf8',
    }, (error, stdout) => error ? reject(Error(blocked)) : resolve(stdout.trim()));
    // The registration capability only crosses an anonymous pipe, never argv.
    child.stdin.on('error', () => reject(Error(blocked)));
    child.stdin.end(input);
  });
}

export async function installLocalAntigravity({sourceBindings,address}) {
  const status = localAntigravityStatus({sourceBindings});
  if (!status.available) throw Error(status.detail);
  const config = deviceFile();
  let staged, rollback;
  try {
    const profile = structuredClone(sourceBindings.profile());
    if (!profile.hosts.includes('local') || address !== sourceBindings.address) throw Error(blocked);
    const selected = antigravityBinaries();
    if (!selected.pins.length || !isDeepStrictEqual(selected.surfaces,status.surfaces)) throw Error(blocked);
    const [nativeExecutable,...nativeExecutables] = selected.pins.map(pin=>pin.path);
    const nativeArgs = selected.pins.flatMap(pin=>['--native',pin.path]);
    const unchanged = () => isDeepStrictEqual(antigravityBinaries(),selected);
    const hookKey = await run(pairing,['--prepare']);
    if (!isDeepStrictEqual(sourceBindings.profile(),profile) || !unchanged()) throw Error(blocked);
    await sourceBindings.pairFirstLocalAntigravity(hookKey, async device => {
      if (!unchanged()) throw Error(blocked);
      const authority = new URL(address).host;
      await run(pairing,['--accept','--address',address,...nativeArgs],
        JSON.stringify({...device,hookKey,authority}));
      const saved = await readDeviceConfig(config);
      if (!isDeepStrictEqual(saved,{...device, schemaVersion:1, address, authority,
          nativeExecutable, nativeExecutables})) throw Error(blocked);
      staged = Buffer.from(JSON.stringify(saved));
      if (!unchanged()) throw Error(blocked);
      const reply = JSON.parse(await run(installer,['--config',config,'--room-tools','--inbox','--new-only','--install']));
      rollback = reply.rollback;
      if (reply.status !== 'installed' || reply.nativeSessionsRestarted !== false ||
          !isDeepStrictEqual(await readDeviceConfig(config),saved) || !unchanged()) throw Error(blocked);
    });
  } catch {
    if (staged) {
      try {
        // A concurrent replacement of this device also owns its settings.
        await readDeviceConfig(config);
        if (readFileSync(config).equals(staged)) {
          if (rollback) undoFreshParticipant(rollback);
          if (readFileSync(config).equals(staged)) unlinkSync(config);
        }
      } catch { /* Preserve inaccessible or concurrently edited settings. */ }
    }
    throw Error('Antigravity setup could not finish. Review the local participant settings and try again.');
  }
  return {status:'installed', surfaces:status.surfaces, nativeSessionsRestarted:false, liveConnectionVerified:false,
    detail:'Connector installed. Ask your Antigravity chat to check its AgentSpaces connection. Messages are checked during a turn.'};
}
