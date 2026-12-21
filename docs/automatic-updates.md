# Desktop software updates

In an installed copy of AgentSpaces Desktop, open the **tray or menu bar → Software updates**. The switch **Automatically download and install on Quit** is off by default. It belongs to the local user. A website, agent, room, or partner cannot turn it on.

With the switch on, Desktop checks at launch and every six hours while it runs. **Check for updates now** uses the same channel. The service receives normal HTTPS requests for the platform feed and package. Desktop sends no chat content, project data, account tokens or machine identifiers. Turning the switch off cancels a download and discards the staged package. Desktop remembers the highest release it has verified.

When a download is ready, choose **Quit and install update** from the tray. Closing a window leaves the companion running. OS shutdown, timers and incoming messages never trigger an installation. If the companion is busy, it stays open. Wait for work to finish and choose Quit again. Open Desktop normally after installation. If the old version opens again, inspect the update menu. **Retry installation on next Quit** allows another attempt after a fresh check. An unconfirmed installation never triggers an endless retry.

The updater requires a packaged build with a release policy and its own companion. Source builds, unsigned previews without a policy, and windows attached to an independently managed service stay on their existing manual update path. Updating a remote host or headless service is a separate operation.

## Release operator checklist

1. Provision a separate Ed25519 release key through the protected signing environment. Install only its public key in the distribution. Keep the private key, host configuration, credentials and signing paths outside the checkout, build context, logs and uploaded artifacts. Use independent installer credentials as described in [Signed installers](signed-installers.md).
2. Assign a dedicated HTTPS feed for each platform, CPU architecture and channel. Serve the feed and immutable package on the same origin, directly, without redirects, cookies, authentication parameters or a sign-in page. Serve JSON without shared stale caches. Give package bytes an immutable versioned filename. Do not reuse a version number for different bytes.
3. Supply `AGENTSPACES_UPDATE_POLICY_FILE` as an absolute path to the external public policy at packaging and staging. The following example is illustrative. Replace the placeholder with the Ed25519 public key in SPKI PEM form. Linux omits `publisher`. On Windows add `publisher` with the 64 hexadecimal digits of the SHA-256 leaf certificate digest. On macOS supply the 10-character signing team ID.

```json
{
  "schema": 1,
  "feed": "https://updates.example.invalid/preview/linux-x64.json",
  "channel": "preview",
  "publicKey": "-----BEGIN PUBLIC KEY-----\n<public key>\n-----END PUBLIC KEY-----\n"
}
```

4. Build on the matching OS with `npm run package:signed`. Use a clean, approved release revision. Stable builds require a three-part numeric version. Preview also accepts `-alpha.N`, `-beta.N` and `-rc.N`. Each package includes its public policy in `resources/update-policy.json`. Review the target build against a disposable copy of supported saved state and perform a previous-version upgrade on each supported OS before promotion.
5. For the staging step only, supply `AGENTSPACES_UPDATE_SIGNER_FILE` as the absolute path to the corresponding Ed25519 private PEM file outside the checkout. Use a regular file readable only by its owner. Set `AGENTSPACES_UPDATE_SEQUENCE` to a strictly increasing positive integer. Run `node scripts/stage-signed-update.mjs`. This verifies the signing receipt, policy, archive and signed feed against one another. Review the contents of `dist/verified`. Staging does not publish anything.
6. Upload the verified package and any detached signature first. Read back the exact URL from the final hosting origin, confirm its size and SHA-256 and verify platform signatures. Replace the feed atomically **last**. Smoke-test from the previous installed version, opt in, exercise a busy and an idle Quit and reopen to verify version and saved state. Start with a separate preview channel before promoting a stable release.
7. Renew the signed metadata before its 14-day expiration, even when the package is unchanged. Use a higher sequence and the exact same package bytes for the same version. The signing command below can refresh an existing immutable release on an isolated signing host. Keep a release ledger of sequences, version, package hash, policy fingerprint, issuance and expiration. Alert on stale feeds and failed readbacks.

```sh
node scripts/sign-update.mjs --artifact "$VERIFIED_PACKAGE" --url "$IMMUTABLE_HTTPS_URL" \
  --version "$VERSION" --platform "$PLATFORM" --arch "$ARCH" --channel "$CHANNEL" \
  --sequence "$NEXT_SEQUENCE" --output "$NEW_FEED_FILE"
```

Supported metadata uses platform names `win32`, `darwin` and `linux`, and architecture names `x64` and `arm64`. Only publish combinations with an actual tested installer. The release tool signs the exact JSON payload bytes and emits a base64 payload plus Ed25519 signature. Each release binds product, channel, OS, architecture, version, sequence, issuance and expiry time, schema compatibility, HTTPS URL, byte length and SHA-256. A release verifier rejects unknown fields, mismatched targets, expired metadata, oversized packages, redirects, downgrades and changes to a previously observed sequence or version.

## Installation and recovery

- The main process stages a bounded download in its private user-data directory. Only the signed feed may describe the artifact. The downloaded file cannot supply shell commands or installer options.
- At Quit, Desktop acquires the existing update lease, checks a private saved-state copy with the installed reader and requires the signed release to declare compatible schema 1. This local check cannot prove new-version migrations. Test those separately on the actual release candidate. Desktop rechecks the lease after preparation, including active deliveries, workspace indexing and board writes. A detached helper waits for committed approval and for the old application to exit. It verifies the signed release and artifact again. It never cancels a native turn or kills a process.
- Windows checks a valid timestamped Authenticode signature against the required signer and runs the signed per-user installer with its existing busy-install checks. macOS checks Gatekeeper and the app signature, bundle ID and signing team, stages a verified copy beside a writable installation, and keeps the previous bundle. Linux uses the verified archive, its build manifest and the packaged per-user installer, retaining the prior version and switching the applications-menu launcher.
- If a release is bad, withdraw the affected feed, investigate, and issue a fixed higher version and sequence. An older feed will be refused. Rotate trust keys through a reviewed transition package accepted by the current trust anchors. Suspected key compromise calls for independent distribution of a newly signed build and fresh pins. A network response cannot replace the installed public key.
- A failed installation may require a manual repair with a trusted installer. Do not delete workspace data or disable busy checks. Tests use disposable keys and hosts. An operator must separately provision production keys and a real HTTPS channel and verify each native installation before launch.
