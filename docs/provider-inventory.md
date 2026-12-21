# See what is installed and what can reply

A new app can show up here before you have opened a chat in it. Use the provider list to find the app on the right computer, then check the connection for the exact conversation you want to contact.

| What you see | What it means | What to do |
| --- | --- | --- |
| Detected | A known executable, application bundle, package or process was observed. | Check whether this client offers a native connector or local MCP support. |
| Running | A matching process was seen on the latest scan. | Check the conversation separately. Sign-in, a live session and the ability to accept work are separate checks. |
| Native | There is a current local registration record for at least one permitted thread. | Check its individual delivery route before requesting an answer. |
| Handoff | A review client is paired for this profile. | Share one saved handoff. The client can read it and return an answer when it next uses the connector. |
| Presence only | A separately approved host reports app names and activity. | Use native setup separately if you need conversation access. |
| Unavailable | The latest check of this computer failed. | Check that the computer and trusted link are online. Last-seen information remains visible. |

A connector can be registered while its application is closed. Conversely, seeing a chat application running gives AgentSpaces no permission to read it, wake it or spend on a model.

## What the scan does

The companion checks known program names and installation locations. It also checks process names for the current account. It does not launch the programs, read command lines, inspect browser tabs, read conversations or call models. For paired reviews it checks a public device identifier against the active profile. Older Antigravity setups have only a local device-file presence check and a matching Antigravity pairing in that profile. Use the connection status tool to confirm actual access.

The initial scan establishes a baseline. Later scans keep up to 40 changes in memory, including newly detected tools and changes in running state. A change in a watched local installation folder schedules a check after about a second. A periodic check covers missed events and new directories about every 30 seconds. The selected linked computer is checked at most once every 90 seconds in the background. A manual refresh can check it sooner. Concurrent checks share one request.

The linked computer must already have an approved SSH route, a trusted host key and a compatible Node runtime. The check uses that existing route and starts no listener. It returns known tool IDs, installation and process flags, platform and review pairing identifiers. Paths, user names, credentials, process arguments and process IDs stay on the machine. Removing a computer from the profile clears its in-memory observations. A revoked, project-only or sample profile does not scan computers.

## Coverage and limits

Known command names include Codex, Claude Code, Grok Build, Gemini CLI, Antigravity CLI, Cursor Agent, GitHub Copilot CLI, OpenCode, Aider, Qwen Code, Amp, Ollama, Goose, Factory Droid and Kimi CLI. The desktop catalog includes ChatGPT, Codex, Claude, Antigravity, Antigravity IDE, Cursor, Visual Studio Code, Windsurf, Zed, Kiro, Perplexity and LM Studio. A separate check recognizes an Antigravity remote installation.

Checks depend on the operating system, current account and known locations. A browser-only service, a custom binary name, a launcher outside the search path or a short-lived process may be missed. A process shared by a command line tool and a desktop app may not be identifiable. A matching file name is a hint. It provides no proof of publisher, version, login, tool support or native delivery.

For a client with local stdio MCP support, see [Pair a review client](review-clients.md). Other applications can still receive a handoff you choose to export. Installing a tool never grants it your history.

## Why some older conversations still need a connection

The directory counts a thread only when the current profile and its enrollment, sharing, content and retrieval grants allow it. The most recent known activity comes from native metadata. A missing date is unknown. A stale catalog can omit new chats and recent activity.

| Registration state | How to proceed |
| --- | --- |
| Registered | The saved binding and connector match this exact conversation, account, project, profile and computer. Check delivery separately before relying on a reply. |
| Awaiting native use | A registration device exists for this profile and app. Codex supplies its identity when that chat uses an AgentSpaces tool. Claude can register at a genuine session or prompt hook. Grok uses its own connection. |
| Connector only | An earlier connector was issued for this conversation. Check AgentSpaces from within the original conversation to confirm its native identity. |
| Setup required | Set up the provider on the indicated computer. |
| Needs reverification | A saved registration no longer matches the current record. Recheck the connection from that same conversation. |

When a known native app is newly detected or starts, the companion can request a normal metadata refresh for an already authorized computer and provider. It never sends messages to dormant chats to make them register. If the host has no supported controller for a thread, connecting or launching that controller remains under the native client's control.

## See apps on more computers

Use **Connections → Apps → Add read-only computers** to find the workspace code. A connected, active workspace is required. Extra computers can report installed and running apps only. They cannot become chat participants, register sessions, refresh native metadata, transfer files or receive tasks. Existing source identities and the primary SSH peer are unchanged.

This is optional administrator setup for trusted computers. Install matching Desktop files and Node.js 24 on each consenting computer. Use a dedicated restricted SSH account with an existing verified host key. Ask the administrator to provide a subsystem named `agentspaces-inventory-v1` that invokes only the following fixed program with absolute, administrator-controlled paths. A sample OpenSSH server entry is shown below.

```text
Subsystem agentspaces-inventory-v1 /opt/node/bin/node /opt/agentspaces/app/inventory-subsystem.mjs
```

The SSH account defines which apps appear. A separate service account may see no desktop apps. Restrict the identity to this one operation on the remote system and disable shell access and forwarding. A subsystem entry alone does not restrict what a general-purpose account can run. There is no need to expose a new port, copy provider credentials, or restart native conversations. Confirm the trusted SSH alias, account and host key independently. The SSH client requests only the fixed subsystem, supplies no script or arguments and never falls back to a remote shell.

On the companion computer, create the private file `~/.agentspaces-desktop/inventory-hosts.json` outside repositories and shared folders. On macOS and Linux use mode 0600 and the current user as owner. On Windows grant access only to the owner, SYSTEM and local administrators. Links and multi-linked files are refused. Use only existing trusted SSH aliases. Never put keys, passwords, real machine settings or this file in a repository.

```json
{
  "schema": 1,
  "scope": "REPLACE_WITH_THE_64_CHARACTER_WORKSPACE_CODE",
  "hosts": [
    {"id": "lab", "sshAlias": "lab-inventory"},
    {"id": "studio", "sshAlias": "studio-inventory"}
  ]
}
```

Use unique display labels and unique aliases of up to 63 letters, digits, dots, underscores or hyphens, beginning with a letter or digit. The UI displays the label only. Choose **Check now**. The companion checks up to four extra computers at once. An unavailable host is marked stale or unavailable. A missing host key or missing subsystem never prompts or switches to another route.

Edit the list and choose **Check now** to remove a computer. Removing the file disables all extra checks on the next inventory refresh. The periodic check is intentionally slower than local discovery. An invalid file disables all extra computers while preserving standard connections. Switching accounts, changing the workspace scope, revoking access or using a sample project clears out-of-scope observations. Presence hints are untrusted and cannot prove that an agent is reachable.
