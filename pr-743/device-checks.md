# PR #743 device checks: hosted glass sign-in

Source: branch `feat/glass-app-hosted-auth` at `06d27266`.

Android: Pixel 7 emulator (`ume_shell_17`, API 37, WebView 145). iOS: iPhone 17 Pro Simulator (iOS 26.3), Debug, signed to run locally, no Apple team.

The production build loads https://glass.lobstah.dev. The sign-in round trip ran against a local wharf (`wrangler dev` on port 8789), with the app built using `GLASS_APP_SERVER_URL=http://localhost:8789`. The attempt was marked authorized in the local D1 with a known code, standing in for GitHub's callback. The app's start call, the Custom Tab, the return-link intent, the redeem and the landing were all real.

| Capture | What it shows |
|---|---|
| android-hosted.png | The production build loads glass.lobstah.dev and shows the sign-in screen |
| ios-hosted.png | The same on iOS |
| android-custom-tab.png | Continue with GitHub opens GitHub sign-in in a Chrome Custom Tab |
| android-auth-return.png | The return link redeems; the app lands on the requested `/report/weekly-notes` (no report exists locally, so 404) |
| android-signed-in-home.png | The signed-in overview after the handoff |
| android-replay.png | The used return link again: no new session, the app stays on glass |
| android-tab-closed.png | Closing the Custom Tab returns the app to the sign-in screen |
| android-signed-out.png | Sign-out deletes the session; the pending attempt is cleared |
| android-external-link.png | The GitHub footer link opens in Chrome; the WebView stays on glass |
| android-link-opens-app.png | With the domain approved on the emulator, a tapped glass link opens the app |
| ios-auth-cancelled.png | Without an Apple Team ID in the association file, the iOS sign-in sheet closes at once |
| ios-universal-link.png | Without a Team ID, a glass link opens in Safari |
