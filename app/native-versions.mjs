import { REMOTE_HOST } from "./remote-host.mjs";
import { checkCodexProtocol } from './codex-protocol.mjs';

export const NATIVE_VERSION_PINS = Object.freeze({
  local: { codex: '0.162.0-alpha.2', claude: '2.1.113' },
  [REMOTE_HOST]: { codex: '0.162.0', claude: '2.1.283' },
});
const qualifiedVersions = {
  local: { codex: ['0.162.0-alpha.2', '0.162.0'], claude: ['2.1.113'] },
  [REMOTE_HOST]: { codex: ['0.161.0', '0.162.0'], claude: ['2.1.283'] },
};
export const observedVersion = output => /\b\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?\b/.exec(String(output ?? ''))?.[0] ?? null;
export const qualifiedNativeVersion = (host, provider, output) =>
  Object.hasOwn(qualifiedVersions,host) && Object.hasOwn(qualifiedVersions[host],provider) &&
  qualifiedVersions[host][provider].includes(observedVersion(output));
// Native login probes are separate from a read-only SDK contract. Never turn
// a CLI finding into a claim about account availability or MCP authority.
// The newer CLI was verified for fresh, ephemeral Linux reviews only.
const reviewedCodexLogins = process.platform === 'linux' ? ['0.173.0', '0.180.0'] : ['0.173.0'];
export const reviewedLoginVersion = (provider, output) =>
  (provider === 'claude' ? ['2.1.314', '2.1.316'] : provider === 'codex' ? reviewedCodexLogins : [])
    .includes(observedVersion(output));
export const nativeAdapterCompatible = tool => tool?.installed !== false &&
  (tool?.adapterCompatible === undefined ? tool?.versionMatches === true : tool.adapterCompatible === true);
export const nativeReadAdapterCompatible = tool => tool?.installed !== false &&
  (tool?.readAdapterCompatible === undefined ? nativeAdapterCompatible(tool) : tool.readAdapterCompatible === true);

async function probe(protocolCheck, host, options) {
  let verdict;
  try { verdict = await protocolCheck(host, options); }
  catch { return { compatible:false, status:'protocol-probe-unavailable' }; }
  if (verdict?.version !== undefined && verdict.version !== options.version)
    return { compatible:false, status:'protocol-version-mismatch' };
  // A daemon can prove loaded queue or side support independently. This
  // never enables cold resume or the full native interface.
  if (options.runningDaemon && verdict?.compatible === undefined &&
      (verdict?.loadedQueue === true || verdict?.sideChat?.compatible === true))
    verdict = {...verdict, compatible:false};
  if (typeof verdict?.compatible !== 'boolean' || (verdict.status !== undefined &&
      (verdict.compatible ? verdict.status !== 'protocol-compatible' :
        !['protocol-incompatible','protocol-probe-unavailable'].includes(verdict.status))))
    return { compatible:false, status:'protocol-verdict-invalid' };
  return verdict;
}

// The CLI and daemon can be upgraded independently. A CLI verdict can
// only describe a matching daemon; otherwise inspect the running binary.
export async function codexDaemonCapabilities(host, tool, userAgent, {protocolCheck=checkCodexProtocol}={}) {
  const version = observedVersion(userAgent), cliVersion = observedVersion(tool?.version);
  const result = (source, verdict, coldResume=false) => ({
    version, cliVersion, source, coldResume,
    queue:coldResume || verdict?.loadedQueue === true,
    steering:verdict?.steering?.compatible === true,
    sideChat:verdict?.sideChat?.compatible === true,
  });
  if (!version || tool?.installed === false || !Object.hasOwn(qualifiedVersions,host)) return result('unqualified');
  if (cliVersion === version && tool?.protocol?.version !== undefined && tool.protocol.version !== version)
    return result('unqualified');
  if (cliVersion === version && tool?.protocol)
    return result('matching-cli',tool.protocol,nativeAdapterCompatible(tool));
  if (cliVersion === version && nativeAdapterCompatible(tool))
    return result('matching-cli',null,true);
  const verdict=await probe(protocolCheck,host,{version,runningDaemon:true});
  const verified=verdict?.version===version &&
    (verdict.compatible === true || verdict.loadedQueue === true || verdict.sideChat?.compatible === true);
  return verified ? result('running-daemon-contract',verdict,verdict.compatible===true) : result('unqualified');
}

export async function nativeCompatibility(host, provider, output, { protocolCheck = checkCodexProtocol } = {}) {
  const version = observedVersion(output), versionMatches = qualifiedNativeVersion(host, provider, output);
  const knownHost = Object.hasOwn(qualifiedVersions, host);
  if (!knownHost || provider !== 'codex' || !version) {
    const sdk = knownHost && provider === 'claude';
    return {
      ...(sdk ? {readAdapterCompatible:true, readCompatibilityStatus:'pinned-sdk-interface-per-call-validation'} : {}),
      adapterCompatible:versionMatches, versionMatches, protocolCompatible:false,
      compatibilityStatus:versionMatches ? 'reviewed-version' : 'unsupported-version',
      ...(!versionMatches ? {fallback:sdk ? 'read-only-sdk-and-mcp' : 'mcp-only'} : {}),
    };
  }
  const protocol = await probe(protocolCheck, host, { version });
  const partial = protocol.loadedQueue === true || protocol.sideChat?.compatible === true;
  const adapterCompatible = protocol.compatible || (protocol.status === 'protocol-probe-unavailable' && versionMatches);
  return {
    adapterCompatible, versionMatches, protocolCompatible:protocol.compatible,
    compatibilityStatus:adapterCompatible ? protocol.compatible ? 'protocol-compatible' : 'reviewed-version' : protocol.status ?? 'protocol-incompatible',
    ...(!adapterCompatible ? {fallback:partial ? 'verified-native-features-and-mcp' : 'mcp-only'} : {}),
    protocol,
  };
}
