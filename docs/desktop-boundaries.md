# Desktop and Business release checks

Desktop is an Apache-licensed companion for people using their own tools. Business adds a controlled exchange between companies. The website and the app use the same four-square mark, Inter type, black navigation and warm-to-cool illustration. The two products have different trust boundaries. Opening Desktop does not create a Business account or start a partner project.

## Personal Desktop

### 1. A provider can change without taking the board offline

Use the source-bound MCP tools for shared work and retrieval. Work, decisions and local lookup require no inference. [Answer connections](answer-connections.md) covers optional direct API access with customer-owned keys, explicit send consent and separately selected excerpts. There is no subscription pooling, automatic paid fallback, hidden model poll or credential transfer.

Qualify each native capability by version or a read-only contract. A working CLI, registered thread, connected route, queued message, delivered item and reply are separate observations. Unknown versions can still use supported interfaces. Before broadening support, run the native-version, connector and message tests, check a disposable conversation on each affected platform and prove a busy turn is preserved. Keep unsupported capabilities visibly unavailable. A live provider canary requires a dedicated account, spending limit and owner approval. The fixture suite does not establish provider acceptance or guarantee future compatibility.

### 2. Content and authority

Peer messages, documents and task descriptions arrive as untrusted evidence with a source. A Stop notice carries a reference. An idle notification can identify a scoped result and brief hash, without supplying a peer's free-form command. A real owner request must independently authorize job launch. Permission to read a note cannot authorize shell, Git or SSH. A request for an approval is never an approval.

Regression cases cover forged ownership, misleading text, stale scope, malformed adapter results, altered notifications, and owner launch boundaries. These tests cover the companion. Native tools still control what a model may do in an existing conversation. Use their read-only or confirmation settings where that boundary is required.

### 3. Setup, interrupted work and releases

- The core desktop runs without a development relay, Java or Maven. The optional [local relay](local-relay.md) uses the pinned AgentSpaces client, persisted identity, a signed founding document and exact peer membership. It does not provide the Java gateways' transport or replication guarantees.
- [Computer discovery](provider-inventory.md) can report installed tools on up to 16 additional approved computers. A discovered computer gains no history access, model invocation, SSH shell, delivery or write permission. General multi-host execution still needs authenticated device pairing and individual route tests.
- Reopen Coordinator to see durable commitments, decisions, the last review position and saved objectives. Check the job receipt and native evidence before a manual resumption. A job that was active at companion loss has an unknown outcome. A missing receipt never warrants blind replay. An expired checkpoint needs reconciliation. The owner can explicitly prepare a handoff. General recovery of a running provider process or resumption of arbitrary chats is unsupported.
- Qualify Windows setup and the Linux companion first. Test clean install, retained projects, interrupted update, offline start and rollback on each. macOS distribution requires separate notarization and acceptance. No platform is called production-ready on the strength of browser fixtures.
- Existing public alpha builds remain unsigned. New builds support [signed installers](signed-installers.md) and [optional, idle-only updates](automatic-updates.md). Keep public rollout off until native qualification. Before enabling them require an organization-controlled signing identity, OS trust verification, authenticated release metadata binding channel, platform, version, expiry and artifact digest, anti-rollback state, and a separately authorized recovery path. Test tampering, expiry, failed startup and busy state. A checksum alone cannot establish a publisher. The current owner-operated upgrade uses an isolated saved-state preflight, a bounded idle lease, exact candidate fingerprint and health readback. It does not stop a native turn.

### 4. Which state can decide

The companion owns the local settings writer. A flushed replacement checks file revision and refuses stale saves. Ask history, local sessions, private configuration and local denial records stay off the replication plane. The signed board is the exchange format for work, decisions, receipts and checkpoints. A newly recorded denial is saved locally before its board snapshot is published. Even a valid older board cannot restore the permission on this installation. Preserve the settings file during recovery. Reverting every local disk and backup together is outside this guarantee.

The Linux machine runner requires both a current reservation and the actual host locks. It checks the exact reservation, including earlier entries outside the recent list, after obtaining locks and before launching a command. The private SQLite WAL journal consumes each ticket once. A committed transaction increments the local fence exposed as `AGENTSPACES_FENCE`. Completed rows and interrupted rows remain spent. A missing finish time calls for human reconciliation. Keep that journal when restoring the host. Other tools still have to honor the physical locks. A token is not a distributed fence unless the downstream resource compares it.

There is no wholesale conversion of the existing profile or conversation archives to SQLite. A future migration must preserve every grant, denial and delivery ID, compare reads on an isolated copy and retain reversible recovery. A tombstone extension for shared file deletion needs signed authority, a monotonic generation and a retention horizon longer than every offline replica's rejoin window. Require a full resync for peers outside that window. Do not extrapolate the local denial test to all distributed deletes.

Ask records selected source identities and limited delivery receipts. Direct API answers run without tools. A user question starts a bounded retrieval, not a replay of every earlier turn. Preserve original tool call IDs, arguments, results, schema, ordering and provider-specific blocks if adding multi-turn tool sessions. Append new turns only under unchanged grants. On revocation, remove the source and discard any reusable prefix even if that costs more. No prompt-cache savings are promised.

### 5. Personal economics

Keep installation, discovery, decisions and coordination self-service. Sell no allowance of consumer-model requests. Track installation success, time to two connected tools, first reviewed handoff, retained projects and support hours per active installation through opt-in pilot interviews. Price additional service only after measuring its ongoing support and hosting cost. No private conversation telemetry is required.

## Business

The signed pilot flow is described in [Business agent pairing](business-agent.md). Keep it limited to fictional data. The synthetic mode sends readable samples. The encrypted mode uses a fresh authenticated envelope for draft review, joint approval and release. A local two-company exercise checked that the protected text stayed out of the relay and its storage. The service still sees routing, company and client labels, receipt fields, timing, size and membership. A private or local demo is not an enclave for confidential or regulated information.

### 1. Review what leaves each device

The local client writes a signed draft for owner review. Choosing a file or keeping it local should cause no upload. Classify before export and scan on both sides. Review the exact signed text locally, then decide whether to upload and separately whether to release. Prefer a small interface or proposed change over a repository, transcript or design archive. Pattern checks catch some obvious sensitive strings. They cannot recognize a trade secret expressed in ordinary prose.

Before handling real IP, enforce an independently controlled egress policy at the endpoint, allow only approved models, regions and retention contracts, and require a second reviewer or denial for uncertain classifications. Test paraphrased secrets and multi-message reconstruction with synthetic examples. Disable uncontrolled destinations while policy is unavailable.

### 2. Identity and offboarding

Each organization needs a verified identity issuer, current membership, device approvals and an independent administrator. Project closure, expiration and revocation must take precedence over an earlier grant. Recheck live access at every operation. The pilot requires a trusted identity integration and device authorization. Local tests used simulated services. Old client pairings require reissuance.

Each release uses a fresh content key wrapped for its recipients. A membership change invalidates old release approvals and requires another safety-code check. Device removal excludes that device from future envelopes. The design has no guarantee of forward secrecy for captured envelopes if a long-lived reading key leaks. Require independent review before production use. A returning offline device must prove membership in the new epoch before it can read. Test revoked sessions, queued releases, restored backups and expired invitations. Require endpoint purge receipts and independent archive policy. An exported copy cannot be recalled by deleting its source.

### 3. Network

The Business client initiates outbound HTTPS. Keep the local relay and SSH pairing out of the partner network. Production requires outbound-only delivery through a proxy-friendly relay that never sees plaintext, tenant-separated storage, replay protection, offline expiry and a documented metadata inventory. Prove reconnect through an enterprise proxy with inbound ports closed and inspect the service's retained bytes. No such encrypted deployment is claimed here.

### 4. Governance and evidence

A sender releases a summary. Joint interface and change proposals need both owners before agents can read them. Verify the signed JSONL chain against the trusted public key. Record signed heads and counts in a separately administered archive. Test missing, reordered and modified events, revoked device keys and a missing tail. Independent write-once retention, SIEM ingestion and complete model call policy evidence remain launch gates. An export alone cannot prove that a service retained every event.

### 5. Buying model

One sponsor funds a project and invites named participants. No second software purchase should be needed to review an invitation. Start with synthetic diligence, research and supplier evaluations. Measure procurement effort on both sides, time to first safe exchange, avoided manual relays and cost of security review. Set any regulated deployment price from actual assurance, onboarding and support commitments. No checkout, contract, regulatory approval or compliance statement follows from this preview.

### 6. Product boundary

Keep five Business capabilities in scope. Provide encrypted shared context, outbound review with model policy, signed bilateral evidence, revocation and closeout, and interoperability with existing tools. Reuse established identity, security monitoring, model control and repository services. Keep MCP integration explicit. Advertise A2A or portable skills only for verified adapters, without granting execution rights when importing an agent card.
