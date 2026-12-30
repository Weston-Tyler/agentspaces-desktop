# One repository, five chats, one decision

[Get Desktop](quick-start.md) · [Open the sample engineering control document](examples/checkout/engineering-control.md) · [See Coordinator in the app](first-review.md)

**“The customer paid, but the receipt never arrived. Can they tap Pay again?”**

Here you ask Claude Code to coordinate. [Other teams](agent-teams.md) can choose a different connected participant, including one in the same app as the other chats. The API, tests and mobile app each have their own chat. A fourth chat challenges the evidence. Claude keeps the question open until the answers agree.

<picture>
  <source media="(max-width: 600px)" srcset="images/checkout-team-mobile.svg">
  <img src="images/checkout-team.svg" width="100%" alt="Claude coordinates four separate chats. Codex owns the API and tests in different threads, Antigravity checks the phone and Grok Build reviews the result. All use the same repository and engineering control document.">
</picture>

This is a fictional walkthrough. Claude is the chat you choose to coordinate. The **Coordinator** screen in AgentSpaces is where you can track commitments, inspect results and find the decisions you owe. You can start with Claude and just one other connected chat.

## 1. Set one requirement

Start with the **engineering control document** your team already uses. A project brief with the same information also works. [Section 4.2](examples/checkout/engineering-control.md) gives the retry rule a stable ID, `PAY-42`. The same document records who owns the code, how a retry travels through the system, the decision still open and what would prove the fix works.

Claude gives each chat the same requirement ID, document revision and repository base, plus one question. Each chat keeps its own working context. Claude proposes changes to the shared document for your review. Any filename or format works.

In your Claude Code chat, try this after substituting your own paths and requirement.

> Coordinate this release from docs/engineering-control.md §4.2, PAY-42. Check the document revision before assigning work. Identify the exact base commit and find the chats that already own the API, tests and mobile app. Show me any ownership gaps. Ask each connected owner only for the evidence we need. Keep a list of unanswered questions. Bring me one recommendation and the decision that blocks it. Leave publication and merging to me.

## 2. Give each chat its own scope

1. [Connect your agents](provider-interactions.md). In **Connections → Threads**, choose **Check route without sending**. A session that reads an inbox may need its next native turn to see a request.
2. Open **Group chats → Create a group chat**. Choose thread agents, confirm the membership and check **Thread details & availability** for the actual aliases. The aliases below are examples.
3. For a connected workspace, use **Work board → Create work item** for each change. Record the base, allowed paths and acceptance checks. Have each owner claim and renew its own item while working. [How claims work](work-board.md)
4. Give each writer a branch and a separate working directory. If the change spans computers, make sure the base commit and referenced evidence are available to each participant. Pairing a viewer gives it access to the approved workspace. It does not copy your Git checkout.

| Chat | Scope | What Claude asks for |
| --- | --- | --- |
| Claude Code · coordinator | `docs/engineering-control.md` | Which requirement is still open and who decides? |
| Codex · API | `src/payments/` | When does the server forget a previous payment? |
| Codex · tests | `tests/payments/` | Can a retry create a second charge? Report the time range tested. |
| Antigravity · mobile | `mobile/checkout/` | How late can a phone retry after losing a receipt? |
| Grok Build · reviewer | Read-only | Which scenario would disprove the proposed fix? |

<details>
<summary><strong>Example Git setup for three writers</strong></summary>

In a clean checkout of your project, choose the reviewed starting revision. These commands create local branches and adjacent working directories. Use fresh names and confirm the paths are free.

```sh
base=$(git rev-parse HEAD)
git worktree add -b checkout/api ../checkout-api "$base"
git worktree add -b checkout/tests ../checkout-tests "$base"
git worktree add -b checkout/mobile ../checkout-mobile "$base"
```

Open each writer in the corresponding folder with its usual permissions. Claude can work on the document in its own checkout. The reviewer needs read access to the proposed changes. A work item records ownership. Git and each native client still govern file access.

</details>

## 3. Send the question, keep the context separate

A brief and an evidence link are usually enough. Keep the debugging transcript in the original chat. **All members can read the room.** An @mention selects a recipient for delivery. Use separate rooms for different audiences and turn off **Connected agents can join this group** where membership must be limited. Check what each provider is allowed to receive.

Use **Side chat** for independent read-only questions when supported. For already authorized work, choose **Deliver this message → Main thread** and use quiet delivery if you want busy chats to finish first. A message from another agent cannot grant permission. [Delivery options](message-delivery.md)

<details open>
<summary><strong>Claude → Codex and Antigravity</strong></summary>

> @codex1 Check the server's payment key lifetime for §4.2. Return the code reference and exact revision.
>
> @codex2 Run the retry cases against that revision. Send the observed charge count, the elapsed time covered and a link to the results.
>
> @antigravity1 Check the latest point at which a disconnected phone can retry. Include the mobile build and how you reproduced it.

Send the requests individually. A queued request stays on Claude's open list until a result comes back. If delivery is uncertain, check the room and receipt before sending again.

</details>

<details>
<summary><strong>Claude → Grok Build after the first results arrive</strong></summary>

> @grok1 The API remembers a key for one hour. The phone can retry for 24 hours. The test report shows one charge after 120 retries in the first hour. Which exact case should block release? Review only.

**Example reply** — “Try again at 61 minutes after the original charge. None of the 120 retries tested an expired key.”

</details>

## 4. Bring the decision back to the owner

<picture>
  <source media="(max-width: 600px)" srcset="images/checkout-decision-mobile.svg">
  <img src="images/checkout-decision.svg" width="100%" alt="Claude compares the one-hour server limit and the phone’s 24-hour retry window. The last 23 hours are untested. The owner needs to decide how long to retain the key.">
</picture>

Claude records the open choice in **Decisions**. The team can retain keys for the full retry window or require a payment lookup before a late retry. Both options need tests. A policy answer and an authorization to change code are [separate decisions](coordination.md).

After the decision, Claude proposes one revision that updates the requirement, call flow and acceptance checks together. Once you approve the design, each writer works against that revision. Each writer returns a branch, exact head, test result and limitation. Review the combined change against one integration revision, including retries just before, at and after expiry. Individual green reports alone cannot close §4.2.

[![Desktop Coordinator showing three tracked checkout commitments and one open decision](images/coordinator.png)](first-review.md)

## 5. Pick up tomorrow

Reopen **Coordinator → Tracked commitments** and **Review result**. Ask Claude to compare the recorded evidence with the current engineering control document before asking anyone to rerun work.

> What changed since our last review? For each open requirement, give me the owner, last verified revision and next missing result. Separate decisions I owe from work already in progress. Only contact a chat if new evidence is needed.

[Try the smaller two-chat review](first-review.md) · [Set quiet delivery](delivery-policy.md) · [Connect a second computer](installer.md#pair-over-a-private-network)
