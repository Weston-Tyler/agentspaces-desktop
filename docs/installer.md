# Install AgentSpaces Desktop

AgentSpaces Desktop is built on [AgentSpaces by Bad Monkey](https://www.badmonkey.ai/agentspaces/). Its Apache 2.0 license and attribution notice accompany each package; dependencies retain their own notices and terms.

Windows releases provide `AgentSpaces-Desktop-Setup-<version>-x64.exe`. Run it under your normal account. The per-user NSIS installer adds AgentSpaces Desktop to Start/search, creates a desktop shortcut, and registers an uninstaller in Settings → Apps → Installed apps (Apps & Features). It does not require administrator access. Uninstalling preserves application data. Setup and uninstall refuse to proceed while a process is running from the installation directory. They never stop or force-kill AgentSpaces or native work. Finish active work, quit the tray application, and stop the companion before upgrading; silent setup returns a nonzero exit code while busy.

The alpha.5 installers are unsigned and have no automatic update channel. A signed build can include a pinned [automatic update service](automatic-updates.md). Existing preview installations need a separately verified installer first. Download version-specific artifacts from [v0.1.0-alpha.5](https://github.com/Weston-Tyler/agentspaces-desktop/releases/tag/v0.1.0-alpha.5) or [all GitHub releases](https://github.com/Weston-Tyler/agentspaces-desktop/releases); verify the supplied SHA-256 checksum before installation. Publication and package construction do not establish platform/native acceptance or a production release.

The companion is licensed under [Apache 2.0](../LICENSE) and built on [AgentSpaces](https://www.badmonkey.ai/agentspaces/) by [BadMonkey](https://www.badmonkey.ai/). Preserve the application's and bundled components' notices. See [brand and attribution](brand-and-attribution.md) for upstream links and repository ownership.

The alpha.5 Linux build targets Ubuntu 24.04 LTS. Linux releases provide `AgentSpaces-Desktop-<version>-linux-x64.tar.gz`. Extract the archive, then run its bundled Node runtime:

~~~bash
./resources/runtime/node ./resources/app/scripts/install-linux.mjs
~~~

This copies the application to `~/.local/opt/agentspaces-desktop/<version>` and installs a launcher in the user's applications menu. It uses the normal desktop sandbox. Linux desktop/provider parity still requires platform acceptance; archive creation alone does not establish that qualification. To remove a version, remove its installation directory; remove the `com.agentspaces.desktop.desktop` launcher to remove the menu entry. Application data remains separate.

On macOS, use a signed, notarized disk image for your processor. Verify the publisher in the system prompt, then copy AgentSpaces Desktop into Applications. Keep Gatekeeper enabled. Availability depends on the published release.

All packages bundle a Node.js 24 worker runtime and its license. The read-only Claude SDK JavaScript is included with its notices; its optional native inference executables are excluded. Existing native provider binaries, account sign-in, permission prompts, and provider data remain native installations under the user's account. The installer does not bundle credentials or private application state. Native provider tools and sign-in must be available. Local use and private device pairing require no SSH configuration. The optional SSH connection uses your existing SSH setup.

## Connect another computer

Use this if you keep a workspace on one computer and want to open it on another. The **host** holds your workspace and runs the companion. The **viewer** opens that workspace in a separate window. Keep the host awake. Its Desktop window can stay closed after setup.

These instructions apply to the **alpha.5 preview and current source build**. The original alpha.4 downloads predate this flow. Use compatible builds on both computers. If you use just one computer, you can skip this section.

**Pair only computers you control.** Both pairing and SSH give the viewer access to the host’s collaboration tools. Someone using the viewer can read workspace content, send messages, invite agents, change work items and answer ordinary decisions. Requests can wake agents and use your provider allowance. Verified approvals, terminals, sign-ins, permissions, machine reservations, device management and updates stay on the host. Pairing keeps the existing primary, provider accounts, source grants and histories in place.

### Pair over a private network

1. **Connect both computers** to the same trusted private network or an existing private network such as Tailscale. On each, open **Connect another computer** from **Set up apps** or the Desktop tray menu. On the viewer, you can also start Desktop with `--connect-computer` to open just the connection window. Start Desktop normally on the host so it attaches to the local companion.
2. **On the host**, choose **Share this workspace**. Select the network both computers use, then **Turn on sharing**. This option appears only on a computer attached to its local primary. For a host without a window, use the [headless commands](#pair-from-a-headless-host).
3. Choose **Create invitation** and **Copy invitation**. Transfer it privately to your other computer. It works once and expires in five minutes. The request must be approved before that deadline. Keep it out of screenshots, chat rooms and logs.
4. **On the viewer**, choose **Use an invitation**. Give this computer a name you’ll recognize, paste the invitation and select **Request access**.
5. **Compare all six digits** on both screens, including any leading zeros. On the host, check the requesting computer’s name. Choose **Codes match, approve** only if the name and both codes match. Otherwise choose **Decline**. The device name alone cannot establish identity.
6. **On the viewer**, choose **Open workspace**. Next time, choose **Open** beside the address in **Saved workspaces**. Closing a viewer window leaves work on the host running.

Sharing starts off. Turning it on opens a separate encrypted listener on the selected private IPv4 address. Supported ranges are `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` and `100.64.0.0/10`. Keep the companion itself on loopback. Do not forward either port to the internet. This setup requires an existing network route and creates no public listing or internet beacon.

### Check how the computers are connected

New builds include [automatic QUIC](native-quic.md#pairing-in-desktop) for private pairing. Both computers need a build with this feature. The alpha.5 installers predate it. Existing saved workspaces stay approved across an ordinary upgrade.

Open a saved workspace and check a room. On the host, choose **Refresh** beside your approved computers. **Last transfer via QUIC** confirms a workspace request used QUIC. **Last transfer via TLS** means the original encrypted connection carried it. You can keep working either way. Desktop needs private TCP connectivity for setup and fallback. It automatically tries UDP on the same port and never needs a public firewall rule. An explicit SSH connection keeps using SSH.

### Manage or remove access

- **Lost device or unknown request** — on the host, decline the request or cancel the outstanding invitation. Under **Share this workspace → Approved computers**, choose **Revoke** beside the correct device and confirm **Revoke access**. This disconnects it and blocks future access until a fresh approval. Previously viewed or copied information cannot be recalled.
- **Pause all paired access** — choose **Turn off sharing → Turn off** on the host. This closes the listener, disconnects viewers and cancels outstanding invitations and requests. Approved devices remain on the list and can reconnect when sharing returns. Revoke any device that should lose access permanently. Existing SSH access has separate controls.
- **Remove a saved workspace** — choose **Forget → Forget workspace** on the viewer. This removes its local connection. To withdraw the host’s permission, use **Revoke** on the host as well.
- **Trouble connecting** — check power, the private network and host sharing. After a restart, the companion tries the saved address if sharing was enabled. If the address is unavailable, reconnect that network and choose **Try again**. To move to a new address, turn sharing off and on with the new network and pair again. If a send was interrupted, check the room or board before sending again.

### Pair from a headless host

Run these commands as the workspace owner on the host, from the app directory with Node.js 24. Point `AGENTSPACES_STATE` at the **existing** private workspace root of the running primary companion, the directory containing its `runtime.json`. Use a private terminal. Keep its output and the state directory out of logs and source control. These examples use a POSIX shell with fictional values.

~~~bash
export AGENTSPACES_STATE='/absolute/path/to/existing/workspace'
node app/cli.mjs devices status
~~~

Choose an address from `interfaces`. If sharing is already online on the right network, skip `enable`. Supply parameters as JSON on standard input. Replace the example address with the one you chose.

~~~bash
node app/cli.mjs devices enable <<'JSON'
{"address":"192.168.10.8"}
JSON
node app/cli.mjs devices invite
~~~

Transfer only the `invitation` value privately to the viewer. Follow the viewer steps above. Run `node app/cli.mjs devices status` again. Check `pending.label` and compare `pending.code` with the six digits on the viewer. If anything differs, run `node app/cli.mjs devices cancel`. Otherwise supply `pending.id` and the matching code as strings to `approve`. Keep the leading zeros. The example uses dummy values. Disable shell history for this session before substituting real values.

~~~bash
node app/cli.mjs devices approve <<'JSON'
{"id":"REPLACE_WITH_PENDING_ID","code":"007123"}
JSON
~~~

Check `devices status` to verify that the approved computer is listed. To remove one computer, use its exact ID from `devices` in that output.

~~~bash
node app/cli.mjs devices revoke <<'JSON'
{"id":"REPLACE_WITH_APPROVED_DEVICE_ID"}
JSON
~~~

Use `node app/cli.mjs devices cancel` to invalidate the current invitation or pending request. Use `node app/cli.mjs devices disable` to turn off sharing while retaining existing approvals. Check `status` again after either change.

### Use an existing SSH connection

If you have trusted SSH access, choose **Use SSH** in **Connect another computer**. Both computers need a network route. The viewer uses OpenSSH and needs a previously verified SSH host key, passwordless or agent-backed sign-in and permission to forward to the host’s loopback port 43127. If the identity changes, verify it with the host administrator before retrying.

1. Enter the host’s DNS name or SSH alias, such as `office`, or paste `agentspaces://connect/office`. Never enter a password, account name, private key or SSH command.
2. Choose **Review address**. **Copy link** copies only a locator. It conveys no access. Keep that name private.
3. Confirm that you own and trust the host. Choose **Remember this computer** to save just its address on this device, then **Connect**. **Forget** removes the saved address. Returning to the picker never connects automatically.

A configured client with an unavailable companion opens the picker and preserves the existing workspace. SSH remains an independent fallback if private pairing is unavailable.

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

### Alpha.5 and current source build

On a fresh local workspace, open Desktop from the installed shortcut. Sign in to your AI app as usual. Desktop never needs your provider password.

1. **Choose your first app.** On Windows and Linux, Desktop looks for Codex, Claude Code and supported local Antigravity installations. If your app is missing, use its install link, then choose **Check again**. **I use another app** opens Connections to show what each client supports.
2. **Review sharing.** Select **Set up** beside one app. **Allow and connect** lets eligible chats in that app share work locally and installs the connector. Blocked chats stay blocked. Setup leaves file indexing off and sends no messages. If installation fails, the sharing choice may already be saved. Review it in **Connected work** before retrying.
3. **Check a chat.** In that app, ask “Help me set up AgentSpaces.” When you come back, Desktop checks its local registration records. You can also choose **Check for chats**. A saved connector means the settings are in place. A registered chat means Desktop has seen that chat. **Connections → Threads → Check route without sending** tells you whether the chat has a way to receive messages while idle.

**Help from my agent** has [short instructions](../ui/setup-guide.txt) that work offline. The agent can explain one step at a time. Any model usage for that conversation follows your provider’s plan. Desktop itself runs no model for setup.

Choose **Maybe later** to explore. **Settings → Set up apps** lets you return or add another app. If you close the window after adding a connector, the check resumes when you reopen the fresh workspace. Existing workspaces keep their original startup and sharing choices. Setup stops if a device already belongs to another installation.

Use **Connections** for linked computers, custom installations, and other clients. Guided pairing runs only on the local Windows or Linux companion. A linked window, macOS and browser-only apps may show manual steps or detection only. A phone or second computer is optional.

### Published alpha.4

Open the installed app, use the provider setup links if needed, sign in through **Native chat** and select **Connect work on this device**. Add a second computer in **Connected work** only after configuring SSH.
