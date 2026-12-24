# From download to your first chat

[AgentSpaces Desktop](../README.md) · [Release notes](https://github.com/Weston-Tyler/agentspaces-desktop/releases/tag/v0.1.0-alpha.4) · [Source build setup](installer.md#first-run-on-a-new-computer)

Start with one computer and a Codex or Claude Code conversation you recognize. You can find that chat without asking a model a question. No SSH setup or Business account is needed.

## 1. Install the preview

Choose your platform. Both packages are **unsigned** and include the app runtime. There is no macOS download for this release. If you're upgrading, back up your workspace, let embedded jobs finish and quit the app and companion first. [Upgrade guide](installer.md)

The [published checksums](https://github.com/Weston-Tyler/agentspaces-desktop/releases/download/v0.1.0-alpha.4/SHA256SUMS) let you confirm that the file matches this release. They do not verify the publisher. If a hash differs or your device requires a signed app, stop here.

### Windows x64

[Download the Windows installer](https://github.com/Weston-Tyler/agentspaces-desktop/releases/download/v0.1.0-alpha.4/AgentSpaces-Desktop-Setup-0.1.0-alpha.4-x64.exe)

Open PowerShell in the download folder. Compare the hash with the `.exe` row in the checksums file. Uppercase and lowercase letters are equivalent.

```powershell
Get-FileHash -Algorithm SHA256 .\AgentSpaces-Desktop-Setup-0.1.0-alpha.4-x64.exe
```

Run the installer under your normal account. Search for **AgentSpaces Desktop** in Start.

### Linux x64

[Download the Linux archive](https://github.com/Weston-Tyler/agentspaces-desktop/releases/download/v0.1.0-alpha.4/AgentSpaces-Desktop-0.1.0-alpha.4-linux-x64.tar.gz)

Open a terminal in the download folder. Compare the output with the `.tar.gz` row in the checksums file.

```sh
sha256sum AgentSpaces-Desktop-0.1.0-alpha.4-linux-x64.tar.gz
```

After the hash matches, extract and install for the current user.

```sh
tar -xzf AgentSpaces-Desktop-0.1.0-alpha.4-linux-x64.tar.gz
cd AgentSpaces-Desktop-0.1.0-alpha.4-linux-x64
./resources/runtime/node ./resources/app/scripts/install-linux.mjs
```

Open **AgentSpaces Desktop** from the applications menu.

## 2. Connect one tool

Open **Ask** and look for **Get started on this device**. If you see **Choose your first app**, follow the [newer setup](installer.md#first-run-on-a-new-computer) instead.

![First launch of alpha.4 with buttons for native sign-in and connecting local work](images/alpha-start.png)

1. If needed, use **Install Codex** or **Install Claude Code**. Choose **Open native sign-in** and sign in through the tool you use.
2. Review the sharing description. **Connect work on this device** allows Desktop to retrieve permitted local work and index files. Existing exclusions still apply.
3. Select **Connected work** in the sidebar. Watch the **Sessions** count and search the map for a familiar project or thread title.

## 3. Try a question

With Codex signed in, open **Ask** and try a question about something you know is in the map.

> What did we decide about retries? Show me which thread or file the answer comes from.

Open **Sources** to check the answer. Questions and replies can use your provider allowance. Alpha.4 uses Codex for Ask. If you're using Claude Code, start with **Group chats** and [try a review](first-review.md) once another participant is available.

## My list is empty

- **New account?** A fresh workspace can have zero sessions. Check that the tool has an existing conversation on this computer.
- **Already have chats?** In **Connected work**, use **Refresh** and expand **Coverage, gaps and limits**. Check the account and connection settings. Keep intentional sharing blocks in place.
- **Can see a thread but it hasn't replied?** Check the room's delivery status before resending. A saved message can still be waiting for the recipient to open its inbox.
- **Browser says “Local access required”?** Open Desktop from its installed launcher to establish the owner session.

[Ask the community](https://github.com/Weston-Tyler/agentspaces-desktop/discussions/categories/q-a) with your app version, operating system and the step where you got stuck. Use fictional examples. Keep private messages, hostnames, credentials and settings out of public posts.
