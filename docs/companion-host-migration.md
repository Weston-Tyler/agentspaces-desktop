# Moving a headless companion

Run one authoritative companion on an always-on host; desktops attach as clients.
The companion does not require an Electron window. Moving it does not move or
restart native Claude or Codex conversations. This is a controlled handoff, not
active-active replication or automatic failover.

Source host labels are durable identities. A saved `local` source must retain its
original platform and machine even after moving the companion. The private host
configuration supports `localPlatform` (`win32`, `linux` or `darwin`),
`localSshAlias`, and `companionHost` (`local` or the configured `remoteHost`).
Environment overrides use `AGENTSPACES_LOCAL_PLATFORM`,
`AGENTSPACES_LOCAL_SSH_ALIAS` and `AGENTSPACES_COMPANION_HOST`. No machine names,
SSH configuration, keys or workspace data belong in the repository.

When the companion runs on the named host, adapters execute there directly. Reads
and native control for the original local host use its configured SSH alias.
Windows paths retain Windows normalization and permission checks. Interactive
terminal creation on a relocated Windows host requires opening its native
terminal; the Linux companion refuses to launch it on the wrong host.
The existing named-host participant bridge becomes an owned loopback TCP forward
and retains its signed round-trip health check. Existing source devices keep their
capabilities, identities, source grants and explicit sharing blocks.

Before a handoff, test a private copy with background native delivery, discovery
and production bridge creation disabled. Preserve and verify the workspace,
signed work records, source binding payloads, device capabilities, revocations,
decisions and delivery receipts. Rebase only companion-owned absolute file paths;
never rewrite source IDs or native working directories. Preserve existing explicit
room destinations. When upgrading older source at the same time, retain the old
implicit delivery behavior for existing rooms; new rooms use the current default.

Drain the old companion using its update gate, wait for acknowledged effects and
embedded work, disable its primary autostart, then take the final verified copy.
Start the new primary only after the old writer has stopped. Retarget owned
transport endpoints and frontend runtime locators. Keep the old private snapshot
for rollback, but never start it alongside the new writer. Install a supervised
user service with login lingering for boot persistence. Verify health, room reads,
registration and sharing blocks before declaring migration complete.

Set `companionRole: "client"` (or `AGENTSPACES_COMPANION_ROLE=client`) on the
retired primary after installing source that understands this field. It prevents
`startServer` from creating a replacement workspace even if a desktop's saved
runtime becomes stale. Client transport and desktop attachment remain separate
from companion ownership. A future move back requires another controlled handoff.

Discovery retains previously granted thread metadata across incomplete pages and
offline hosts. Retained rows are marked stale with unknown activity; they do not
attest a current wake route. Narrowing or revoking the owning scope still removes
access, and explicit per-source sharing blocks stay authoritative.
