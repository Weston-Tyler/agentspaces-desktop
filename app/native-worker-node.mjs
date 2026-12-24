import { join } from 'node:path';

// In an installed Desktop, execPath launches the GUI. Resolve the packaged
// worker at call time, preserving the current executable for standalone Node.
export function nativeWorkerNode() {
  if (!process.versions.electron || process.defaultApp) return process.execPath;
  return join(process.resourcesPath, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
}
