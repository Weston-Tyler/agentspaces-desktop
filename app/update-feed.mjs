// No network or credentials. The distribution's trusted public key is never
// learned from a response, redirect, mutable workspace or environment variable.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream, lstatSync, readFileSync } from 'node:fs';

export const artifactSuffix = platform => ({linux:'.tar.gz',win32:'.exe',darwin:'.dmg'})[platform];
export const maxArtifactSize = 1024 * 1024 * 1024;
const invalid = () => { throw Error('Invalid update metadata'); };
function exact(object, names) {
  if (!object || Array.isArray(object) || typeof object !== 'object' ||
      Object.keys(object).sort().join(' ') !== [...names].sort().join(' ') ||
      names.some(key=>!Object.hasOwn(object,key))) invalid();
}
function secureAddress(raw) {
  if (typeof raw !== 'string' || raw.length>2048 || !raw.startsWith('https://')) invalid();
  const url = new URL(raw);
  if (!url.hostname || url.href !== raw || url.username || url.password || url.search || url.hash) invalid();
  return url;
}
export function checkPolicy(policy,platform) {
  const optional = platform==='linux' && !Object.hasOwn(policy,'publisher');
  exact(policy,['schema','feed','channel','publicKey',...(optional?[]:['publisher'])]);
  if (policy.schema!==1 || !['stable','preview'].includes(policy.channel) ||
      !['linux','win32','darwin'].includes(platform)) invalid();
  secureAddress(policy.feed);
  if (typeof policy.publicKey!=='string' || !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\s*$/.test(policy.publicKey) ||
      createPublicKey(policy.publicKey).asymmetricKeyType!=='ed25519') invalid();
  if (platform==='win32' && (typeof policy.publisher!=='string' || !/^[a-fA-F0-9]{64}$/.test(policy.publisher))) invalid();
  if (platform==='darwin' && (typeof policy.publisher!=='string' || !/^[A-Z0-9]{10}$/.test(policy.publisher))) invalid();
  if (platform==='linux' && !optional && policy.publisher!==null) invalid();
  return Object.freeze({...policy});
}
export function readUpdatePolicy(path,platform=process.platform) {
  const stat=lstatSync(path);
  if(!stat.isFile()||stat.size>8192) invalid();
  return checkPolicy(JSON.parse(readFileSync(path,'utf8')),platform);
}
function parseVersion(value){
  const m=typeof value==='string' && /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})(?:-(alpha|beta|rc)\.(0|[1-9]\d{0,7}))?$/.exec(value);
  if(!m) invalid();
  return [+m[1],+m[2],+m[3],['alpha','beta','rc',undefined].indexOf(m[4]),+(m[5]??0)];
}
export function compareVersion(a,b) {
  const left=parseVersion(a),right=parseVersion(b);
  for (const [i,value] of left.entries()) if(value!==right[i])return value-right[i];
  return 0;
}
function decode(value,limit) {
  if(typeof value!=='string'||value.length>limit)invalid();
  const bytes=Buffer.from(value,'base64');
  if(bytes.toString('base64')!==value)invalid();
  return bytes;
}
export function verifyRelease(policy,envelope,{platform,arch,now=Date.now()}) {
  checkPolicy(policy,platform);
  exact(envelope,['payload','signature']);
  const payload=decode(envelope.payload,16384),signature=decode(envelope.signature,128);
  if (signature.length!==64 || !verify(null,payload,policy.publicKey,signature)) throw Error('Update signature rejected');
  const release=JSON.parse(payload.toString('utf8'));
  exact(release,['schema','product','version','channel','sequence','platform','arch','issuedAt','expiresAt','size','sha256','url','stateSchema']);
  if (release.schema!==1 || release.product!=='com.agentspaces.desktop' || release.stateSchema!==1 ||
      release.platform!==platform || !['x64','arm64'].includes(arch) || release.arch!==arch || release.channel!==policy.channel ||
      !Number.isSafeInteger(release.sequence) || release.sequence<1 ||
      !Number.isSafeInteger(release.size) || release.size<1 || release.size>maxArtifactSize ||
      typeof release.sha256!=='string'|| !/^[0-9a-f]{64}$/.test(release.sha256) ||
      !Number.isSafeInteger(release.issuedAt) || !Number.isSafeInteger(release.expiresAt) ||
      release.issuedAt>now+300000 || release.expiresAt<=now || release.issuedAt>=release.expiresAt ||
      release.expiresAt-release.issuedAt>31*86400000) invalid();
  const target=secureAddress(release.url);
  if(target.origin!==secureAddress(policy.feed).origin || target.href===policy.feed || !target.pathname.endsWith(artifactSuffix(platform))) invalid();
  if(parseVersion(release.version)[3]!==3 && policy.channel==='stable')invalid();
  return Object.freeze(release);
}
export async function sha256File(path,expectedSize) {
  const file=lstatSync(path);
  if (!file.isFile()||file.nlink!==1||file.size!==expectedSize||file.size>maxArtifactSize) throw Error('Invalid installer size or type');
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(path))hash.update(chunk);
  return hash.digest('hex');
}
