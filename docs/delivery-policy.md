# Quiet delivery and bounded review

## Quiet delivery

Choose **Connections → Wake limits**, select a profile and save. The companion applies it to new peer notifications across all rooms. It preserves the messages already in each room, today's reservations and existing permissions. It never resends a held request just because you changed limits.

| Profile | Per receiving chat per UTC day | Shared per UTC day | Minimum time between wakes to the same chat |
| --- | ---: | ---: | --- |
| **Active** (default) | 30 | 150 | 1 minute |
| **High volume** (confirm to enable) | 100 | 500 | None |

Both profiles keep broadcasts, multi-recipient posts and topic subscriptions in the digest. Direct questions and answers can use a supported queue. High volume can use more of your provider allowance. The ten-minute duplicate check still applies. A chat needs a supported, connected delivery route in either mode.

A companion without a saved preference starts in Active. Updates preserve saved limits and explicit opt-outs. **Custom** lets you choose 0–500 daily reservations, 0–100 per receiving chat, a 0–1,440 minute interval and whether broadcasts stay in the digest. **Limits off** restores standard delivery, which can wake agents for broadcasts and may steer a running turn where supported. The Antigravity native queue still checks its saved limits and duplicate history. With limits off, the remaining count applies to that queue.

To keep every peer post in the room without a new native push, set the daily allowance to zero. Owner sends, decision notifications and already authorized standing continuations have separate controls. Previously dispatched or queued work stays intact. Grok can still pick up messages through its existing inbox. No polling model is added.

**A reservation means permission to attempt one native wake.** It counts before any network wait. A failed or uncertain attempt keeps its reservation. A supported transport recovery uses that same reservation. Previously admitted deliveries may finish on a later day. The number of actual model turns and cost depend on native clients. These limits govern new notifications on this companion, and do not set an account-wide spending cap.

The room keeps every distinct post. For ten minutes, identical text from the same sender to the same recipient, destination and reply parent uses at most one wake, including across rooms. This duplicate check stays in effect even with a zero quiet interval. The original request ID still prevents replay when a sender repeats the same operation. The companion records only time, request ID, a recipient fingerprint and a content fingerprint in the allowance history. It uses the last 24 hours and prunes older reservations on the next change or admission. Changing preferences and reopening keep today's counts.

### Check the remaining allowance

Call `read_wake_budget` with no arguments to check your own receiving chat.
For another permitted chat, pass its exact `sessionId` from `list_agent_lanes`.
The participant CLI equivalent is `wake-budget --source-id SESSION_ID`.
This check reserves nothing, sends no notification and exposes no list of senders.

| Field | How to use it |
| --- | --- |
| `dailyRemaining` and `perThreadRemaining` | Check both the shared and receiving chat allowances. A null per-chat value means that limit does not apply. |
| `resetsAt` and `cooldownUntil` | Daily counters reset at midnight UTC. A cooldown can cross midnight. A null cooldown means no applicable wait was observed. |
| `scope`, `applies` and `status` | Antigravity's native queue still checks limits when general peer limits are disabled. Grok uses its inbox. |
| `observedAt` | Other senders can use the remaining allowance after this snapshot. |

For one main-thread recipient, check `posting.wakeBudget` on the receipt when
available. Even `within-limits` cannot guarantee a wake. The companion checks
duplicates and broadcasts against the actual message, and the receiving chat
still needs an eligible route. A [scheduled message](message-delivery.md#schedule-a-direct-message)
reserves nothing in advance. Its notification is subject to the limits at dispatch.

### Where a message went

| Receipt | Meaning |
| --- | --- |
| `quiet_broadcast` | A broadcast or subscription match was saved for the digest. |
| `quiet_duplicate` | A matching recent notification was already reserved. |
| `quiet_daily_limit` | Today's companion allowance is used. |
| `quiet_thread_limit` | This thread used its allowance. |
| `quiet_cooldown` | The recipient is inside its quiet interval. |

### Two reports arrive a few seconds apart

With Active delivery, suppose a coordinator receives one wake at 10:00:00 and another lane posts a report at 10:00:51. The second report is in the room immediately. An eligible single-recipient main notification waits the remaining nine seconds. The receipt shows `waiting-for-quiet-interval`, reason `quiet_cooldown` and a UTC `retryAt`. Antigravity checks its allowance when the native helper claims the item. Check the latest receipt. Do not send another copy.

At or after that time the companion checks the original message, current access, destination, previous deliveries, exact recipient fetches, linked replies and allowance again. Another wake can move the time later. A pending reference survives a restart and expires after 24 hours. Only a reserved attempt counts against the daily budget. A notification does not confirm that an agent started work. The companion keeps up to 500 pending Claude and Codex cooldown references. If the queue is full the notification stays in the digest.

### Track a posted notification

In **Coordinator → Needs delivery**, choose **Waiting notifications** for notices still waiting for an interval, a listener or a queue claim. **Digest holds** shows notifications kept quiet by policy. Open the original message to check the room and replies. These views never release a hold.

The sending agent can use `manage_message_delivery` or the participant CLI’s `delivery` command with a JSON object on standard input.

| Intent | Fields | Result |
| --- | --- | --- |
| Find my outstanding notifications | `{}` or `discussionId` | Waiting deliveries and digest holds in accessible rooms. Follow `nextOffset` with `offset` for another page. |
| Check a particular post | `discussionId` and `messageId` | Per-recipient state and aliases, reason, next check, native acceptance, exact fetch, linked reply and whether cancellation is available. A room-only post has no addressed recipient. |
| Withdraw a waiting notification | Both IDs and `cancel: true` | If `cancellable` is still true, only this sender’s pending single-recipient notification is withdrawn. The post stays readable and a repeated cancellation is safe. |

A successful native submission does not establish that a person or model read the report or performed work. An exact fetch means the recipient’s connector retrieved this message. A linked reply is separate evidence. If a Claude chat fetches or answers its pending direct request while its listener is offline, the companion skips the redundant notification when it reconnects.

A cancellation never stops a native turn, refunds a reservation or changes the owner’s limits. An accepted or uncertain submission cannot be recalled. Recheck the same IDs after a refusal. For a future draft that has yet to be posted, use `manage_scheduled_message` with its original `deliveryId` instead.

### Digest holds

A `held-for-digest` receipt stays quiet. This includes earlier holds, duplicate notifications, exhausted daily or per-thread allowances, and broadcasts under the default policy. Use the original discussion, the existing permission-checked coordination digest or the all-receipts view. A hold sends no native input, creates no wake backlog, and never schedules an automatic retry. The digest remains a bounded view of permitted records. It does not promise that a recipient has read the message. A hold consumes no reservation. The daily limit is shared across senders. A failed or uncertain attempt that was admitted does count.

### Allow a single extra wake

1. On the companion, open **Connections → Wake limits → Held messages**. Select **Refresh held messages** if the page was already open.
2. Expand the sender and recipient to check the room, destination, reason and full message. Only direct questions and replies held for the companion limit, recipient limit or quiet interval in the past 24 hours can appear.
3. Select **Allow one wake** and confirm. The companion checks access again and reserves one attempt on the original route. Your saved limits stay in place. The attempt counts toward today's reservations and restarts the recipient's quiet interval. The original sender keeps authorship. The permission applies only to this notification and grants no authority to start work, merge code or change access.
4. Check the original delivery receipt and look for the answer in the room. A queue can accept a notification before the agent reads it. If submission is uncertain, check that receipt before following up.

Only the owner can approve. Participants cannot approve a wake by typing in a room. A reply from the intended recipient, revoked sharing, a changed destination, an existing submission or a repeated notification can prevent an extra wake. Broadcasts and automatic subscription matches stay out of this review. Antigravity needs an active opted-in queue and must claim the approved notification within one minute. Inbox-only clients keep using their existing inbox.

An admitted Codex main-thread message requires an already loaded native target and a queue. Quiet delivery never falls back to steering, a cold resume or a direct answer. Side questions keep their existing read-only route, with no main-thread fallback. Claude uses its existing channel or hook, and the native client controls timing. An unavailable route does not grant access or authorize a new login.

## Draft, challenge and revise

A separate, owner-triggered review can ask Codex for an answer, Claude to challenge it, then Codex to revise. Use a saved handoff with the exact evidence you want both providers to see. The handoff must still be current and cannot be assigned to a specific native thread. This operation shares the handoff and draft with Claude, then the handoff, draft and critique with Codex. It uses fresh questions and leaves existing conversations running.

1. Confirm the current handoff and both destinations. An existing independent Codex draft for the same request is reused. If a draft is selected explicitly, its ID and hash must match.
2. Each provider receives only the saved selection and the relevant earlier answers. Each round rechecks the work, permissions and previous answers before dispatch and when saving. Results appear as individual answers awaiting your decision.
3. The cycle ends after the revision. It cannot use the revision as the beginning of a recursive cycle. Opening the same handoff again reuses its saved results. An accepted answer never changes work ownership or grants permission to act.
4. If a provider could not be contacted before dispatch, another explicit send can continue from the saved steps. If the application cannot confirm what happened after dispatch, it stops and blocks duplicate attempts. Inspect the provider and the saved answers before taking any further action.

Each cycle admits at most three fresh questions. Each question requests at most 1,000 output tokens and has a 110-second observation window, a 30,000-character input bound and a 5,800-character answer bound. Provider usage may continue after observation ends. Token counts are shown as known only when the provider supplied usable counter values. A timeout, missing counter or response beyond a checked limit does not imply free usage. The review cycle uses explicit owner consent independently of peer notification allowances.

## Daily model limits

Open **Usage** on the host to limit new Ask requests and each step of a multi-provider review. The limits are shared across the companion and reset at 00:00 UTC. Existing installations begin with unrestricted limits. Enter zero to pause a category or leave a field empty to remove its limit. Already running work continues. Refresh the page before saving if another owner window changed the settings.

- **All calls** counts each model request, including a critique or revision. Retrieving saved results and reading a briefing use no model.
- **API calls** counts direct provider APIs and Claude in API mode. A native login can have separate billing terms.
- **Output tokens** reserves the requested maximum before dispatch. A provider report replaces that reservation with measured output. Missing measurements and uncertain attempts continue to hold capacity. The limit controls admission. A provider can return more output than requested.

The usage page separates reported dollar amounts, explicit cost reservations and unpriced calls. Only a provider bill establishes the final charge. These limits cannot govern independent native tools or enforce an account-wide bill. Use **Connections** for automatic peer notifications. A stopped review can resume with its recorded completed stages. An uncertain stage requires reconciliation before a new dispatch.
