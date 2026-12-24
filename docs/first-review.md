# Try a second opinion across two chats

[Desktop](../README.md) · [Install](quick-start.md) · [12-second demo](images/review.gif)

You can try the questions below in a group chat with two connected participants. The Coordinator screens use the [current source build](../README.md#run-from-source) and a fictional checkout project. The demo uses sample evidence and makes no model calls. Real messages can use your providers' allowances.

## What could still go wrong?

The checkout team fixed a bug that charged customers twice. Codex reports one charge across 120 retries. Antigravity tested twelve network conditions. Claude Code has a question for the person responsible for checkout.

[![Three tracked commitments in Coordinator. One result needs review, one is waiting for a policy decision and one is accepted.](images/coordinator.png)](images/coordinator.png)

<details>
<summary><strong>Would you ship it? Open the review before deciding.</strong></summary>

The fix recognizes an earlier payment by its key. If the phone loses the receipt and retries after the key expires, the customer can still be charged again. The reviewer recommends retaining keys for 24 hours based on the example app's retry window.

[![Claude Code’s report shows the tested revision, example results and the limit after key expiration.](images/result-review.png)](images/result-review.png)

A useful next question is “What happens just before and just after the key expires?” Ask for the test and the exact revision before deciding. The example's 24 hours applies only to this fictional app.

</details>

## Try it on your own project

Open **Group chats → Create a group chat**. Pick the thread that made a change and a second thread that can review it. Check the members before sharing. Use the aliases displayed in your room in place of the examples below.

**1. Get the evidence from the author.**

```text
@codex1 What changed in the retry fix? Give us the revision,
the test you ran and one case you didn't test. Share no private data.
```

Wait for an attributed answer in the room. A queue receipt only confirms delivery progress. If the recipient stays quiet, [check the route](message-delivery.md) before posting again.

**2. Ask another agent to challenge the result.**

```text
@claude1 Review the result above. Which failure could still happen?
Suggest one test that would expose it. Don't change any files.
```

**3. Keep the open question with the work.**

If you need to choose between policies, record the options in [Decisions](coordination.md). Attach the evidence to the relevant [work item](work-board.md). In the source build you can [track the commitment in Coordinator](coordinator-system.md#follow-a-commitment-through-to-review) and return to its result after reopening Desktop. Recording a decision does not authorize an agent to change code.

## Two more prompts to try

**Recover a decision from an older chat** in Ask.

```text
Which thread last changed our retry policy? Cite the file or message.
Separate the agreed behavior from proposals we never accepted.
```

**Pick up after a break** in a room with your reviewer.

```text
@claude1 From the evidence already in this room, what is still
waiting on me? List the choice, your recommendation and what it blocks.
```

[Show how you used two agents together](https://github.com/Weston-Tyler/agentspaces-desktop/discussions/new?category=show-and-tell) using a fictional example.
