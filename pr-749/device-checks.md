# PR #749 device checks: native push

Android: Pixel 7 emulator (`ume_shell_17`, API 37), app built against a local wharf on `http://localhost:8789` with a placeholder `google-services.json` (no Firebase project; not committed).
iOS: iPhone 17 Pro Simulator (iOS 26.3), Debug, no Apple team.

| Capture | What it shows |
|---|---|
| android-first-launch.png | Fresh install, first launch: the app has focus, no permission dialog; `POST_NOTIFICATIONS: granted=false` |
| android-signed-in-no-prompt.png | Signed in: still no permission dialog |
| android-notifications-off.png | Boats page: Notifications section with "Turn on notifications" |
| android-permission-prompt.png | Only after pressing Turn on notifications: Android's "Allow spyglass to send you notifications?" |
| android-placeholder-firebase.png | Allowed; FCM registration fails against the placeholder project, the app says "Couldn't turn on notifications. Try again" and stores no token |
| android-tap-warm.png | App in the background, simulated notification tap (`google.message_id` + `route=#decision/ship-the-release`): the decision opens |
| android-tap-cold.png | App force-stopped, same tap: cold start opens the decision |
| android-signed-out.png | A device token registered from the app session, then Sign out: wharf's `pushDevice` row count went 1 → 0 |
| ios-first-launch.png | Fresh install, first launch: no notification permission alert |

Taps with `route` set to `https://evil.test/#decision/ship-the-release` and `#boats` left the app on `#deck`.
