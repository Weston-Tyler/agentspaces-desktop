# AgentSpaces for iPhone and Android

This development build is an offline reader for the existing Desktop Coordinator handoff. The installed iOS and Android apps bundle the interface, including the example. No account, model, or network listener is needed. The brief is a snapshot from its recorded time.

## Try your first brief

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

`npm run test:browser` exercises the shared UI. Set `CHROMIUM_BIN` to a local Chromium binary or install the test browser with `npx playwright-core install chromium`. This test uses only a synthetic brief made by the real Desktop exporter. The manual Mobile builds workflow compiles an Android debug APK and an unsigned iOS simulator app. It does not publish releases or submit to a store.

## Release boundary

The phone does not connect to the localhost-only owner API. It does not host agents, send pushes, sync workspace changes, make purchases, or execute decisions. Each would require separate product work. Before distribution, verify Files/Downloads pickers, VoiceOver/TalkBack, background/foreground behavior and the real share sheet on each platform. Use a dedicated release identity and complete the applicable store disclosures and review. No private content, signing identity, store account, or backend address ships with this project.

Native shells and share adapter use [Capacitor](https://capacitorjs.com/), under the MIT license. See the repository LICENSE and NOTICE for AgentSpaces Desktop and its upstream attribution.
