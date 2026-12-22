import { refreshManagedRouter } from './router-install.mjs';

// Only a live primary or a window which verified its companion reaches here.
// The local build supplies the text. An attached peer never supplies a path.
export function refreshRouterAtStartup(
  { attached = false, liveDiscovery, port, provided, allowDemo, fixture },
  { env = process.env, refresh = refreshManagedRouter, warn = console.warn } = {},
) {
  if ((!attached && (!liveDiscovery || !port || provided || allowDemo || fixture)) ||
      env.NODE_TEST_CONTEXT || env.AGENTSPACES_QA_SCREENSHOT ||
      env.AGENTSPACES_CLIENT_CHECK || env.AGENTSPACES_DESKTOP_STATE) {
    return { status: 'skipped' };
  }
  try {
    const { status } = refresh();
    if (status !== 'preserved') return { status };
  } catch {
    // Local configuration errors can contain private paths or file contents.
  }
  warn('AgentSpaces kept the existing router. Use Settings → Agent router instructions to preview a guide update.');
  return { status: 'preserved' };
}
