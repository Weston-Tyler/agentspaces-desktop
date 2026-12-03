# AgentSpaces for iPhone and Android

This development build is a paired project reader with an offline mode for the existing Desktop Coordinator handoff. The installed iOS and Android apps bundle the interface, including the example. Offline reads need no account, model, or network listener. The brief is a snapshot from its recorded time.

## Pair a phone for live reads

Use a Desktop companion built from the same branch. Start in **Coordinator → Pair a phone**. The phone and computer must be able to reach each other on a trusted private network. The mobile API uses its own loopback listener (default 43218). Leave the Desktop owner port private.

1. On the computer, configure a private HTTPS proxy for **only** the mobile port. For example, with an existing tailnet and an unused HTTPS port: `tailscale serve --bg --https=8443 http://127.0.0.1:43218`. Check `tailscale serve status` first to avoid replacing an existing route. Do not use Funnel. Limit access with tailnet policy. See the [Tailscale Serve reference](https://tailscale.com/docs/reference/tailscale-cli/serve).
2. Paste the reported HTTPS origin (without a trailing slash or path) into **Pair a phone → Enable read-only mobile gateway**. This can be done while Desktop and your threads are running. For a headless launch, set `AGENTSPACES_MOBILE_ORIGIN` and optionally `AGENTSPACES_MOBILE_PORT` in your private service environment. A saved Desktop preference takes precedence.
3. Select a single project or workstream and create an invitation. Transfer it privately. On the phone, open **Pair with Desktop**, paste it, and connect. A code expires after five minutes and works once. The phone keeps only its read credential and origin in native secure storage. Never put an invitation in a public issue.
4. The current brief opens on launch. Tap **Refresh live brief** or return to the live view after 15 seconds for updated evidence. A network outage shows when the last successful brief was observed and preserves a draft. A live read cannot approve a decision or wake an agent.
5. Revoke a device or unused invitation in Desktop. Turning the gateway off revokes all its grants. Forgetting the computer on the phone clears its local credential. A grant expires after 30 days. Desktop can deny future reads but cannot recall content someone already shared.

## Read a brief offline

1. In a Desktop build that has Coordinator, select a scope and choose **Download scope handoff**. This is the existing plain-text export and can contain private project information.
2. Move that file to your phone using a transfer method you trust. Open AgentSpaces and choose **Open a Desktop handoff**. You can also explore with the built-in example.
3. Review the work, open decisions and evidence references. **Read original text** shows the complete document, including notes about partial coverage.
4. Write a follow-up, tap **Share note**, and choose a destination in the system share sheet. The scope, observation timestamp and text you wrote are shared. Opening a decision or sharing a note does not approve anything or deliver a message to a thread.
5. **Close brief and discard draft** clears the in-memory copy. Your original file remains in Files or Downloads. Transfer copies and content you send onward remain under those destinations’ control.

## Develop

Requires Node 24, npm, and the target's native toolchain. From this directory:

```sh
npm ci
npm test
npm run sync
```

For Android, use JDK 21 and the Android SDK for platform 36. Build with `cd android && ./gradlew assembleDebug`. Install the resulting debug APK on an authorized test phone. For iPhone, open `ios/App/App.xcodeproj` in a compatible Xcode on macOS, select the App scheme and an iPhone simulator, and run. A device build requires selecting your own signing team. Keep signing settings and keys out of the repository.

`npm run test:browser` exercises the shared UI. Set `CHROMIUM_BIN` to a local Chromium binary or install the test browser with `npx playwright-core install chromium`. This test uses only a synthetic brief made by the real Desktop exporter. The Mobile builds workflow compiles an Android debug APK and an unsigned iOS simulator app. It does not publish releases or submit to a store.

## Release boundary

The phone does not connect to the localhost-only owner API. It reads a scoped snapshot on demand. It does not host agents, send pushes, make purchases, or execute decisions. Each would require separate product work. Before distribution, verify Files/Downloads pickers, VoiceOver/TalkBack, background/foreground behavior and the real share sheet on each platform. Use a dedicated release identity and complete the applicable store disclosures and review. No private content, signing identity, store account, or backend address ships with this project.

Native shells and share adapter use [Capacitor](https://capacitorjs.com/), under the MIT license. See the repository LICENSE and NOTICE for AgentSpaces Desktop and its upstream attribution.
