# spyglass for Android and iOS

The app loads hosted glass at `https://glass.lobstah.dev` in automatic mode. GitHub sign-in runs in a Custom Tab on Android and in `ASWebAuthenticationSession` on iOS, then returns to the app through a verified link on `/app-auth/return`. The app redeems that one-use code for its own WebView session. The existing browser glass is unchanged.

Use Node 22 or newer, pnpm, JDK 21 and Android SDK 36. iOS requires Xcode 26 or newer. Capacitor core, CLI, Android and iOS are pinned to 8.6.3. The app starts at version 0.1.0, build 1. The application ID is `dev.lobstah.glass`; Debug builds use `dev.lobstah.glass.debug`. Release builds are unsigned; [RELEASE.md](RELEASE.md) lists the steps Chris takes to sign and upload them.

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm --filter @lobstah/glass-app sync
```

`sync` chooses the entry from the environment:

- No variables: hosted glass at `https://glass.lobstah.dev`.
- `GLASS_APP_ENTRY=fixture`: the bundled Deck, Configuration and report fixtures with no live auth.
- `GLASS_APP_SERVER_URL=http://localhost:8789`: a local wharf. Plain HTTP is accepted only on `localhost`, `127.0.0.1` and `10.0.2.2`. On the Android emulator, forward the port first with `adb reverse tcp:8789 tcp:8789`.

Run `pnpm --filter @lobstah/glass-app sync` again with no variables before you build anything for Chris.

## Android

Chris runs the Android build and installation on his phone. `assembleDebug` signs with the Android toolchain's local debug key.

```sh
cd apps/glass-app/android
./gradlew assembleDebug testDebugUnitTest
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n dev.lobstah.glass.debug/dev.lobstah.glass.MainActivity
```

Set `ANDROID_HOME` to the SDK directory if the machine does not already configure it. On this Mac it is `/Users/chris/Library/Android/sdk`.

## iOS

```sh
pnpm --filter @lobstah/glass-app exec cap run ios --list
pnpm --filter @lobstah/glass-app exec cap run ios --target <simulator-id>
```

The Simulator runs the app without an Apple account, but iOS returns from sign-in and opens Universal Links only for a team-signed build whose Team ID is in the association file.

### Install on an iPhone

The app, widget and share targets sign automatically with team `48XG52A93W` (aequitas labs LLC). Chris installs it on his own iPhone:

1. On the Mac, run `pnpm install --frozen-lockfile` and `pnpm --filter @lobstah/glass-app sync` from the repository root, with no variables.
2. Open `apps/glass-app/ios/App/App.xcodeproj` in Xcode. In Xcode › Settings › Apple Accounts, sign in with the Apple ID that belongs to the team.
3. Select the App target › Signing & Capabilities. Check that "Automatically manage signing" is on and Team is aequitas labs LLC. Xcode registers `dev.lobstah.glass.debug` with Associated Domains and makes a development profile. Do the same for the GlassWidget target, which registers `dev.lobstah.glass.debug.widget`, and the ShareExtension target, which registers `dev.lobstah.glass.debug.share`. All three share the App Group `group.dev.lobstah.glass`.
4. On the iPhone, turn on Settings › Privacy & Security › Developer Mode and restart when asked. Connect the iPhone by cable and tap Trust on the iPhone.
5. In Xcode, choose the iPhone as the run destination, keep the Debug configuration, and press Run.
6. If the iPhone says "Untrusted Developer", open Settings › General › VPN & Device Management, tap the aequitas labs developer app entry, then tap Trust.

GitHub sign-in returns to the app only once wharf serves the app sign-in routes and `APPLE_APP_IDS` includes `48XG52A93W.dev.lobstah.glass.debug` (see Verified links).

## Verified links

Wharf serves `/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association` from two Worker variables. Both are empty until Chris sets them:

- `ANDROID_APP_IDENTITIES`: `[{"package":"dev.lobstah.glass.debug","fingerprints":["AA:BB:…"]}]`, with the SHA-256 fingerprint of each signing certificate.
- `APPLE_APP_IDS`: `["<Team ID>.dev.lobstah.glass.debug"]`.

The app opens `/app-auth/return`, `/passkey`, `/device`, `/report/…` and `/` (including `/#card/…`) on its configured glass host. Every other link, and every other host, opens in Chrome or Safari.

## Notifications

The app asks for notification permission only when you turn on notifications on the Boats page. Wharf then sends one notification when a decision is waiting for you, naming the boat but not the question. Tapping it opens that decision.

Both platforms register Firebase Cloud Messaging (FCM) tokens. Copy the Firebase project `lobstah-glass-cd6de` configuration files before building:

```sh
cp ~/.config/firebase/glass/google-services.json apps/glass-app/android/app/google-services.json
mkdir -p apps/glass-app/ios/App/Firebase
cp ~/.config/firebase/glass/GoogleService-Info.plist apps/glass-app/ios/App/Firebase/
cp ~/.config/firebase/glass/GoogleService-Info.debug.plist apps/glass-app/ios/App/Firebase/
```

These files are git-ignored. The iOS build copies the Debug or Release plist into the app as `GoogleService-Info.plist` and checks its bundle ID. Without the platform's configuration file, the app offers no notifications. iOS also needs Push Notifications enabled on the bundle ID and an APNs authentication key uploaded to Firebase's Cloud Messaging settings for both Apple apps. A device build needs team signing; an Apple silicon Simulator uses APNs sandbox. Wharf needs `FCM_SERVICE_ACCOUNT`, the service account JSON for this Firebase project. Keep that JSON outside the repository.

## Widget

The Waiting on you widget shows how many decisions, questions, permissions and unread reports are waiting, oldest first, up to 10 cards. Swipe up or down through cards on Android. On iOS, use the previous and next buttons; the position shows which card is open. Tapping a card opens it in spyglass. A decision notification also refreshes it. Add it from the home screen's widget picker on Android, or from the home screen or Lock Screen on iOS. The Lock Screen shows only the count.

Once you sign in, the app gives the widget a read-only key for that sign-in. Signing out removes it, and the widget then asks you to sign in. On iOS, the app and the widget share it through the `group.dev.lobstah.glass` App Group, which needs that group on both bundle IDs and a team-signed build.

## Share and shortcuts

Share a link, text or one image to the helm from any app: pick **Send to the helm** on Android or **spyglass** on iOS, add a note if you like, and send. It arrives as a new message to the helm. If the app isn't signed in, the share sheet asks you to open spyglass and sign in, and sends nothing. Like the widget, sharing uses its own key that can only send new messages, and signing out removes it. On iOS it needs the `group.dev.lobstah.glass` App Group on the share extension too.

On iOS, ask Siri "What's waiting on me in spyglass?" for the count, or say "Open the deck in spyglass" or "Message the helm in spyglass". The same shortcuts appear in Spotlight and the Shortcuts app, and can go on the Action button. On Android, long-press the app icon for **Deck** and **Message the helm**.

## App Review sign-in

The app's sign-in screen has an **App Review sign-in** link under Continue with GitHub. It takes the password Chris gives App Review and opens a fresh demo account with its own demo boat. The browser glass doesn't show the link. [RELEASE.md](RELEASE.md) covers making the password and ending review access.
