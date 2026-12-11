# Device checks for #752

Android: Pixel 5 emulator (`bao_test`, API 35), debug build pointed at a local wharf (`GLASS_APP_SERVER_URL=http://localhost:8789`), signed in through the app sign-in flow. Waiting items are decisions published in the local wharf.

iOS: iPhone 17 Pro Simulator (iOS 26.3), Debug build ad-hoc signed (`CODE_SIGN_IDENTITY=-`, no team) so the App Group entitlement applies on the Simulator. The app's https sign-in callback needs the app's associated domain, which a localhost wharf cannot provide. So the widget token was issued by wharf for a live local session and written into the App Group, where the app's `connect` would put it.

| Step | Result |
| --- | --- |
| Android widget picker | spyglass "Waiting on you" with the dark waves preview (`android-picker.png`) |
| Android, one decision waiting, answered in the app | The widget refreshed from 1 waiting to the lobster above the waves (`android-clear.png`); the app called `refresh` when the badge changed |
| Android, three waiting | "3 waiting" with one item, then the next item 60 s later (`android-rotate-1.png`, `android-rotate-2.png`) |
| Android tap | Tapping "Roll back the search index?" opened `#decision/widget-rollback`, that card (`android-before-tap.png`, `android-tap.png`) |
| Android sign-out | Sign out in the app: that session's `widgetToken` row went from present to gone, and the widget shows "Sign in to spyglass" (`android-signout.png`) |
| iOS gallery | spyglass "Waiting on you" rendering the live feed, 3 waiting (`ios-gallery.png`) |
| iOS rotation | "Merge the payments refactor?" at 04:09:04, "Roll back the search index?" at 04:14:13 (`ios-rotate-1.png`, `ios-rotate-2.png`) |
| iOS nothing waiting | The lobster above the waves, no count (`ios-clear.png`) |
| iOS Lock Screen | Rectangular "3 waiting" and circular "3", each with the lobster, no titles (`ios-lock-picker.png`, `ios-lock.png`) |
| iOS tap | The app received the widget's `UIOpenURLAction` and loaded glass. This Simulator app is not signed in, so glass shows its sign-in screen (`ios-tap.png`) |
| iOS sign-out | Deleting the session removed its widget token (cascade) and the feed answered 401. On reload the widget cleared the App Group token and shows "Sign in to spyglass" (`ios-signout.png`) |
| Push refresh | `xcrun simctl push` with `content-available` reached SpringBoard but not the app delegate, so the widget kept its old count. Push refresh needs real APNs and FCM delivery |
