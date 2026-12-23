# Install AgentSpaces Desktop

AgentSpaces Desktop is built on [AgentSpaces by Bad Monkey](https://www.badmonkey.ai/agentspaces/). Its Apache 2.0 license and attribution notice accompany each package; dependencies retain their own notices and terms.

Windows releases provide `AgentSpaces-Desktop-Setup-<version>-x64.exe`. Run it under your normal account. The per-user NSIS installer adds AgentSpaces Desktop to Start/search, creates a desktop shortcut, and registers an uninstaller in Settings → Apps → Installed apps (Apps & Features). It does not require administrator access. Uninstalling preserves application data. Setup and uninstall refuse to proceed while a process is running from the installation directory. They never stop or force-kill AgentSpaces or native work. Finish active work, quit the tray application, and stop the companion before upgrading; silent setup returns a nonzero exit code while busy.

The original alpha.4 installers are unsigned and have no automatic update channel. A signed build can include a pinned [automatic update service](automatic-updates.md). Existing preview installations need a separately verified installer first. Download version-specific artifacts from [v0.1.0-alpha.4](https://github.com/Weston-Tyler/agentspaces-desktop/releases/tag/v0.1.0-alpha.4) or [all GitHub releases](https://github.com/Weston-Tyler/agentspaces-desktop/releases); verify the supplied SHA-256 checksum before installation. Publication and package construction do not establish platform/native acceptance or a production release.

The companion is licensed under [Apache 2.0](../LICENSE) and built on [AgentSpaces](https://www.badmonkey.ai/agentspaces/) by [BadMonkey](https://www.badmonkey.ai/). Preserve the application's and bundled components' notices. See [brand and attribution](brand-and-attribution.md) for upstream links and repository ownership.

Linux releases provide `AgentSpaces-Desktop-<version>-linux-x64.tar.gz`. Extract the archive, then run its bundled Node runtime:

~~~bash
./resources/runtime/node ./resources/app/scripts/install-linux.mjs
~~~

This copies the application to `~/.local/opt/agentspaces-desktop/<version>` and installs a launcher in the user's applications menu. It uses the normal desktop sandbox. Linux desktop/provider parity still requires platform acceptance; archive creation alone does not establish that qualification. To remove a version, remove its installation directory; remove the `com.agentspaces.desktop.desktop` launcher to remove the menu entry. Application data remains separate.

On macOS, use a signed, notarized disk image for your processor. Verify the publisher in the system prompt, then copy AgentSpaces Desktop into Applications. Keep Gatekeeper enabled. Availability depends on the published release.

All packages bundle a Node.js 24 worker runtime and its license. The read-only Claude SDK JavaScript is included with its notices; its optional native inference executables are excluded. Existing Codex and Claude binaries, account sign-in, permission prompts, and provider data remain native installations under the user's account. The installer does not bundle credentials or private application state. Native provider tools and sign-in must be available. Local use requires no SSH configuration. A remote host is optional and needs its own SSH setup.

## Connect another computer

Choose one computer to keep your workspace online. Start the companion there and leave that computer awake. The desktop window on it can stay closed. For everyday use on one computer, skip these steps.

1. On the computer you have with you, open **Set up apps** or the Desktop tray menu. Select **Connect another computer**. You can also launch Desktop with `--connect-computer` to open only the connection window.
2. Enter the host’s DNS name or your existing SSH alias, such as `office`. You can also paste `agentspaces://connect/office` into this box. **Review address** shows the destination before anything connects. **Copy link** copies only the name. Keep that name private.
3. Confirm you own and trust the host. Choose **Remember this computer** if you want to save its address here, then **Connect**. Your workspace opens in a separate window. **Forget** removes the saved address. Saved addresses never start a connection automatically.
4. Use the remote window to read the digest, open group chats, ask questions or check the board. Sending messages or asking a provider can use your existing allowance. Manage sign-ins, setup, permissions, terminals, machine reservations, verified approvals and updates on the host. Close the remote window to disconnect. The host and its work continue.

**Before connecting** both devices need a network route, such as an existing private network or Tailscale. The viewer uses OpenSSH and needs a previously verified SSH host key, passwordless or agent-backed SSH sign-in and permission to forward to the host’s loopback port 43127. If the identity changes, check it with the host administrator before trying again. Never paste a password, account name, private key or SSH command into the box.

The link is a locator to paste into Desktop. It grants no access and creates no public listing, invite or internet listener. Anyone using this connection needs trusted owner-level access to the other computer. Keep the companion bound to loopback. Do not publish its port through a public proxy. A public AgentSpaces group discovery beacon serves a different purpose.

A configured client with an unavailable companion opens the picker and leaves the existing workspace in place. If a connection drops during a send, check the room or board before trying again. The link does not replay the request. Connecting this way opens another workspace without merging histories, switching the primary or enrolling agents.

## Build from source

Build on the target Windows/Linux x64 host using Node.js 24.15.0 or newer within the 24.x line. Install the pinned dependencies with `npm ci`, then run `npm run check` and `npm test`. `npm run package:win` creates the Windows installer; `npm run package:linux` creates the Linux archive; `npm run package:dir` creates an unpacked package for acceptance tests. Artifacts are written to `dist/`. These development commands do not publish artifacts. For distribution, use the [protected signed build and verification procedure](signed-installers.md).

If a development checkout borrows `node_modules` through a junction, preserve that junction and install build tools into a separate owned directory. Set `AGENTSPACES_PACKAGER_CLI` to that directory's absolute `node_modules/electron-builder/cli.js` path. The wrapper checks its exact repository pin before building; installing dependencies through a shared junction would change the original checkout.

For deployment from an existing source installation, keep its owned workspace directory and set the installed desktop's user-data `workspace-location.json` to `{ "schema": 1, "root": "<absolute existing workspace directory>" }` before first launch. Stop the old owned desktop shell and companion before starting the installed application. The same workspace retains groups, grants, source bindings, delivery receipts, and owner access; provider account files remain in the native tools' existing locations. Do not include this pointer or runtime state in a release artifact.

The build uses electron-builder 26.17.0 and defaults to compression level 3 for short build times. The package is unpacked (`asar: false`) so native connectors and the terminal worker run under the bundled Node runtime. Electron rebuilding is disabled because `node-pty` belongs to that worker's Node ABI. Preparation records source and runtime SHA-256 hashes and checks the addon and AgentSpaces binding; the packaged application is checked again for exact application bytes, required imports, license notices, and private-state exclusion. Build each platform separately; copying a platform's `node_modules` to the other platform is unsupported.

Official references: [electron-builder release](https://github.com/electron-userland/electron-builder/releases/tag/electron-builder%4026.17.0), [NSIS options](https://www.electron.build/v26/docs/nsis/), [package contents and native rebuilding](https://www.electron.build/v26/docs/configuration/), [Linux packaging](https://www.electron.build/v26/docs/linux/).

## Remote SSH setup and upgrading older previews

The supported remote host uses the generic SSH alias `remote`. Configure that alias in your own SSH configuration with your chosen host and user; no personal host address, username, key or password is distributed with the application. Confirm `ssh remote` works before connecting the remote tools. Native logins stay on that host.

A new setup uses the generic `remote` alias. Existing setups retain their current host identity through the private `~/.agentspaces-desktop/host.json` file; no such file is distributed. Keep the same private workspace and back it up before upgrading. If startup reports a host-identity mismatch, preserve the state and configure the existing identity rather than renaming saved records. Before an upgrade, run the private-copy preflight described in [maintenance](maintenance.md#updates-without-cancelling-native-work). Unknown native outcomes remain unresolved and are never blindly replayed.

## First run on a new computer

### Current source build

On a fresh local workspace, open Desktop from the installed shortcut. Sign in to your AI app as usual. Desktop never needs your provider password.

1. **Choose your first app.** On Windows and Linux, Desktop looks for Codex, Claude Code and supported local Antigravity installations. If your app is missing, use its install link, then choose **Check again**. **I use another app** opens Connections to show what each client supports.
2. **Review sharing.** Select **Set up** beside one app. **Allow and connect** lets eligible chats in that app share work locally and installs the connector. Blocked chats stay blocked. Setup leaves file indexing off and sends no messages. If installation fails, the sharing choice may already be saved. Review it in **Connected work** before retrying.
3. **Check a chat.** In that app, ask “Help me set up AgentSpaces.” When you come back, Desktop checks its local registration records. You can also choose **Check for chats**. A saved connector means the settings are in place. A registered chat means Desktop has seen that chat. **Connections → Threads → Check route without sending** tells you whether the chat has a way to receive messages while idle.

**Help from my agent** has [short instructions](../ui/setup-guide.txt) that work offline. The agent can explain one step at a time. Any model usage for that conversation follows your provider’s plan. Desktop itself runs no model for setup.

Choose **Maybe later** to explore. **Settings → Set up apps** lets you return or add another app. If you close the window after adding a connector, the check resumes when you reopen the fresh workspace. Existing workspaces keep their original startup and sharing choices. Setup stops if a device already belongs to another installation.

Use **Connections** for linked computers, custom installations, and other clients. Guided pairing runs only on the local Windows or Linux companion. A linked window, macOS and browser-only apps may show manual steps or detection only. A phone or second computer is optional.

### Published alpha.4

Open the installed app, use the provider setup links if needed, sign in through **Native chat** and select **Connect work on this device**. Add a second computer in **Connected work** only after configuring SSH.
