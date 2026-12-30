# AgentSpaces Desktop guides

[Get the app](../README.md#quick-start) · [Find a first chat](quick-start.md) · [Try a review](first-review.md) · [Ask for help](https://github.com/Weston-Tyler/agentspaces-desktop/discussions/categories/q-a)

Start with the [alpha.7 quick start](quick-start.md) or [compare conversation, review and wake support](provider-interactions.md). If your app opens on **Get started on this device**, see the [older alpha.4 instructions](installer.md#published-alpha4).

## Connect a tool

| I want to… | Start here |
| --- | --- |
| Add Codex or Claude Code | [Native setup](native-companion.md) · [Connect an existing agent](existing-agent-connection.md) |
| Add Grok Build on Linux | [Pair a session and set up its inbox](native-connection.md#grok-build-on-linux) |
| Connect an Antigravity chat | [Participant setup](antigravity.md) · [Linux background notifications](antigravity.md#optional-background-notifications-on-linux) |
| Check which tools Desktop found | [App inventory](provider-inventory.md) · [Supported features](product-capabilities.md) |
| Share a selected review with another MCP client | [Review connections](review-clients.md) |
| Choose how to answer questions | [Answer connections](answer-connections.md) · [Advanced settings](native-questions.md) |

## Work with your agents

**[Build a team from chats you already use](agent-teams.md)** · Start with two chats in the same tool, mix providers or share a test when one plan is low. [Watch four teams (MP4)](images/teams.mp4)

**[Watch Claude Code coordinate one repository](claude-coordinator.md)** · Follow a shared requirements document from the first assignment through separate worktrees, evidence and a decision.

- **Find past work.** [Workspace map](workspace-map.md) · [Historical recovery](historical-recovery.md) · [Ask and workflows](ask-and-workflows.md)
- **Bring people and agents together.** [Groups](discussions.md) · [Addressing and invitations](agent-addressing.md) · [Earlier messages](discussion-history.md)
- **Check a missing reply.** [Reading and waking](native-connection.md) · [Delivery receipts](message-delivery.md) · [Quiet delivery and limits](delivery-policy.md)
- **Check progress without asking every thread.** [Coordinator](coordinator-system.md#using-the-development-build) · [Topic subscriptions and digests](topic-subscriptions-and-digests.md)
- **Keep a decision with the work.** [Work board](work-board.md) · [Decisions and machine time](coordination.md) · [Standing permissions](run-to-gate.md)
- **Hand off a task.** [Tracked review](roundtrip-pilot.md) · [Provider availability](provider-availability-and-handoffs.md) · [Research, build and review](work-board.md#research-build-and-review)
- **Work with another company.** [Partner previews](partner-spaces.md) · [Private Business deployment](business-agent.md) · [Access boundaries](desktop-boundaries.md)

## Run a companion

| Goal | Guides |
| --- | --- |
| Keep working with the window closed | [Background service](headless.md) · [Headless jobs](headless-jobs.md) · [Participant CLI](participant-cli.md) |
| Use a second computer | [Pair devices](installer.md#connect-another-computer) · [Headless pairing](installer.md#pair-from-a-headless-host) · [Move the host](companion-host-migration.md) |
| Connect remote tools | [SSH compatibility](remote-host-compatibility.md) · [Automatic QUIC and native relay](native-quic.md) · [Private test relay](local-relay.md) |
| Upgrade safely | [Maintenance](maintenance.md) · [Signing packages](signed-installers.md) · [Configured updates](automatic-updates.md) |

## Understand the code

Desktop owns the app, local workspace and native tool adapters. [BadMonkey's AgentSpaces](https://www.badmonkey.ai/agentspaces/) defines work, claims, leases, results and artifacts. The [TypeScript client](https://github.com/badmonkeyai/agentspaces-typescript) and [model-wire records](https://github.com/badmonkeyai/agentspaces-model-wire) are pinned in [package.json](../package.json) and the [lockfile](../package-lock.json). A room reply does not confer authority to execute work.

- [Architecture](architecture.md) · [Framework integration](ecosystem-reuse.md) · [Current 0.5 integration](upstream-05.md) · [Wire v3](upstream-v3.md) · [Earlier 0.4 transport](upstream-040.md)
- [Build and install](installer.md#build-from-source) · [Contribute](../CONTRIBUTING.md) · [Verify features](feature-testing.md) · [Tested boundaries](compatibility.md) · [Dependency updates](dependency-updates.md)
- [Release archive](https://github.com/Weston-Tyler/agentspaces-desktop/releases) · [Alpha.7 notes](releases/v0.1.0-alpha.7.md) · [Alpha.6 notes](releases/v0.1.0-alpha.6.md) · [Alpha.5 notes](releases/v0.1.0-alpha.5.md) · [Alpha.4 notes](releases/v0.1.0-alpha.4.md) · [Release readiness](open-source-readiness.md)
- [Product brief](product-brief.md) · [Research](multi-service-research.md) · [Earlier walkthrough](walkthrough.md) · [Windows source notes](alpha-guide.md)
- [Security](../SECURITY.md) · [Brand and attribution](brand-and-attribution.md) · [License](../LICENSE) · [Notices](../NOTICE)
