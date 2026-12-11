# PR #748 device checks: lifecycle and recovery

Android: Pixel 7 emulator (`ume_shell_17`, API 37, WebView 145, gesture navigation), app built against a local wharf on `http://localhost:8789`.
iOS: iPhone 17 Pro Simulator (iOS 26.3), Debug, no Apple team.

| Capture | What it shows |
|---|---|
| android-restart-session.png | Signed out, signed in fresh, force-stopped within a second, relaunched: still signed in, one session in D1 |
| android-live-deck.png | Deck; navigation-bar pixels rgb(22,27,34) match the footer above them |
| android-live-boats.png | Boats (hosted glass's configuration page); navigation-bar pixels rgb(22,27,34) |
| android-live-report.png | Standalone report (`/report/weekly-notes`, 404 locally); navigation-bar pixels rgb(14,17,22) match the reading surface |
| android-process-reload.png | After DevTools `Page.crash` killed the renderer: same app pid, the activity recreated and reopened `/#settings`, no blank screen |
| android-offline.png | With the route to wharf removed: `https://localhost/offline.html`, empty `document.cookie`, no `window.Capacitor` |
| android-offline-retried.png | Route restored, Try again: back on signed-in glass |
| ios-offline.png | Built against `https://glass.invalid`: WKWebView failed provisional navigation and showed the offline page |
| ios-process-reload.png | After killing this Simulator's WebContent process (pid matched by `SIMULATOR_UDID`): "WebView process terminated", reloaded, not blank |

The footer in the app read `wharf · PR watches and repair run on your boats · spyglass 0.1.0 (1) · bridge 1 · web ee5a67d4a76f`.
