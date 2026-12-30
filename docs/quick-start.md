# From download to your first chat

[AgentSpaces Desktop](../README.md) · [Release notes](https://github.com/Weston-Tyler/agentspaces-desktop/releases/tag/v0.1.0-alpha.6) · [First run](installer.md#first-run-on-a-new-computer)

Start with one computer and a Codex, Claude Code or Antigravity conversation you recognize. You can find that chat without asking a model a question. No SSH setup or Business account is needed.

## 1. Install the preview

Choose your platform. Both packages are **unsigned** and include the app runtime. There is no macOS download for this release. If you're upgrading, back up your workspace, let embedded jobs finish and quit the app and companion first. [Upgrade guide](installer.md)

The [published checksums](https://github.com/Weston-Tyler/agentspaces-desktop/releases/download/v0.1.0-alpha.6/SHA256SUMS) let you confirm that the file matches this release. They do not verify the publisher. If a hash differs or your device requires a signed app, stop here.

### Windows x64

[Download the Windows installer](https://github.com/Weston-Tyler/agentspaces-desktop/releases/download/v0.1.0-alpha.6/AgentSpaces-Desktop-Setup-0.1.0-alpha.6-x64.exe)

Open PowerShell in the download folder. Compare the hash with the `.exe` row in the checksums file. Uppercase and lowercase letters are equivalent.

```powershell
Get-FileHash -Algorithm SHA256 .\AgentSpaces-Desktop-Setup-0.1.0-alpha.6-x64.exe
```

Run the installer under your normal account. Search for **AgentSpaces Desktop** in Start.

### Linux x64

The build targets Ubuntu 24.04 LTS. Older Linux releases and other distributions have not been qualified.

[Download the Linux archive](https://github.com/Weston-Tyler/agentspaces-desktop/releases/download/v0.1.0-alpha.6/AgentSpaces-Desktop-0.1.0-alpha.6-linux-x64.tar.gz)

Open a terminal in the download folder. Compare the output with the `.tar.gz` row in the checksums file.

```sh
sha256sum AgentSpaces-Desktop-0.1.0-alpha.6-linux-x64.tar.gz
```

After the hash matches, extract and install for the current user.

```sh
tar -xzf AgentSpaces-Desktop-0.1.0-alpha.6-linux-x64.tar.gz
cd AgentSpaces-Desktop-0.1.0-alpha.6-linux-x64
./resources/runtime/node ./resources/app/scripts/install-linux.mjs
```

Open **AgentSpaces Desktop** from the applications menu.

## 2. Connect one tool

1. Sign in through the AI app you already use. In Desktop, look for **Choose your first app** or open **Settings → Set up apps**.
2. Select **Set up** beside Codex, Claude Code or Antigravity. Review the sharing choice, then select **Allow and connect**. This leaves file indexing off on a fresh workspace. Existing sharing blocks stay in place.
3. Ask one chat in that app “Help me set up AgentSpaces.” Return to Desktop and choose **Check for chats**. In **Connections → Threads**, choose **Check route without sending** to see how it can receive questions.

Using another tool? [Grok Build on Linux](native-connection.md#grok-build-on-linux) uses a separate installer. See [all connection types](provider-interactions.md) or the [previous alpha.4 walkthrough](installer.md#published-alpha4).

## 3. Try a question

After connecting two participants, open **Group chats**, add both and use the alias shown for the reviewer. Use a fictional example first.

> @claude1 What would happen if we tried to charge the same order twice? What evidence would you want before shipping?

Check the recipient status and look for the actual reply. Questions and replies can use your provider allowance. [Try the full review](first-review.md).

[Start a team](agent-teams.md) with two chats in the same app or pick a different coordinator. When you're ready to divide a larger change, [follow Claude Code as it coordinates specialist chats in one repository](claude-coordinator.md). If you use a second computer, [pair it with the same workspace](installer.md#pair-over-a-private-network). Both alpha.6 packages include the QUIC helper.

## My list is empty

- **New account?** A fresh workspace can have zero sessions. Check that the tool has an existing conversation on this computer.
- **Already have chats?** In **Connected work**, use **Refresh** and expand **Coverage, gaps and limits**. Check the account and connection settings. Keep intentional sharing blocks in place.
- **Can see a thread but it hasn't replied?** Check the room's delivery status before resending. A saved message can still be waiting for the recipient to open its inbox.
- **Browser says “Local access required”?** Open Desktop from its installed launcher to establish the owner session.

[Ask the community](https://github.com/Weston-Tyler/agentspaces-desktop/discussions/categories/q-a) with your app version, operating system and the step where you got stuck. Use fictional examples. Keep private messages, hostnames, credentials and settings out of public posts.
