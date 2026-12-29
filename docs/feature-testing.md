# How to verify Desktop

Start with an everyday question. If an agent answers while the app is closed, will the owner find the answer and the outstanding decision when they reopen it? The [restart journey](../scripts/check-journey-browser.mjs) drives the UI through a lost response, one manual retry and two companion restarts. It checks the number of work items, the exact decision, the linked result and how the report renders.

## Run the checks

On Windows, macOS or Linux, install Node.js 24, Git and Go 1.27 with current patches. Use a clean checkout.

```sh
npm ci
npm run build:quic
(cd transport/device-quic && go test -mod=readonly ./...)
npm run check
npm test
```

The helper build is required for release testing. Use `node --test test/device-quic.test.mjs` for a focused run. A source checkout missing the helper skips the positive QUIC cases. The full suite rejects those skips. Tests use real loopback UDP, temporary pairing identities, a blocked endpoint, mixed versions, per-device revocation and a deliberately lost response after a write. Run `go test -race ./...` from `transport/device-quic` on a race-detector-capable build host for extra shutdown checks.

On Linux x64, run the combined suite with the locked Playwright version. The browser setup below installs OS dependencies on a disposable Ubuntu runner. Omit `--with-deps` if the browser libraries are already installed.

```sh
node node_modules/playwright-core/cli.js install --with-deps chromium --only-shell
npm run test:features
```

The combined command includes the Node tests. Use `npm run test:coverage` separately for V8 line, branch and function coverage of loaded `app/*.mjs` modules. Modules the runtime never loads, the Electron shell, separately spawned processes and browser code can be absent from V8's denominator. A percentage measures code execution. The feature report tracks user outcomes.

The test commands use disposable home, configuration and state directories. Credentials, SSH agents, service addresses and provider settings are excluded from the child environment. Provider test doubles, synthetic conversations and local loopback listeners exercise Desktop without a paid account. Dependency and browser installation need access to the distribution sources. No command here installs Desktop or updates a running companion.

## Read the results

Open `coverage/features/report.md` for the summary and `coverage/features/report.json` for the commit, working tree state, timings, source guides, test files and skipped test names. Each new run marks those files incomplete before checking the catalog. The Linux [compatibility workflow](../.github/workflows/ci.yml) writes the same summary into GitHub Actions.

- **Passed** means the mapped automated checks completed within their stated scope.
- **Partial** means an exact named test belongs to another platform. Check its corresponding OS job before making a platform claim.
- **Failed, missing, empty or incomplete** blocks verification. A failed command, an unfinished test, a new skip, inconsistent counts or a missing journey receipt cannot qualify a feature.

For a local failure, use the file key in the report to find `test/<key>.test.mjs`. Run `npm test -- --test-name-pattern="part of the test title"` to isolate a case. The filtering command is for diagnosis only. Repeat the combined check after fixing the cause. Keep raw logs private.

## What the suite exercises

| Area | Acceptance examples |
| --- | --- |
| Setup and accessibility | Navigate consent, help and defer with the keyboard. Verify focus return, named controls, 320-pixel reflow, enlarged presentation and zero unsolicited connection requests. |
| Detection and connection | Add and remove all 28 supported installation markers in a synthetic inventory. Separate detection, pairing, registration and inbound readiness. Check all 13 paired review labels over local MCP, including revocation and expiry. |
| Provider conversations | Send a question and retrieve the exact reply for every ordered pair of Codex, Claude Code, Grok Build and Antigravity. Reuse a native ID across providers. Confirm isolation in a closed room and ensure uncertain sends stay unreplayed. |
| Grok monitor | Disconnect, expire a participant token, withdraw device access, replace the MCP peer and renew. Check cursor retention over 1,025 synthetic messages. A poll reads at most 25 recent items, so an extended outage still warrants inbox reconciliation. |
| Scale and spending | Search a 10,000-chat catalog. Verify last-page filtering, UTC boundaries, access changes and omitted counts. Compare 1,200 notification decisions with an independent model across restarts and midnight. |
| Work and compute | Race claims, compare alternative spellings of paths, expire and reassign leases, test priority and aging, recover owned slots and reject stale results. |
| Decisions and reports | Reopen pending work, keep decisions scoped, validate evidence links and hashes, preserve owner authority and render submitted markup as text. |
| Remote and partner work | Exercise the serialized reader through a synthetic SSH stream, including interrupted and multibyte output. Check invitation, review, encrypted exchange, expiry, revocation and retry against isolated services. |
| Owner CLI and updates | Inspect the real local server from new CLI processes. Reject stale runtime records and failed stop requests. Check update readiness, cancellation, refusal, changed artifacts and cleanup with simulated platform commands. |
| Release and documentation | Check installer filenames, version, source references, setup labels and documented provider versions. Actual package installation has its own workflow. |

The discovery measurement covers 40 local selections from a prepared catalog. It excludes crawling, SSH latency, model response time and network delivery. Compare like machines and workloads before drawing a performance conclusion.

### Does the suite catch regressions?

The [mutation check](../scripts/check-feature-mutations.mjs) runs a passing control, changes one condition in a temporary copy and requires a failure at the intended assertion. It exercises duplicate delivery, per-thread wake limits, withdrawn sharing, stale delivery flags and output budgets. Crashing the runner or reaching an unrelated assertion fails the check.

### When a feature changes

1. Record the user outcome and its limit in the [capability table](product-capabilities.md) when the public promise changes. The gate checks all three columns. It cannot infer claims from arbitrary marketing copy.
2. Write a failing test first. Include a refusal, interruption or recovery case relevant to the feature. Assert the resulting state as well as the response.
3. Assign each top-level `test/*.test.mjs` and `scripts/check-*.mjs` file once in the [feature catalog](../scripts/feature-catalog.mjs). Add the journey's final receipt to the [verifier](../scripts/feature-suite.mjs). Review the changed table and its evidence before updating the digest.
4. Run the complete suite. For a platform exclusion, record the exact reason and ensure another job executes that case. Never broaden a skip to restore a passing status.

## What a release still needs

| Evidence | Where to verify |
| --- | --- |
| Native OS behavior | Run the Windows and macOS fixture jobs as well as Linux. On installed builds check launch, close to tray, reopen, retained draft and quit. A browser alone cannot demonstrate these. |
| Real transports | The separate pinned upstream job runs signed work, restart and fallback checks with real TCP, DTLS and QUIC loopback peers. Test an actual remote link separately before claiming a particular network works. |
| Distribution | Run [preview packages](../.github/workflows/packages.yml) on the exact candidate. Check fresh install, busy refusal, upgrade, uninstall and retained state on supported OS images. Verify publisher identity and signatures separately for a signed release. |
| Actual provider builds | Record client version, platform and authorized disposable accounts, rooms and turn limit. Ask a unique question while idle, then during a bounded task. Verify the expected route, no cancellation, one accepted input and one exact reply. Reopen, revoke and confirm denial. Check [supported modes](provider-interactions.md) before expecting wake. |
| Customer environments | Verify organization login, cross-company exchange, real update distribution and recovery only in approved test deployments. Use synthetic content. Never infer provider availability, billing, security certification or universal compatibility from fixtures. |

Keep approval, permitted actions, maximum cost and cleanup explicit before a live check. Retain version, candidate, outcome and sanitized evidence. Exclude personal settings, workspace names, chat bodies, tokens and private account identifiers.
