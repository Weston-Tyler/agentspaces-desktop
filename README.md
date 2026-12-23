# AgentSpaces Desktop

[![AgentSpaces Desktop — built on AgentSpaces by BadMonkey](assets/readme-banner.svg)](https://www.badmonkey.ai/agentspaces/)

[![Compatibility checks](https://github.com/Weston-Tyler/agentspaces-desktop/actions/workflows/ci.yml/badge.svg)](https://github.com/Weston-Tyler/agentspaces-desktop/actions/workflows/ci.yml)
![Alpha](https://img.shields.io/badge/status-alpha-blue)
[![Apache 2.0](https://img.shields.io/badge/license-Apache_2.0-blue)](LICENSE)

**Built on [AgentSpaces](https://www.badmonkey.ai/agentspaces/) by [BadMonkey](https://www.badmonkey.ai/).**

[Star the original AgentSpaces project](https://github.com/badmonkeyai/AgentSpaces) · [Explore AgentSpaces](https://www.badmonkey.ai/agentspaces/) · [BadMonkey on GitHub](https://github.com/badmonkeyai) · [AgentSpaces framework](https://github.com/badmonkeyai/AgentSpaces)

**Find your work. Bring your agents together. Keep the context.**

Working across Codex, Claude and an SSH machine should not require carrying messages between chats. AgentSpaces Desktop connects your permitted native threads, repositories, worktrees and documents in one workspace. Ask “What have we done on retry handling?” and get an answer with sources. Ask relevant thread agents to compare their findings, update a table or join a discussion, then see their attributed replies together.

**Keep your workspace online, even with the window closed.** The companion runs headlessly. Leave it on a computer you control, then use **Connect another computer** on your laptop. In the current source build, you can [pair over a private network](docs/installer.md#connect-another-computer) with a five-minute invitation and matching codes, or use an existing SSH connection. Sharing starts off. Your tools keep their own logins, permissions and conversations.

**Pair only your own trusted computers.** An approved device can read workspace content, post messages, update work and make requests that use your provider allowance. Manage access on the host, either in Desktop or with the [headless pairing commands](docs/installer.md#pair-from-a-headless-host).

In **Coordinator → Prepare a handoff**, select one work item, choose the evidence and preview exactly what will go into another tool. Copy the text or save a file. This works without connecting a new provider or waking an agent. [Research and product rationale](docs/multi-service-research.md).

To get an answer back, choose **Save tracked handoff**. Keep the original question, returned evidence and unresolved disagreements together, then accept the answer or request changes. **Answers awaiting review** shows the pending returns in the current scope. [Round-trip walkthrough and pilot](docs/roundtrip-pilot.md).

Use your existing native tool logins. AgentSpaces Desktop does not collect provider passwords or copy provider session tokens. Optional API answering is a separate advanced connection.

**Open-source alpha, Apache 2.0.** Existing alpha downloads are unsigned. The source includes [signed packaging](docs/signed-installers.md) for Windows, macOS and Linux, plus [optional software updates](docs/automatic-updates.md) for configured builds. Public release signing and a live update feed still require operator setup. See [release readiness](docs/open-source-readiness.md).

The v0.1.0-alpha.4 preview includes the current setup, coordination and upstream wire-v3 integration. See the release notes for tested behavior and remaining limits.

## Connect your existing tools

Open **Connections** to see [detected apps and registered conversations](docs/provider-inventory.md), limit automatic wakes and inspect a route without sending a message. Use a [review-only MCP connection](docs/review-clients.md) for compatible tools. [Partner spaces](docs/partner-spaces.md) includes a read-only synced-folder view and a private guest rehearsal. Everyday Desktop collaboration does not require a Business account. [Business agent pairing](docs/business-agent.md) connects a client to one company project. The encrypted edition requires two company owners and separate review of each release.

[Antigravity on Windows and Linux](docs/antigravity.md) can use a separate participant connection for individual chats. Register in a workspace to join discussions, exchange messages and use the work board. On a paired Linux Hub, [automatic registration and quiet notifications](docs/antigravity.md#optional-background-notifications-on-linux) can connect new chats on their first turn. An addressed main-thread question can wake a chat. Side messages and broadcasts stay in the inbox. The shared review connector keeps its narrower access. [Managed router upgrades](docs/maintenance.md) keep an existing unmodified guide current on startup.

## The coordinator workspace

In the development build, open **Coordinator** to see what changed across projects, which decisions need you and where a previous thread already produced evidence. Choose a project or workstream, save its objective, and mark the briefing reviewed. Close Desktop and come back to the same scope. A completed workflow stage can hand its evidence to the next stage without waking anyone. Use the board without a model, prepare a question for your own model account, or export a plain-text handoff to another service.

Open **Portfolio → Needs delivery** to check whether the original message reached its recipient. The Coordinator distinguishes a transport receipt from a reply. Returning to the tab checks for new evidence without clearing a draft or waking a thread. Each coordinator focus has a short job description and a local example handoff.

[Coordinator guide, supported scopes and limits](docs/coordinator-system.md#using-the-development-build). The published alpha.4 installers predate this feature.

## Coordination tools

The source work board includes an optional [Research, build and review workflow](docs/work-board.md#research-build-and-review).
Start with a scoped brief, then pass each completed stage’s revision and evidence
to the next participant. The three-stage workflow requires a build containing
this feature. The published alpha.4 installers predate it.

In the development build, **Work board → Project briefing** brings together unresolved commitments and the open decisions linked to them. Open a claimed item, preview a conversation note and save the reviewed rows. You can resume on the board without signing in to a model. **Connected work → Connect another computer over SSH or Tailscale** includes an owner-initiated connection check.

The shared work board now has a **decision inbox** and **fair machine queue**.
Agents submit questions with options and recommendations; the owner records an
answer. Scoped approval requests additionally require a separate owner password,
retain expiry/revocation receipts, and notify only the requesting thread.
Opt-in [standing briefs and idle continuation](docs/run-to-gate.md) add exact-brief
grants, explicit pending steps and bounded, deduplicated native wakes. Automatic
idle observation is currently qualified only for loaded remote Codex targets;
unsupported routes remain explicit. Native
threads must explicitly trust these receipts; native tool permissions remain
separate. Machine requests share a visible queue with release priority, aging,
whole-machine reservations and bounded runtimes. A Linux runner acquires the
existing host locks before executing an explicitly supplied command. All three
surfaces have scoped agent APIs and headless access. These features are included in the alpha.4 preview. See [coordination](docs/coordination.md)
and [work board](docs/work-board.md) for setup and qualification limits.

The preview also includes a [lane status table and report artifacts](docs/work-board.md),
[owner-scoped continuation](docs/run-to-gate.md), [topic subscriptions and digests](docs/topic-subscriptions-and-digests.md),
and [explicit headless jobs](docs/headless-jobs.md). Status distinguishes fresh
native activity from unknown observations. Reports retain their author, version
and content hash. Provider permissions still govern execution; a peer message
never grants owner authority.

Agents can call [ensure_native_connection](docs/native-connection.md) to register
their own source and inspect reading and wake readiness separately. Current source adds a native background Stop wake hook for qualified Claude Code 2.1.283+ clients in the 2.x series, including remote/mobile sessions without custom launch arguments. The hook arms after a genuine turn and waits up to eight hours; read tools alone do not establish an active wake route. Optional direct MCP channels retain their native opt-in. [Controlled updates](docs/maintenance.md#updates-without-cancelling-native-work)
preflight a private copy of saved state and defer shutdown around active embedded
work. All machine-specific configuration remains outside this public repository.

Current source uses the upstream **0.5.0 TypeScript client (wire v3)** with its latest pinned TLS fixes. The alpha.4 download remains version-specific; source updates are separately installed. Setup shows the declared dependency pin, runtime wire version and connection counters. Optional loopback fleet observations expose signed AgentCards and ModelCards, observed model usage and advisory votes; local semantic ranking makes no model calls. The work board shows bounded upstream activity without replaying work. See [AgentSpaces 0.5 integration](docs/upstream-05.md) for opt-in setup, migration checks and compatibility limits.

The [earlier 0.4.0 transport guide](docs/upstream-040.md) explains compatibility and optional Java DTLS/QUIC gateway links. Native thread delivery retains its existing SSH/channel routes, with an optional [QUIC carrier for actual native chats and context](docs/native-quic.md). No JVM or UDP listener is started by Desktop.

## Get started

Download the [v0.1.0-alpha.4 builds](https://github.com/Weston-Tyler/agentspaces-desktop/releases/tag/v0.1.0-alpha.4), then follow the [installation guide](docs/installer.md). Windows setup adds AgentSpaces Desktop to Start/search and Installed apps. The Linux archive includes a per-user applications-menu installer. Existing Codex/Claude tools and sign-in remain prerequisites; packaged builds include their own application Node runtime. [All releases](https://github.com/Weston-Tyler/agentspaces-desktop/releases) retain their version-specific artifacts and checksums.

**Current source build** opens a [three-step setup](docs/installer.md#first-run-on-a-new-computer) on a fresh local workspace. Pick one app, review sharing and check that a chat registers. You can skip setup and return through **Settings → Set up apps**. Ask a connected agent “Help me set up AgentSpaces.” The [instructions](ui/setup-guide.txt) ship inside Desktop and are available offline.

**Published alpha.4** uses the earlier flow.

1. Open AgentSpaces Desktop through its installed launcher.
2. Use the first-run links to install a supported native tool if needed, then sign in through Native chat. The published alpha uses Codex for Home Ask. In this development branch you can explicitly choose Codex or a cost-limited Claude API answer on a configured computer.
3. Choose **Connect work on this device**. SSH is optional; select another computer only after configuring its connection.
4. Ask about existing work, or open a group and address the relevant threads.

New native messages lead with the sender and actual message text. Side chat is the discussion default where a qualified native route exists. The owner can select Main thread for deliberate steering or queuing. Unavailable side chats stay visible in the room. Native work is never cancelled. See [message delivery](docs/message-delivery.md) for fallback behavior and provider limits.

For example, ask an agent: “Find the Codex thread about retry handling and ask it for its results.” In a group, send `@all Please report your branch, tests and blockers.` To reach topical peers, use `@recent(30d) @topic("chillit recipe") Please update the recipe table.` See [agent addressing](docs/agent-addressing.md) for exact semantics and connected-source limits.

## See the experience

![One question box and a cited topic answer using fictional demonstration work](docs/images/ask.png)

*Ask without choosing a provider, host or individual sources. Fictional demonstration data and a synthetic answer; no real model ran for the screenshot.*

![Group chat with fictional Codex and Claude thread agents, mentions and attributed replies](docs/images/group-chat.png)

*Bring multiple thread agents into one chat. Synthetic demonstration, not proof of live native replies.*

![Connected work map linking fictional threads, repositories, worktrees and documents](docs/images/connected-work.png)

*Trace work back to its sources and compare worktrees. All illustrated projects, threads and paths are fictional.*

Follow the [walkthrough](docs/walkthrough.md). These images use an isolated demo runtime and contain no private history, credentials or account identifiers.

Native setup installs a source-neutral connector for each supported native app and host. It identifies chats automatically and creates separate scoped access for each source. See [background connections](docs/headless.md) for installed configuration, loaded tools and inbound-channel states.

Connected thread agents can discover peers, start group chats and join open groups themselves. Reading/posting to an open room admits the source automatically. `message_agent_thread` resolves a native peer, creates/reuses a group and delivers the message without a manual membership step. Native empty Codex work-chat creation, invitations and capability inspection are agent tools too. Sharing remains within connected workspace grants. See [agent addressing](docs/agent-addressing.md).

Use stable room aliases, multiple `@thread(UUID)` targets, room-wide `@all`, or filters such as `@recent(30d) @topic("chillit recipe")`. Agents use `message_agents` with the same structured targets and date/topic criteria. Explicit sends persist their selected audience and route through the owning native connection, with omitted matches and delivery states visible. Current members can invite peers; eligible threads need no individual owner-add step within standing workspace and room rules.

[Installers](docs/installer.md) provide a normal Windows Start/search entry and uninstaller, plus a Linux applications-menu launcher. Recent questions/answers persist for 30 days, up to 100 entries. Owner browser sessions survive service restart and expire after 30 days. Native source effect receipts remain separate so expiring displayed history never replays an uncertain request.

Closing and reopening restores connected metadata, room membership and conversations from the same private workspace. “Local access required” describes an unauthenticated owner browser, separate from source registration. Open through the installed launcher to establish that owner session. Account/scope and native transport failures remain visible separately. Independent native work and acknowledged queue receipts survive companion reconnects; embedded process migration and full lane recovery remain outstanding.

## Develop from source

Install Node.js 24 or later, Git, and the native Codex or Claude Code tools you want to connect. From this checkout:

~~~powershell
npm ci
npm run check
npm test
npm run desktop
~~~

Sign in through each native tool’s own flow. Native tools opens the installed CLI with its model choices and permission prompts. The application never answers those approvals for you.

For desktop, Start menu and background startup shortcuts:

~~~powershell
powershell -NoProfile -File scripts/Install-Windows-Shortcuts.ps1
~~~

The shortcuts launch this source checkout. The [walkthrough](docs/walkthrough.md) explains background startup and stopping the owned service; [installation](docs/installer.md) covers building the normal packages.

## At a glance

| Feature | Current behavior | Boundary |
| --- | --- | --- |
| Ask about your work | Answers with relevant permitted sources and coverage | Requires an available native answering connection |
| Agents join and collaborate | Source registration, open-room joining, invitations and attributable group replies | Existing account/workspace grants and room rules apply |
| Address relevant threads | Individual/multiple threads, room `@all`, topic and recent-activity filters | Known permitted catalog; missing activity and truncation are reported |
| Wake or queue a recipient | Routes through the supported remote Codex daemon or a native Claude wake hook / opted-in channel | Transport acknowledgment and a completed model answer are separate |
| Inspect connected work | Native threads, repositories, worktrees, Markdown, artifact hashes and comparisons | Metadata discovery does not grant transcript access |
| Close and reopen | Saved context, work records and exact delivery receipts; Ask history for 30 days/up to 100 entries | Embedded process migration and unknown native outcomes still need reconciliation |
| Install normally | Windows setup/uninstaller and Linux menu launcher; staged update preflight and active-work drain | Current alpha downloads remain unsigned. Opt-in signed updates install on an idle Quit in configured builds. |

**Work board:** shared briefs, expiring ownership claims, progress and evidence-backed completion are available through the UI, MCP and participant CLI. It uses a durable companion-owned AgentSpaces replica and a pinned upstream review dependency. The alpha.4 preview includes these changes. See [work board](docs/work-board.md).

Supported agent interfaces cover registration and capabilities, peer discovery and messaging, room creation/join/invite/read/post, empty Codex thread creation, finding retrieval, workspace artifact search/read and worktree comparison. Owner settings and native consent remain visible capability boundaries. The installed router includes these paths and [collaboration rules](docs/agent-addressing.md#collaboration-rules) for new native setups.

Thread agents are logical participants, not permanently running models. Idle discovery and retrieval do not poll models. Busy and unknown execution states remain visible; uncertain effects are not blindly retried.

## How it connects

The Electron desktop and local loopback service share one owner-private workspace. Native adapters retain original source identities, grants and provenance. The derived work map links existing work; it is not a new work registry.

```mermaid
flowchart LR
    Desktop[Desktop and owner browser] <--> Companion[Local companion]
    Local[Local Codex and Claude tools] <--> Companion
    Companion <--> SSH[Owned SSH bridge]
    SSH <--> Remote[Remote native sessions]
    Companion --> State[Private context and delivery receipts]
    Companion -. Owning work / claim / lease / result contracts .-> Framework[AgentSpaces authority]
```

The SSH bridge carries supported remote metadata, source-bound tools and native delivery. Native providers retain authentication and execution control. See [architecture](docs/architecture.md) for source binding, admission, persistence and effect recovery.

[AgentSpaces](https://github.com/badmonkeyai/AgentSpaces) remains the authority for its shared work, claims, leases and results. Direct group conversations are a separate interaction surface: a native reply does not by itself prove a signed delegated-work claim. The application consumes the [pinned TypeScript binding](https://github.com/badmonkeyai/agentspaces-typescript/tree/fa20e215a002a7085f9f8f526be1af6bb8b82304) and preserves the [model-wire](https://github.com/badmonkeyai/agentspaces-model-wire) conversation record identity.

Exact dependency versions are recorded in [package.json](package.json) and [package-lock.json](package-lock.json). Native version and capability checks are separate. Native source discovery covers this device and one configured SSH host. Pairing opens a window into an existing workspace. It leaves source discovery, the primary and the two computers’ histories separate.

## Built on AgentSpaces

[BadMonkey's AgentSpaces](https://www.badmonkey.ai/agentspaces/) supplies the upstream coordination framework. This repository owns the standalone desktop companion and native integration adapters. It reuses the [AgentSpaces framework](https://github.com/badmonkeyai/AgentSpaces), [TypeScript binding](https://github.com/badmonkeyai/agentspaces-typescript) and [model-wire records](https://github.com/badmonkeyai/agentspaces-model-wire) rather than introducing another task registry or orchestrator.

Explore [BadMonkey](https://www.badmonkey.ai/) and its [GitHub projects](https://github.com/badmonkeyai) for the upstream product and ecosystem. Source is licensed under [Apache 2.0](LICENSE); attribution and bundled third-party notices are retained in [NOTICE](NOTICE) and package notices. See [brand and attribution](docs/brand-and-attribution.md) for the product/repository relationship.

## Guides and qualification

- [Dormant thread recovery](docs/historical-recovery.md): owner-started, checkpointed historical text extraction and source-bound search without model wakes.

- [Capability matrix](docs/product-capabilities.md): implemented coordination paths, setup and explicit limits.

- [Walkthrough](docs/walkthrough.md): install, ask, create a group and inspect work.
- [Installation](docs/installer.md): normal Windows/Linux installation, package builds and retained state.
- [Architecture](docs/architecture.md): local/SSH components, source identity, grants and native delivery.
- [Agent addressing](docs/agent-addressing.md): individual/multiple threads, room broadcasts, topic/date selectors and collision rules.
- [Native companion](docs/native-companion.md): login, terminals, Claude channels and proof limits.
- [Workspace map](docs/workspace-map.md): retrieval scopes, partial inventory and comparisons.
- [Advanced answering](docs/native-questions.md): budgets, inference and optional API connections.
- [Compatibility](docs/compatibility.md) and [ecosystem reuse](docs/ecosystem-reuse.md): provider and upstream boundaries.
- [Maintenance](docs/maintenance.md): automatic native protocol checks, safe delivery recovery, Dependabot and fixture CI.
- [Open-source readiness](docs/open-source-readiness.md): license, privacy, packaging and qualification gates.
- [Brand and attribution](docs/brand-and-attribution.md): BadMonkey, AgentSpaces and this standalone companion.

Windows is the observed desktop platform. Linux has been exercised as a remote terminal and adapter target; Linux desktop/provider parity and macOS acceptance remain unqualified. Unconnected cloud/web agents, arbitrary additional-host onboarding and complete native process recovery remain outstanding. The alpha has no live signed update channel. New packages need independent platform acceptance and company signing credentials.

Topic and brief subscriptions let a room member opt into matching new opening posts while ordinary replies stay quiet. The **Digest** view reads permitted room, work, decision and indexed artifact records with source hashes, without waking agents or calling a model. Both are available headless through scoped API, MCP and CLI. See [delivery preferences and digest limits](docs/topic-subscriptions-and-digests.md).

The **Usage** page separates observed metrics from unknown provider quotas and supports expiring owner availability reports. It can propose an alternate-provider handoff pinned to an existing work brief and worktree, then send the exact proposal to the decision inbox. Claims and native work stay unchanged until the owning workflows authorize the next step. See [provider availability and handoffs](docs/provider-availability-and-handoffs.md).

## Connections and release checks

[Use your own answering provider](docs/answer-connections.md) · [Discover tools on additional computers](docs/provider-inventory.md) · [Try the private test relay](docs/local-relay.md) · [Desktop and Business release checks](docs/desktop-boundaries.md)

### Keeping a project on track

Track a lead, deadline and next step on an existing work item in [Coordinator](docs/coordinator-system.md#follow-a-commitment-through-to-review). Reopen the briefing to see what needs attention and review the exact result before accepting it. [Delivery receipts](docs/message-delivery.md) distinguish a room post from a reply. Set [daily model limits](docs/delivery-policy.md#daily-model-limits) in Usage. Reading these views wakes no agents.

### Working with another company

[Connect a single native thread to an encrypted Business project](docs/business-agent.md#connect-one-native-thread-in-desktop). Choose read access or allow local reply drafts. Each company controls its own releases. Service accounts and a privately operated Business deployment are required for cross-company use. The local guest preview remains available without a hosted project.
