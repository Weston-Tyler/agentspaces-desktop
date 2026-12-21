# Build and verify signed installers

Use a fresh, isolated build host for each operating system and processor. The protected build produces a candidate for independent release review. It never uploads to a public download site, modifies a customer installation or enables an update channel on an existing device. Previously published unsigned archives stay unsigned.

## Establish trust before the build

Use a reviewed revision, Node.js 24 and a fresh dependency installation from the lockfile. Restrict the runner to approved release jobs on the protected default branch. Never run pull requests or unrelated repositories on it. Destroy the runner after the job. Grant signing access only to the release account. Keep certificates, tokens, key files, host configuration, signing profiles and real policy files outside source control. Give private files owner-only access (0600 on Unix, a restricted ACL on Windows). Paths must be absolute and point to regular files outside the checkout.

| Build host | Prerequisites and release inputs | What the build verifies |
| --- | --- | --- |
| Windows x64 | Install the publisher's code-signing identity in the Windows certificate store with noninteractive access to its protected key. Set `AGENTSPACES_WINDOWS_CERT_SHA1` to the 40-hex store selector and `AGENTSPACES_WINDOWS_SIGNER_SHA256` to the SHA-256 digest of the DER leaf certificate. Allow the timestamp service. | SHA-256 signing, RFC 3161 timestamp, trusted embedded [Authenticode signature](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.security/get-authenticodesignature) and the expected leaf on the executable and NSIS installer. The signed workflow also exercises busy refusal, installation and uninstall on an empty runner. |
| macOS x64 or arm64 | Use Xcode command-line tools, a Developer ID Application certificate and key in the build keychain, and a stored `notarytool` keychain profile. Set `APPLE_TEAM_ID` and `AGENTSPACES_APPLE_NOTARY_PROFILE` to the team identifier and profile name. Build separately on each architecture. | Hardened runtime, Developer ID signature, timestamp and team. The app and DMG each undergo [Apple notarization](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow), ticket stapling, signature verification and Gatekeeper assessment. This sends the signed application and disk image to Apple. |
| Linux x64 | Supply `AGENTSPACES_LINUX_KEY_FILE` pointing to an Ed25519 PKCS#8 PEM signing key. Pin the SHA-256 hex digest of the corresponding public SPKI DER in `AGENTSPACES_LINUX_PUBLIC_KEY_SHA256`. | The detached binary `.sig` covers every byte of the final tarball. Its key must differ from the key used to authenticate update metadata. |

For Linux clients, publish the public PEM key separately and distribute its trusted fingerprint through an independently authenticated channel. Confirm the fingerprint before extracting any files. Node verification from a trusted checkout expects the signature alongside the archive as `$archive.sig`.

```sh
openssl pkey -pubin -in "$PUBLIC_KEY" -outform DER | openssl dgst -sha256
node scripts/installer-signing.mjs verify-linux "$archive" "$PUBLIC_KEY" "$TRUSTED_PIN"
```

## Build one release candidate

1. Choose a new version and review the complete change. On a clean, protected checkout run `npm ci`, `npm run check` and `npm test`. Package only from a new working directory with no existing signed artifacts or private application files.
2. Provision the platform-specific inputs above. For an update-enabled build set `AGENTSPACES_UPDATE_POLICY_FILE` to a validated public policy as described in [automatic updates](automatic-updates.md). Use a separate HTTPS feed filename such as `linux-x64.json` for each channel, platform and processor. Use a publisher pin that matches the platform identity. Only the validated public metadata enters the application. Omitting the policy creates a standalone signed installer without automatic updates.
3. Run `npm run package:signed`. A missing identity or failed platform check fails the command. The verified installer and a local receipt recording installer and policy digests are under `dist/signed/`. Never ship that whole directory or any outputs from an unsuccessful run.
4. To stage updates, keep the same policy, supply `AGENTSPACES_UPDATE_SIGNER_FILE` only for this step and set `AGENTSPACES_UPDATE_SEQUENCE` higher than any value already issued for that feed. Run `node scripts/stage-signed-update.mjs`. It checks the installer, policy and detached signature against the receipt, signs and verifies the feed, and exposes the complete set at `dist/verified/` only on success. The executable URL resolves beside the feed. Do not overwrite a version already issued.
5. Before any authorized publication, independently check the exact artifacts on clean target machines, test upgrade and rollback with disposable data and confirm publisher identity. Review required notices and record exact source revision, file digests and acceptance evidence. Publish the immutable artifact first and the matching metadata last. If trust changes, distribute a separately verified replacement installer before relying on the new key. Never learn a replacement trust key from an untrusted feed.

## Manual CI

The [signed packages workflow](../.github/workflows/signed-packages.yml) requires a protected default branch, a dedicated ephemeral self-hosted runner with labels `agentspaces-signing` and one of `windows-x64`, `linux-x64`, `macos-arm64` or `macos-x64`, and a protected environment named `signing-<target>`. Require release review and restrict environment deployments to the protected branch. Provide the applicable environment secrets using the names above without the `AGENTSPACES_` prefix. Keep `APPLE_TEAM_ID` unchanged. Path settings refer to files provisioned on the runner. Never store private key contents in GitHub. The workflow requires the update policy and signing step. Supply the sequence as the run input.

The workflow retains only verified candidate files in Actions for seven days. Restrict repository artifact access appropriately before running. Running this workflow does not create a public GitHub release. A passing configuration test on a different OS cannot establish platform acceptance.
