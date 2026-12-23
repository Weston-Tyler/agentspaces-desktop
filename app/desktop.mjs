import { desktopUpdates } from './update-menu.mjs';
import { clientOnly, createCompanionPicker } from './companion-picker.mjs';
import { COMPANION_ROLE } from './remote-host.mjs';
import { app, dialog, clipboard, ipcMain, BrowserWindow, Tray, Menu, nativeImage, session, shell } from "electron";
import { startServer } from "./server.mjs";
import { resolveSavedCompanion } from "./companion-runtime.mjs";
import { refreshRouterAtStartup } from "./router-startup.mjs";
import { join, isAbsolute } from "node:path";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { addNativeToolPaths } from './native-tool-path.mjs';
app.setName("AgentSpaces Desktop");
if (app.isPackaged) {
  process.env.AGENTSPACES_NODE_BINARY = join(process.resourcesPath,'runtime',process.platform==='win32'?'node.exe':'node');
  process.env.PATH = join(process.resourcesPath,'runtime') + (process.platform==='win32'?';':':') + (process.env.PATH ?? '');
}
addNativeToolPaths();
if (process.platform === "win32") app.setAppUserModelId("com.agentspaces.desktop");
const desktopIcon = fileURLToPath(new URL("../assets/agentspaces.png", import.meta.url));
if (process.env.AGENTSPACES_DESKTOP_STATE) {
  mkdirSync(process.env.AGENTSPACES_DESKTOP_STATE, { recursive: true });
  app.setPath("userData", process.env.AGENTSPACES_DESKTOP_STATE);
}
let companion,
  window,
  tray,
  picker,
  quitting = false;
if (!app.requestSingleInstanceLock()) app.quit();
else {
  function showPicker() {
    void picker?.show().catch(() => dialog.showErrorBox('Connect another computer',
      'The connection window could not open. Check your Desktop installation.'));
  }
  app.on("second-instance", (_event, args) => {
    if (args.includes('--connect-computer') || !window) return showPicker();
    window?.show();
    window?.focus();
  });
  app
    .whenReady()
    .then(async () => {
      let hostRuntime;
      const pairHost=async body=>{
        if(!hostRuntime||COMPANION_ROLE==='client')return {unavailable:true};
        const {localDeviceControl}=await import('./local-device-control.mjs');
        return localDeviceControl(JSON.parse(readFileSync(hostRuntime,'utf8')),body);
      };
      picker = createCompanionPicker({pairHost,userData:app.getPath('userData'),BrowserWindow,ipcMain,clipboard,session});
      app.once('will-quit', () => picker.shutdown());
      const standalone = async () => {
        app.on('window-all-closed', () => app.quit());
        await picker.show();
      };
      // A standalone viewer must never create another owner, recover a stale
      // primary, or enroll the local machine as a workspace source.
      if (process.argv.includes('--connect-computer')) return standalone();
      const locationPath = join(app.getPath('userData'),'workspace-location.json');
      let savedRoot = null;
      if (existsSync(locationPath)) {
        try { const saved = JSON.parse(readFileSync(locationPath,'utf8')); if(saved.schema===1 && typeof saved.root==='string' && saved.root.length<4096 && isAbsolute(saved.root)) savedRoot=saved.root; } catch {}
      }
      const ownedRoot = process.env.AGENTSPACES_STATE ?? savedRoot ?? join(app.getPath('userData'),'workspace');
      const sourceRuntime = process.env.AGENTSPACES_STATE || savedRoot || app.isPackaged ? join(ownedRoot, "runtime.json") : fileURLToPath(new URL("../.local/runtime.json", import.meta.url));
      const sharedRuntime = process.env.AGENTSPACES_DESKTOP_RUNTIME ?? (!process.env.AGENTSPACES_DESKTOP_STATE && existsSync(sourceRuntime) ? sourceRuntime : null);
      if (sharedRuntime) {
        let saved;
        try {
          saved=await resolveSavedCompanion(sharedRuntime,{explicit:!!process.env.AGENTSPACES_DESKTOP_RUNTIME});
        } catch (error) {
          if (COMPANION_ROLE==='client') return standalone();
          throw error;
        }
        // An attached window does not own the headless background process.
        if (saved.status === 'attached') {
          hostRuntime=sharedRuntime;
          companion = { address: saved.address, close: async () => {} };
          refreshRouterAtStartup({ attached: true });
        }
      }
      if (clientOnly(COMPANION_ROLE,process.argv,!!companion)) return standalone();
      if (!companion) companion = await startServer({
        root: ownedRoot,
        port: 43127,
      });
      hostRuntime??=join(ownedRoot,'runtime.json');
      session.defaultSession.setPermissionRequestHandler((_w, _p, callback) =>
        callback(false),
      );
      const show = () => {
        if (!window) {
          window = new BrowserWindow({
            width: 1220,
            height: 830,
            minWidth: 720,
            minHeight: 540,
            title: "AgentSpaces Desktop",
            icon: desktopIcon,
            backgroundColor: "#f6f7f9",
            webPreferences: {
              nodeIntegration: false,
              contextIsolation: true,
              sandbox: true,
            },
          });
          window.setMenuBarVisibility(false);
          window.webContents.setUserAgent(window.webContents.getUserAgent()+' AgentSpacesLocal/1');
          window.loadURL(companion.address);
          window.webContents.setWindowOpenHandler(({ url }) => {
            try {
              if (url==='agentspaces://connect/') {
                showPicker();
                return {action:'deny'};
              }
              const target = new URL(url);
              const company = target.protocol === 'https:' && ['badmonkey.ai','www.badmonkey.ai'].includes(target.hostname);
              const project = target.protocol === 'https:' && target.hostname === 'github.com' && /^\/(?:badmonkeyai(?:\/|$)|Weston-Tyler\/agentspaces-desktop(?:\/|$))/.test(target.pathname);
              const setupGuide = target.protocol === 'https:' && ((target.hostname === 'antigravity.google' && target.pathname === '/docs/getting-started/') || (target.hostname === 'developers.openai.com' && target.pathname === '/codex/cli/') || (target.hostname === 'code.claude.com' && target.pathname === '/docs/en/setup'));
              if ((company || project || setupGuide) && !target.username && !target.password) void shell.openExternal(target.href);
            } catch {}
            return { action: 'deny' };
          });
          window.webContents.on("will-navigate", (event, url) => {
            if (new URL(url).origin !== companion.address)
              event.preventDefault();
          });
          window.on("close", (event) => {
            if (!quitting) {
              event.preventDefault();
              window.hide();
            }
          });
        }
        window.show();
        window.focus();
      };
      const pixels = Buffer.alloc(32 * 32 * 4);
      for (let y = 0; y < 32; y++)
        for (let x = 0; x < 32; x++) {
          const i = (y * 32 + x) * 4;
          const ink =
            x >= 6 &&
            x <= 25 &&
            ((y >= 7 && y <= 10) ||
              (y >= 14 && y <= 17) ||
              (y >= 21 && y <= 24));
          pixels.set(ink ? [240, 245, 255, 255] : [41, 73, 188, 255], i);
        }
      tray = new Tray(
        nativeImage.createFromBitmap(pixels, { width: 32, height: 32 }),
      );
      tray.setToolTip("AgentSpaces Desktop");
      let preparingUpdate = false;
      const showMessage = message => { void dialog.showMessageBox({type:'info',title:'Software updates',message}); };
      const updates = desktopUpdates({
        app, resources:process.resourcesPath, companion, ownedRoot,
        onChange:()=>setMenu(), showMessage,
      });
      // Quitting the tray is explicit. Timers, window close, messages, OS
      // shutdown and API traffic can never invoke the installer.
      const quitFromTray = async () => {
        if (preparingUpdate || quitting) return;
        if (updates.ready()) {
          preparingUpdate = true;
          try { if (!(await updates.prepareExit())) return; }
          catch { showMessage('The update could not be prepared. Desktop will stay open.'); return; }
          finally { preparingUpdate = false; }
        }
        app.quit();
      };
      function setMenu() {
        tray.setContextMenu(Menu.buildFromTemplate([
          { label: "Open companion", click: show },
          { label: "Connect another computer…", click: showPicker },
          updates.menu(),
          { type: "separator" },
          { label: updates.ready() ? "Quit and install update" : "Quit", click: quitFromTray },
        ]));
      }
      setMenu();
      updates.start();
      tray.on("click", show);
      show();
      if (process.env.AGENTSPACES_QA_SCREENSHOT) {
        window.webContents.once("did-finish-load", () =>
          setTimeout(async () => {
            const capture = await window.webContents.capturePage();
            writeFileSync(
              process.env.AGENTSPACES_QA_SCREENSHOT,
              capture.toPNG(),
            );
            console.log("Native shell render captured");
          }, 700),
        );
      }
      app.on("before-quit", (event) => {
        if (quitting) return;
        event.preventDefault();
        if (preparingUpdate) return;
        updates.close();
        quitting = true;
        companion.close().finally(() => app.quit());
      });
      app.on("window-all-closed", () => {});
    })
    .catch((error) => {
      console.error(error);
      app.quit();
    });
}
