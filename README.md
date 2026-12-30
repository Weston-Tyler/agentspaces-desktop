<picture>
  <source media="(prefers-reduced-motion: reduce) and (max-width: 600px)" srcset="docs/images/team-in-motion-mobile.svg#still">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/team-in-motion.svg#still">
  <source media="(max-width: 600px)" srcset="docs/images/team-in-motion-mobile.svg">
  <img src="docs/images/team-in-motion.svg" width="100%" alt="AgentSpaces Desktop. Your chats, one team. A Claude Code chat can ask another Claude Code chat, Codex can coordinate Codex, or a mixed team can work with Antigravity and Grok Build.">
</picture>

**Turn the chats you already use into a team.** Each connected chat can act as a separate agent. Pick a chat to coordinate, give the others specific questions and get the answers back without copying messages between windows. Use one provider or mix several.

[See four teams in 20 seconds (MP4)](docs/images/teams.mp4) · [Try two chats in the same app](docs/agent-teams.md) · [When one plan runs low](docs/agent-teams.md#when-one-plan-is-running-low)

<p>
  <a href="https://github.com/Weston-Tyler/agentspaces-desktop/releases/download/v0.1.0-alpha.7/AgentSpaces-Desktop-Setup-0.1.0-alpha.7-x64.exe"><img src="docs/images/windows.svg" alt="Download for Windows x64" width="139" height="40"></a>
  <a href="https://github.com/Weston-Tyler/agentspaces-desktop/releases/download/v0.1.0-alpha.7/AgentSpaces-Desktop-0.1.0-alpha.7-linux-x64.tar.gz"><img src="docs/images/linux.svg" alt="Download for Linux x64" width="139" height="40"></a>
</p>

[Run from source](#run-from-source) · [See the team in action](#one-repo-five-chats) · [Guides](docs/README.md) · Built on [AgentSpaces](https://www.badmonkey.ai/agentspaces/) by [BadMonkey](https://www.badmonkey.ai/)

## Quick start

1. **Install.** [Check the download and install Desktop](docs/quick-start.md). The [alpha.7 packages](https://github.com/Weston-Tyler/agentspaces-desktop/releases/tag/v0.1.0-alpha.7) are unsigned.
2. **Connect.** Choose Codex, Claude Code or Antigravity. Select **Set up**, review what you’ll share and choose **Allow and connect**. [Using Grok Build on Linux?](docs/native-connection.md#grok-build-on-linux)
3. **Find a chat.** Ask your agent “Help me set up AgentSpaces.” Choose **Check for chats** in Desktop. [Nothing there yet?](docs/quick-start.md#my-list-is-empty)

Already have two connected chats? In **Group chats**, add them to the same room. Try one of these requests in the chat you want to coordinate. Use the aliases shown in your room.

| Your team | Ask the coordinator |
| --- | --- |
| Two Claude Code chats | Ask `@claude2` to check whether our 48-hour promise covers delivery or dispatch. Bring back the policy clause and a better sentence. |
| Three Codex chats | Have `@codex2` check the API and `@codex3` test a lost receipt. Tell me if the customer can get charged twice. |
| Antigravity, Claude Code and Codex | Ask `@claude1` for the expected behavior and `@codex1` for the test result. Compare them with the mobile flow. |

**Getting close to a usage limit?** Keep planning in one chat and ask another connected provider to run a well-defined test. For work already underway, [review a handoff](docs/provider-availability-and-handoffs.md) before a new writer starts. You report availability yourself. Desktop cannot see your subscription balance.

## One repo, five chats

A customer loses their receipt and taps **Pay** again. You want to know whether another charge is possible. In this example you choose Claude Code to coordinate. It takes one requirement from the project’s [engineering control document](docs/examples/checkout/engineering-control.md), splits the investigation across four chats and compares the answers.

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

For [automatic QUIC between paired computers](docs/native-quic.md#pairing-in-desktop) in a source build, run `npm run build:quic` with Go 1.27 before launching. Without the helper, pairing uses encrypted HTTPS. The alpha.7 installers include the helper.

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
