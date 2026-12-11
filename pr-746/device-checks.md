# PR #746 device checks: passkeys in the app

Source: branch `feat/glass-app-passkeys` at `88b01682`.

Android: Pixel 7 emulator (`ume_shell_17`, API 37, WebView 145). The app was built with `GLASS_APP_SERVER_URL=http://localhost:8789` against a local wharf and signed in through the app handoff from #743.

| Capture | What it shows |
|---|---|
| android-pair-ready.png | The pairing page in the app after sign-in; the runtime gate reported `{"available": true}` |
| android-credential-manager.png | `navigator.credentials.create` inside the app opens Android's Credential Manager sheet. The emulator has no Google account, so it offers only another device. Cancelling returns `NotAllowedError` to the page. |
| android-browser-fallback.png | With the gate's status forced to unavailable through DevTools (this WebView supports the feature), the page shows "Pair in your browser" |
| android-browser-continuation.png | "Open in your browser" opens the glass in a Chrome Custom Tab, which has its own cookies and asks for sign-in |

iOS was not checked: WKWebView refuses passkeys without the Associated Domains entitlement backed by an Apple team, and the Simulator build has no team.
