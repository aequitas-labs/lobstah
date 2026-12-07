# Slice 1 device checks

The native checks found failures: focusing the iOS fixture input zooms and clips the page, and two iOS edge swipes did not go back. Android Configuration anchor scrolling also puts content and part of the fixture controls beneath the status region. The iOS captures do not establish the home-indicator part of the edge criterion. I would not mark slice 1 fully accepted from this run.

Source under test: `28a2dc70e044939ede8f8fe0072bf72c55f9042f`, PR [#675](https://github.com/aequitas-labs/lobstah/pull/675). These are my visual judgments, not human approvals recorded in ume. No source changes were made for this inspection.

Android: headless `Pixel_7` AVD, Android 17 / API 37, 1080×2400 at density 420, Google WebView 150.0.7871.124. iOS: iPhone 17 Pro Simulator, iOS 26.2, `FC3FD489-3345-4C9C-B440-EF8505E132FF`. Both run the bundled fixture without live authentication. Android was built with the existing debug keystore; its certificate matches the APK and its modification date remains April 3, 2026. No keys or accounts were created.

The Android judgments below cover the requested AVD. The approved plan names Chris's physical phone for three Android criteria. No physical Android device was connected, so this run cannot establish those physical-phone results.

| Criterion | Verdict | What I saw |
| --- | --- | --- |
| fixture-install | PASS | Both native apps identify the fixture and no-live-auth state: [Android](android-gestural-deck.png), [iOS](ios-deck.png). |
| two-surfaces | PASS on Pixel_7 | Deck and Configuration have a continuous footer-colored navigation strip in [gesture Deck](android-gestural-deck.png), [gesture Configuration](android-gestural-configuration.png), [three-button Deck](android-threebutton-deck.png) and [three-button Configuration](android-threebutton-configuration.png). Physical-phone coverage remains open. |
| reading-transparent | PASS on Pixel_7 | The reading surface continues beneath the [gesture indicator](android-gestural-reading.png) and [three buttons](android-threebutton-reading.png), without a separate contrast scrim. Physical-phone coverage remains open. |
| three-button | PASS on Pixel_7 | White buttons are legible on the dark [Deck](android-threebutton-deck.png) and [reader](android-threebutton-reading.png). The [keyboard](android-threebutton-keyboard.png) uses legible dark buttons on its light surface. Physical-phone coverage remains open. |
| ios-edges | FAIL to establish fully | [Deck](ios-deck.png), [Configuration](ios-configuration.png) and [report](ios-report.png) show edge-filling dark surfaces and top inset spacing. A home indicator is not visible in these captures; that part of the criterion is not proven. This is a proof gap, not a diagnosis that the indicator is broken. |
| safe-controls | FAIL | The [focused iOS field with the keyboard visible](ios-keyboard-focused.png) zooms the page and clips the banner and controls on the left. Android Configuration anchor scrolling also produces [overlap at font scale 1.3](android-font-anchor-overlap.png) and [a heading beneath the landscape status bar](android-landscape-anchor-overlap.png). Android's [gesture keyboard](android-gestural-keyboard.png) and [three-button keyboard](android-threebutton-keyboard.png) keep the field and footer above the keyboard. |
| web-navigation | PASS in the browser fixture; ordinary web preservation supported by regression tests | [Deck](browser-deck.png), [Configuration](browser-configuration.png) and [report](browser-report.png) retain their destinations. The browser run exercised Back, return to Deck and direct report cold start without external requests or script errors. Shared browser source is unchanged; 134 focused tests, including existing shared navigation/report/Configuration tests, pass. This run did not inspect a live hosted boat. |

Android Back with `input keyevent 4` returns to Configuration in [gesture mode](android-gestural-back.png) and [three-button mode](android-threebutton-back.png). The Android [left-edge gesture](android-edge-back.png) also returns to Configuration. On iOS, Configuration → report followed by swipes `(1,450)→(350,450)` over 0.6 seconds and `(8,430)→(390,430)` over one second leaves the report open: [first result](ios-edge-back.png), [retry](ios-edge-back-retry.png). iOS edge Back therefore fails this run.

Android text enlarges at font scale 1.3. The requested font-scale and landscape captures are listed in the gallery below. The requested iOS `accessibility-extra-large` setting was applied and queried: [setting](ios-content-size.txt), [report](ios-large-text-report.png). The web text shows no obvious enlargement from that iOS setting. [iOS landscape](ios-landscape-idb.png) uses a landscape app frame of 874×402 points; both capture tools return its raw portrait-sized framebuffer with rotated content, preserved here without editing.

All native screen changes in this run used real taps and gestures, without an injected initial hash. `idb` drove iOS taps, input, Eject to show the software keyboard, rotation and swipes. AppleScript could not read Simulator menus because it lacked assistive access. A transient Android System UI ANR interrupted the first capture attempt; selecting Wait recovered the fixture, and the retry waits for the fixture label. [Environment interruption](android-systemui-anr.png).

The same directory contains baseline/restored Android settings and APK identity metadata. Font scale, auto-rotation, rotation, hardware-keyboard visibility and enabled overlays match the saved Android baseline exactly; WindowManager rotation is restored to free. Pixel_7 is shut down. iOS content size is restored to large, orientation to portrait, and the dedicated Simulator is shut down. See [cleanup](cleanup.json). Screenshots live only on the orphan evidence branch; none were added to the source PR.


## Capture gallery

- [android-gestural-deck.png](android-gestural-deck.png)
- [android-gestural-configuration.png](android-gestural-configuration.png)
- [android-gestural-reading.png](android-gestural-reading.png)
- [android-gestural-back.png](android-gestural-back.png)
- [android-gestural-keyboard.png](android-gestural-keyboard.png)
- [android-gestural-landscape-deck.png](android-gestural-landscape-deck.png)
- [android-gestural-landscape-configuration.png](android-gestural-landscape-configuration.png)
- [android-gestural-landscape-reading.png](android-gestural-landscape-reading.png)
- [android-threebutton-deck.png](android-threebutton-deck.png)
- [android-threebutton-configuration.png](android-threebutton-configuration.png)
- [android-threebutton-reading.png](android-threebutton-reading.png)
- [android-threebutton-back.png](android-threebutton-back.png)
- [android-threebutton-keyboard.png](android-threebutton-keyboard.png)
- [android-threebutton-landscape-deck.png](android-threebutton-landscape-deck.png)
- [android-threebutton-landscape-configuration.png](android-threebutton-landscape-configuration.png)
- [android-threebutton-landscape-reading.png](android-threebutton-landscape-reading.png)
- [android-edge-back.png](android-edge-back.png)
- [android-font-1.3-deck.png](android-font-1.3-deck.png)
- [android-font-1.3-configuration.png](android-font-1.3-configuration.png)
- [android-font-1.3-reading.png](android-font-1.3-reading.png)
- [android-font-anchor-overlap.png](android-font-anchor-overlap.png)
- [android-landscape-anchor-overlap.png](android-landscape-anchor-overlap.png)
- [android-systemui-anr.png](android-systemui-anr.png)
- [ios-deck.png](ios-deck.png)
- [ios-configuration.png](ios-configuration.png)
- [ios-report.png](ios-report.png)
- [ios-keyboard-focused.png](ios-keyboard-focused.png)
- [ios-edge-back.png](ios-edge-back.png)
- [ios-edge-back-retry.png](ios-edge-back-retry.png)
- [ios-large-text-report.png](ios-large-text-report.png)
- [ios-landscape-idb.png](ios-landscape-idb.png)
- [browser-deck.png](browser-deck.png)
- [browser-configuration.png](browser-configuration.png)
- [browser-report.png](browser-report.png)
