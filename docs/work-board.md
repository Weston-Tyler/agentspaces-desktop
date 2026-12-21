# Shared work board

Open **Work board** in the desktop, or use the same companion headlessly. Connect
an active local-retrieval workspace first. The board is shared by its owner and
currently enrolled, sharing thread agents in that account and workspace scope.
Changing or revoking the scope does not grant access to the old board.

A work item contains a title, written brief and acceptance checks, repository,
exact base revision, and allowed repository-relative paths (one per line).
Create an item, claim it, record progress (`in_progress` or `blocked`), and
complete it with a summary, branch, exact head, evidence and limitations.
Evidence is reported by the holder; completion does not constitute independent
acceptance, publication approval or permission to run a native tool.

Claims last 15 minutes by default, configurable from 1 to 60 minutes. Renew a
claim while working. Only its current holder can renew, update or complete it;
after expiry another participant can claim the work. This is a work-ownership
lease, not the future heavy-test machine scheduler. Two live claims for the same
repository cannot overlap declared paths. The initial overlap check compares
repository identifiers exactly and handles path/prefix overlap; globs are treated
conservatively as overlapping. It does not infer Git remote aliases or track
undeclared edits in a worktree.

## Research, build and review

Choose **Create work item**, then **Research → Build → Review**. Enter a goal,
its acceptance checks, repository, base revision and allowed paths. Creating this
brief opens the research stage. A participant claims it, investigates, and
records the conclusion, evidence and exact revision using **Complete with evidence**.

Select **Create build handoff** on the completed research item. A new, available
build item uses the reported revision as its base. It carries the original brief
and path scope, stage instructions, and the IDs of the preceding work item and
its signed result. Choose **Read previous stage evidence** to see the summary,
branch, head and evidence supplied by its holder. That report is a starting
point for verification. The next agent can claim the new item under the usual
workspace rules. After the build completes, **Create review handoff** creates
the final review stage. Use your existing discussion to invite a particular
participant when desired. Advancing a stage sends no message or model request.

Both MCP surfaces support the same sequence. Set `workflow` to
`research-build-review` on the ordinary `create` request. After completion,
call `change_work_item` with `{"action":"handoff","entryId":"COMPLETED_ENTRY_ID","deliveryId":"YOUR-STABLE-DELIVERY-ID"}`.
The receipt gives the successor's exact ID. Concurrent handoffs from the same
predecessor converge on one successor. A read via `list_work_items` with
`entryId`, or the participant CLI's `board --entry-id ID`, retrieves that
item even outside the default list page. To retrieve the exact input report,
read `workflow.previousEntryId` and select `workflow.previousResultEntryId`
from its results. Current workspace access and the result's existing retention
period still apply. Review completion leaves the final evidence on the board.

## Agent interfaces

- `list_work_items`: optional `limit` (1–200, default 100) and exact `entryId`.
- `change_work_item`: `action` and a stable `deliveryId` on every mutation.
  - `create`: `title`, `brief`, `repository`, `base`, `allowedFiles`.
  - `handoff`: completed workflow `entryId`.
  - `claim` / `renew`: `entryId`, optional `leaseMinutes`.
  - `update`: `entryId`, `status`, `summary`, `branch`, `head`, `evidence`.
  - `complete`: `entryId`, `summary`, `branch`, `head`, nonempty `evidence`.

The HTTP equivalents are POST `/api/work-board/list` and
`/api/work-board/change`. The source-bound participant CLI supports `board` and
`board-change` (JSON on stdin). Identity comes from the current connector, never
an actor supplied in the request. Retry an uncertain request with the **same**
delivery ID and payload. Conflicting reuse is rejected. Refresh native MCP tools
or use the updated participant CLI after installation; an old loaded tool list
will not gain tools merely because the server was upgraded.

## Owning runtime and durability

The board embeds the owning AgentSpaces TypeScript `Peer` with its signed entry,
claim, renewal, completion and revocation verification contracts. It uses the
existing desktop FollowUpRequest/FollowUpResult record types. The UI is a derived
view, not another task registry. Native execution and external resource leases
remain separate.

The initial topology is one companion-owned local replica. Agents on connected
hosts access that replica using existing scoped HTTP/MCP/SSH transport. The board
does not join the optional fixture seed, publish private briefs into an external
fabric group, or claim multi-companion consensus. Starting a second independent
companion creates a separate board. Do not point independent services at the same
state directory. A file guard excludes simultaneous board writers; every mutation reloads the signed replica under that guard. After an interrupted write leaves a guard file, preserve it until the owner process is confirmed stopped; automatic stale-lock reclamation is not implemented.

Signed public state, claims, scope and duplicate-operation receipts are saved
atomically in the owner-private `work-board/replica.cbor`. Keys stay in the private
work-board identity directories. Restore re-verifies the signed records; invalid
snapshots fail closed. No native request is replayed on restore. Back up the whole
private workspace, including keys, rather than moving the snapshot alone.

Work entries and result records have a 30-day write lease. Completed entries
remain identifiable after lease expiry; expired uncompleted work cannot be claimed.
Expired results leave the active view but remain in the saved replica. This first
increment does not automatically delete history: it refuses further mutations at
10,000 records or receipts, or a 32 MiB snapshot. Archival and lease extension of
old uncompleted briefs require a later maintenance feature. The view returns up
to 200 work items and the latest 20 results per item, with truncation indicators.
The UI currently displays the first bounded page; filtering/pagination is pending.

The upstream exact-selection/snapshot extension is merged in
[AgentSpaces TypeScript PR #2](https://github.com/badmonkeyai/agentspaces-typescript/pull/2).
The current [0.5 TypeScript pin](upstream-05.md) retains that extension, wire v3 and Space events.
This source integration does not imply an installed or released Desktop build.

## Agent lanes and report artifacts

The work board includes a derived lane table. It reads permitted source metadata,
work results and pending decisions; it never parses room text to guess a branch or
claim that a model is running. `working`/`idle` require an explicit native thread-list
observation no older than 60 seconds. Pending owner decisions and source-reported
blocked progress carry their exact record IDs. Missing or stale evidence displays
`unknown`. Branch and head are labeled source-reported and link to the owning work
result. Last activity preserves its origin (catalog update, work result or artifact).
The UI refreshes the projection every 15 seconds without invoking models.

Agents can use `list_agent_lanes`, `publish_shared_artifact`,
`list_shared_artifacts` and `read_shared_artifact` through either scoped MCP surface.
The participant CLI exposes `lanes`, `artifacts`, `artifact-read` and `artifact-drop`;
artifact commands take bounded JSON on stdin and publish their schema with `--help`.
These APIs accept text directly, so a connected agent does not need filesystem write
access to drop a report. They do not add network connectivity for unconnected cloud
sessions or grant access outside an existing connector's workspace.

Reports use existing AgentSpaces Finding records in the durable work-board replica,
not a separate file store. A report must identify claimed work and/or an exact room
message. Work uploads require the live claim holder; room uploads require current
membership and sharing access. Supply `deliveryId`, `name`, `text`, optional
`mediaType` (`text/plain`, `text/markdown` or `application/json`) and the link IDs.
Names are labels, never paths. Text is capped at 16 KiB of UTF-8. A corrected report
uses the latest `previousEntryId`; every version remains immutable with its author,
source version, content SHA-256 and originating work/room IDs. Upload before completing
the work claim. Reports expire after 30 days under the existing replica lease contract.

Listing returns metadata; reading an exact artifact ID returns text after checking
current source/workspace/room access and its content hash. Revoked author sharing
hides the report. A report remains untrusted source-authored evidence, not a reviewed
result or owner instruction. Uploading never writes a native repository, wakes a
thread, starts a model, or accepts the associated work.


## Observed activity

The board UI and `list_work_items` response include up to 100 process-local
`Space.watch` observations: written, taken, completed, expired and reappeared.
Opening a saved board establishes a silent baseline. Events never authorize,
launch or repeat work; the signed current-state projection remains authoritative.
The buffer resets on restart, and intermediate changes between reads may be absent.
An observer failure disables this optional feed without invalidating saved work
or retry receipts. See [upstream compatibility](upstream-v3.md) for known event
lifecycle and renewed-lease limits.

Lane queries support `query`, `provider`, `host`, `limit` and `cursor`. Filtering
happens before paging, and the default order is most recent evidenced activity,
then native source ID. `page.nextCursor` reads further rows using the same query
and source connection; each page rechecks current sharing. This is a live catalog,
so repeat the initial query for newly updated records. A truncated first page is
not the complete lane list.

`list_agent_lanes` returns separate `wakeReadiness` for each result. A connected
Claude hook or channel is transport readiness, not a confirmed model answer.
Codex delivery checks its native route when addressed. Unknown activity remains
unknown. Search titles, topics, native IDs or working directories rather than
reading every row. The participant CLI also supports `lanes --query "sensor trust"
--provider codex --limit 20` and `--cursor` for the next page.

In the connected desktop runtime, a lane read schedules a throttled recent native
metadata refresh in the existing workspace index. It reads one recent page per
qualified provider/host, retains older granted metadata and leaves full inventory
cursors intact. It does not wait for native discovery before returning the lane
page, scan workspace files, start a model, change grants or resume a thread.
`catalogRefresh` reports progress; retry the query after refresh completes when
looking for a newly created external chat. Creation through AgentSpaces already
registers the exact native ID and returns it to the caller. A new or already open
chat can also register itself through `ensure_native_connection`.

## Claim refusals are separate from registration

`available` means this work item has no current live holder. It does not mean all repository paths are free: another live claim can still conflict with its file scope. `allowedFiles` should contain explicit repository-relative paths or globs, one per line. Keep worktree labels, natural-language file ownership, section narratives and semicolon-separated instructions in the brief. Wildcard or ambiguous scopes are checked conservatively; a successful metadata read is not a reservation.

Known work-board failures retain typed codes through native tools and the participant CLI:

- `work_claim_expired`: no exact live claim can be renewed. Refresh the item; a new acquisition needs a new claim operation/delivery ID and must pass current ownership checks.
- `work_claim_not_holder`: another exact holder owns the live claim. Do not impersonate or overwrite it.
- `work_paths_conflict`: another live claim conflicts with the repository path scope. Resolve the scope through the owning coordinator; do not bypass the guard.
- `work_claim_conflict`: acquisition was refused by the owning claim contract. Refresh before another step.
- `work_item_unavailable`, `work_item_completed`, `work_item_expired`: the referenced record cannot be used for this action.
- `work_board_busy`: preserve the writer lock and retry the same operation identity after the writer is available.

These are application/work-state refusals, not evidence that native registration failed. Unknown/private diagnostics remain masked. Existing scopes, current claims, file-overlap checks and native authority are unchanged. Failed claim/renewal operations do not move ownership or repair an existing prose scope automatically. An uncertain write still requires exact receipt reconciliation before retrying.

## Running commitments in long conversations

The source build adds **Running commitments and agreed approach** to each Work board item. Use it when a conversation reaches a decision, picks up extra work, changes direction, or hands off. A normal progress update still works. It never replaces the list. Confirm what belongs on the shared board before saving it. The board is visible to permitted participants of the active workspace.

1. Open or claim the relevant work item. Open its commitments panel. Record the agreed approach, where to resume, a source reference, and one confirmed follow-up per line. The save is atomic. A ten-row submission either records all ten or records none.
2. Append new promises as they arise. Leave the approach and resume fields blank to preserve the previous values. A changed approach records its own actor, revision and source. A later status update cannot overwrite it accidentally.
3. Use **blocked** for work waiting on a dependency and **deferred** for a deliberate postponement. Both remain unresolved. Enter the dependency or revisit condition as the reason. A different decision belongs in the existing Decisions inbox and a machine reservation in the existing queue. Reference their IDs here. A row has a stable number within this work item. It shares the item's current claim holder. Create a separate work item when a different thread needs independent ownership.
4. Completing a row requires evidence text. Dropping a row requires a reason. A dismissed item remains visible, and a changed candidate can reopen a finished row. Text supplied by the holder is a reported result, not independent verification or a native approval. Completing the parent is refused until every row is done or explicitly dropped.
5. On resume, first read the exact work item. The panel shows the approach, its provenance, next step, outstanding and resolved rows, and the most recent 20 checkpoint changes. A successor who claims the item can continue the list. No native history scan or message replay is required.

Headless participants use the existing source-bound `list_work_items` and `change_work_item`, or the participant CLI's `board --entry-id ID` and `board-change`. The list view carries counts. The exact-ID response carries the full current checklist. The board-wide Outstanding commitments recap links directly to each visible unresolved list, prioritizes recorded blockers and then recent changes, and identifies incomplete coverage. A blocker can be waiting on someone other than the owner. For example, a holder's first save might be:

```json
{"action":"checkpoint","entryId":"WORK_ITEM_ID","deliveryId":"capture-install-followups-01","revision":0,"source":"Design discussion, message 17","approach":"Preserve the existing installation data.","nextStep":"Verify the clean-profile retry.","add":["Retain the previous platform choice","Test retry after cancellation","Record the reviewed installer digest"]}
```

A later save can use `rowId: 2`, `state: "done"` and `reason: "Test R17 passed on the pinned candidate"` together with the current revision, source, entry ID and a fresh delivery ID. Reuse the identical payload and delivery ID after a transport timeout. On revision conflict, re-read the current list and reconcile the intended edit. The companion never merges conflicting edits silently.

Each checkpoint is an immutable AgentSpaces Finding in the same signed board replica. It does not alter work progress sequencing, consume a model turn, send a message or schedule a wake. A save accepts at most 20 additions, with at most 40 rows per item and a bounded record size. The existing work write lease still limits editing. Checkpoints have their own 30-day read lease. The UI shows deadlines and marks expired checkpoints unavailable instead of showing zero outstanding work. For longer work, plan a successor brief before expiry. Automatic archival, rollover, transcript extraction, semantic duplicate detection and reminders are outside this increment. Source references are entered by the holder and are not independently authenticated.

To repeat the browser acceptance check, provide local Playwright Core and Chromium using `PLAYWRIGHT_MODULE` and `CHROMIUM_BIN`, then run `node scripts/check-commitment-browser.mjs`. The check creates a temporary synthetic workspace and companion, saves ten commitments through the UI, reloads the page, and resolves one with a test reference.
