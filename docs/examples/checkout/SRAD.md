# Checkout · Engineering control document

[Coordinator walkthrough](../../claude-coordinator.md)

**System Requirements and Architecture Document (SRAD) · Revision 3 · Fictional excerpt**

This team keeps one file in Git. The project owner decides policy and accepts the result. Claude Code prepares revisions for review. Use your existing project document and naming conventions. Desktop does not create or synchronize this file automatically.

| Revision | What changed | What remains open |
| --- | --- | --- |
| 2 | Recorded a one-hour server retention window | Confirm how long a phone retries |
| 3 | Added the 24-hour client window and the missing boundary tests | Decide D-12 before changing the server |

## 4.2 Retry after a lost receipt

**Status** — Open, awaiting the owner's decision.

**PAY-42 · Required** — Once a payment succeeds, losing the receipt and retrying the same order must never cause a second charge.

## 6.4 Call flow and current behavior

The phone reuses an order key. The server can return the earlier outcome while it remembers that key. The current server remembers keys for one hour. The client retries for up to 24 hours. The behavior after expiry is unresolved.

1. The phone persists the order key before submitting payment. The payment service records the original outcome.
2. The connection drops before the phone receives the receipt. The phone reuses the same key on reconnect.
3. The server finds the earlier result during the first hour. At 61 minutes the lookup can miss. The team has no evidence yet about the charge count in that case.

## 6.8 Decision D-12 · Awaiting the project owner

Retain the key for the full retry window, or look up the original payment before allowing a late retry? The team recommends testing the retention option first. Define what happens at the exact boundary and when the phone is offline longer than the supported window.

## 7.5 Traceability for PAY-42

**Evidence so far** — 120 retries in the first hour produced one charge. That leaves 23 hours without a result. Whether a second charge occurs remains unknown.

| Owner | Scope | Evidence still required |
| --- | --- | --- |
| Claude Code | This document | Owner's decision, integration revision and complete comparison |
| Codex API | Server | Lifetime, lookup and expiry behavior at the proposed revision |
| Codex tests | Replay | Retry at 61 minutes and at both sides of the 24-hour boundary |
| Antigravity | Mobile | Reconnect after a lost receipt, including a phone restart |
| Grok Build | Read-only review | Challenge one uncovered case and check it against the integrated result |

## 8. Order of work

First reproduce the gap. After the owner decides D-12, revise §4.2 and §6.4 together and record the new revision. Give each writer that revision and a separate Git worktree. Test the combined result before marking PAY-42 complete.

### Acceptance

- [ ] Record the reviewed base commit, proposed heads and final integration commit.
- [ ] Reproduce the original lost receipt against the base.
- [ ] Demonstrate exactly one charge for the same order across the agreed retry window.
- [ ] Demonstrate that a different order can still be paid.
- [ ] Document behavior outside the supported window and record the owner's decision.
- [ ] Attach reproducible evidence and limitations for the combined change.

### Return format for each chat

```text
Requirement and work item
Repository, base, branch and tested commit
Files changed or reviewed
Test command, input and observed result
Evidence link accessible to the intended readers
Remaining uncertainty and decision needed
```

**Review log** — Append the date, decision reference, accepted revision and evidence when the owner closes the requirement. Keep prior outcomes visible when a later revision changes the result.
