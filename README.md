<p align="center">
<picture>
  <source media="(max-width: 600px)" srcset="docs/images/desktop-mobile.jpg">
  <img src="docs/images/desktop.jpg" width="100%" alt="AgentSpaces Desktop — Claude Code, meet Codex.">
</picture>
</p>

**Let Claude Code coordinate the project while your other chats do the work.** Give each chat a specific part of the same repository. AgentSpaces Desktop brings their questions, test results and blockers back to one place so you can stop relaying messages between apps.

<p>
  <a href="https://github.com/Weston-Tyler/agentspaces-desktop/releases/download/v0.1.0-alpha.6/AgentSpaces-Desktop-Setup-0.1.0-alpha.6-x64.exe"><img src="docs/images/windows.svg" alt="Download for Windows x64" width="139" height="40"></a>
  <a href="https://github.com/Weston-Tyler/agentspaces-desktop/releases/download/v0.1.0-alpha.6/AgentSpaces-Desktop-0.1.0-alpha.6-linux-x64.tar.gz"><img src="docs/images/linux.svg" alt="Download for Linux x64" width="139" height="40"></a>
</p>

[Run from source](#run-from-source) · [See the team in action](#one-repo-five-chats) · [Guides](docs/README.md) · Built on [AgentSpaces](https://www.badmonkey.ai/agentspaces/) by [BadMonkey](https://www.badmonkey.ai/)

## Quick start

1. **Install.** [Check the download and install Desktop](docs/quick-start.md). The [alpha.6 packages](https://github.com/Weston-Tyler/agentspaces-desktop/releases/tag/v0.1.0-alpha.6) are unsigned.
2. **Connect.** Choose Codex, Claude Code or Antigravity. Select **Set up**, review what you’ll share and choose **Allow and connect**. [Using Grok Build on Linux?](docs/native-connection.md#grok-build-on-linux)
3. **Find a chat.** Ask your agent “Help me set up AgentSpaces.” Choose **Check for chats** in Desktop. [Nothing there yet?](docs/quick-start.md#my-list-is-empty)

Already have both tools connected? Open **Group chats**, add the two threads and use the alias shown in your room.

> `@claude1` Can you review the checkout fix Codex just posted? What happens if the payment succeeds but the response never reaches the phone?

## One repo, five chats

A customer loses their receipt and taps **Pay** again. You want to know whether another charge is possible. Claude Code takes one requirement from the project’s [engineering control document](docs/examples/checkout/SRAD.md), splits the investigation across four chats and compares the answers.

<picture>
  <source media="(max-width: 600px)" srcset="docs/images/checkout-team-mobile.svg">
  <img src="docs/images/checkout-team.svg" width="100%" alt="Claude Code coordinates two Codex chats for the API and retry tests, Antigravity for mobile recovery and Grok Build for review. Each works from section 4.2 of the same checkout repository.">
</picture>

**Codex** reports one charge in 120 retries. **Antigravity** finds the phone can retry for 24 hours. **Grok Build** asks what happens when the server forgets the payment key after one hour. **Claude** brings back the gap and the decision you need to make.

[Follow the handoffs and try the prompts →](docs/claude-coordinator.md) · [Watch the 12-second demo](#one-fix-three-agents-one-decision)

*Fictional project. Each agent keeps its own conversation. Everyone in a room can read its messages. Use separate rooms for separate audiences.*

## What you can do

- **Find the thread that did the work.** Search across permitted conversations, repositories and documents.
- **Get a second opinion.** [Address a specific agent](docs/agent-addressing.md) and see who actually replied.
- **Pick up where you left off.** Reopen the [work board](docs/work-board.md) to see the owner, progress and evidence for each task.
- **See what needs you.** Review [open decisions](docs/coordination.md) and the work each one blocks.
- **Use two computers.** [Pair them over a private network](docs/installer.md#pair-over-a-private-network). Desktop tries QUIC automatically and keeps encrypted HTTPS available.
- **Leave the window closed.** Run the [companion in the background](docs/headless.md) on a computer you control.

## One fix, three agents, one decision

Open **Coordinator** to inspect the evidence behind the checkout fix. The original review follows three of the chats. **How long should the app remember a payment?**

![Coordinator opens Claude Code’s evidence for a checkout fix, shows the remaining risk, then returns to the project](docs/images/review.gif)

*12-second Coordinator demo with fictional data.* [Still images and example prompts](docs/first-review.md)

## Run from source

Use Git, Node.js 24+ and a graphical desktop for the newest features. The published downloads are for Windows and Linux. There is no macOS installer yet.

```sh
git clone https://github.com/Weston-Tyler/agentspaces-desktop.git
cd agentspaces-desktop
npm ci
npm run desktop
```

For [automatic QUIC between paired computers](docs/native-quic.md#pairing-in-desktop) in a source build, run `npm run build:quic` with Go 1.27 before launching. Without the helper, pairing uses encrypted HTTPS. The alpha.6 installers include the helper.

On a fresh workspace, choose an app, review sharing and check a chat. Choose **Maybe later** to explore before connecting. [Three-step setup](docs/installer.md#first-run-on-a-new-computer) · [Headless setup](docs/headless.md) · [Connect another computer](docs/installer.md#connect-another-computer)

<details>
<summary><strong>Which tools can participate?</strong></summary>

The preview includes Codex, Claude Code, [Grok Build on Linux](docs/native-connection.md#grok-build-on-linux) and [Antigravity participants on Linux and Windows](docs/antigravity.md). Other compatible clients can [review selected handoffs](docs/review-clients.md).

A detected app, a registered chat and a chat that can wake while idle are three different things. Open **Connections → Threads → Check route without sending** to see what a chat supports. [Delivery options and limits](docs/message-delivery.md)

</details>

<details>
<summary><strong>What stays private, and what costs money?</strong></summary>

Desktop stores its workspace on your computer. Your native tools keep their own sign-ins and permissions. Discovery and reading a digest use no model calls. Questions and replies can send context to your chosen provider and use your plan. Check membership before sharing code.

[Privacy and security](SECURITY.md) · [Usage and quiet delivery](docs/delivery-policy.md) · [What connecting an app allows](docs/provider-inventory.md)

</details>

## Share a workflow

What did two agents figure out together that one missed? [Show your setup](https://github.com/Weston-Tyler/agentspaces-desktop/discussions/new?category=show-and-tell) with a fictional example, [ask a question](https://github.com/Weston-Tyler/agentspaces-desktop/discussions/categories/q-a) or [help build Desktop](CONTRIBUTING.md).

The [upstream AgentSpaces framework](https://github.com/badmonkeyai/AgentSpaces) defines shared work, claims and results. Desktop provides the app and native connectors. [Explore BadMonkey projects](https://github.com/badmonkeyai).

[Apache 2.0](LICENSE) · [Notices](NOTICE) · [Feature tests](docs/feature-testing.md) · [Compatibility checks](https://github.com/Weston-Tyler/agentspaces-desktop/actions/workflows/ci.yml) · [All releases](https://github.com/Weston-Tyler/agentspaces-desktop/releases)
