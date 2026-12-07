# Slice 1 device recheck

All seven slice 1 criteria pass in this rerun on the requested Pixel_7 emulator and iPhone 17 Pro Simulator. These are my visual judgments, not human approvals recorded in ume. Chris explicitly designated the emulator as the Android acceptance evidence; no physical-phone step remains.

PR #675 source: `0f8dabb65706acbf20cafab5c9b2e827a25a5925`. Android and browser captures use `aa5f7b47`; the final commit changes only the iOS gesture recognizer, so their tested code is identical at the final source. iOS captures use the final gesture implementation.

The input uses a minimum 16px font, preventing iOS focus zoom. Fixture navigation handles history and resets scroll explicitly, preventing Configuration fragment scrolling beneath system bars. An iOS pan beginning within 24 points of the left edge and ending more than 80 points right returns through fixture history while allowing web scrolling. Both the report-to-Configuration and Configuration-to-Deck swipes passed.

| Criterion | Verdict | Evidence and judgment |
| --- | --- | --- |
| fixture-install | PASS | [Android](fixed-android-gestural-deck.png) and [iOS](fixed-ios-deck.png) install, launch and identify the fixture with no live auth. |
| two-surfaces | PASS | Footer and Android navigation strip form one surface on [gesture Deck](fixed-android-gestural-deck.png), [gesture Configuration](fixed-android-gestural-configuration.png), [three-button Deck](fixed-android-threebutton-deck.png) and [three-button Configuration](fixed-android-threebutton-configuration.png). |
| reading-transparent | PASS | The reading surface continues beneath the [gesture indicator](fixed-android-gestural-reading.png) and [three buttons](fixed-android-threebutton-reading.png), with no separate navigation scrim. Scrolling text can continue beneath the transparent system region. |
| three-button | PASS | Buttons remain legible on [Deck](fixed-android-threebutton-deck.png), the [reader](fixed-android-threebutton-reading.png), and the light [keyboard surface](fixed-android-threebutton-keyboard.png). |
| ios-edges | PASS | [Deck](fixed-ios-deck.png), [Configuration](fixed-ios-configuration.png) and the [report](fixed-ios-report.png) fill the edges with safe top spacing. The real [home indicator](fixed-ios-home-indicator.png) appears in the footer padding below the controls; [landscape Configuration](fixed-ios-landscape-configuration.png) also shows it. No indicator was drawn or composited. |
| safe-controls | PASS | The visible [iOS keyboard](fixed-ios-keyboard-visible.png) leaves the field and fixture links at their original scale and within the screen. Android [1.3× Configuration](fixed-android-font-1.3-configuration.png) and [landscape Configuration](fixed-android-gestural-landscape-configuration.png) no longer scroll under the status region. Both Android keyboards keep the field and footer above the keyboard. Large-text and landscape captures for all three screens are in the gallery. |
| web-navigation | PASS | Browser [Deck](fixed-browser-deck.png), [Configuration](fixed-browser-configuration.png) and [report](fixed-browser-report.png) retain navigation. Back, return to Deck and cold report start pass without external requests or script errors. Shared browser source is unchanged; shared navigation regression tests pass. No live hosted boat was inspected. |

Android Back returns to Configuration in [gesture](fixed-android-gestural-back.png) and [three-button](fixed-android-threebutton-back.png) modes. The [Android edge swipe](fixed-android-edge-back.png) returns there too. iOS left-edge swipes `(1,450) → (350,450)` over 0.6 seconds return from report to [Configuration](fixed-ios-edge-back.png), then to [Deck](fixed-ios-edge-back-deck.png).

Android: headless Pixel_7, Android 17 / API 37, 1080×2400, density 420, Google WebView 150.0.7871.124. iOS: iPhone 17 Pro Simulator on iOS 26.2, FC3FD489-3345-4C9C-B440-EF8505E132FF. The Android APK certificate matches the existing debug keystore, whose modification date is unchanged. No keys or accounts were created.

Android font scale 1.3 visibly enlarges text. iOS accessibility-extra-large was applied and queried in [the recorded setting](fixed-ios-content-size.txt); web text does not visibly enlarge from that OS setting, but controls remain clear. iOS landscape captures preserve the raw portrait-sized framebuffer with rotated content returned by simctl; the app itself is landscape. Home-indicator capture followed a short bottom-edge touch/swipe so the normally fading native indicator was visible.

All native routes were driven with real taps and gestures. idb drove iOS taps, input, keyboard visibility, rotation and Back. Nothing requested remains unautomated. Browser captures prove browser behavior, not native system bars.

Validation passed: repository build and lint, 135 focused tests covering fixture navigation/safety, comments and existing shared Configuration/report/phone navigation, Playwright across the three screens and cold report start, Android debug build with the existing key, and unsigned Debug iOS Simulator build. The final Swift-only commit passed an additional native build. Heavy work ran through lobstah heavy.

[Cleanup](fixed-cleanup.json): Android font/rotation/keyboard/overlay settings match baseline; WindowManager rotation is free. iOS content size is restored to large and orientation to portrait. Both dedicated devices are shut down. Captures are only on the orphan pr-evidence branch.

## Capture gallery

- [android-threebutton-keyboard.png](fixed-android-threebutton-keyboard.png)
- [android-gestural-keyboard.png](fixed-android-gestural-keyboard.png)
- [android-gestural-landscape-deck.png](fixed-android-gestural-landscape-deck.png)
- [android-gestural-landscape-configuration.png](fixed-android-gestural-landscape-configuration.png)
- [android-font-1.3-configuration.png](fixed-android-font-1.3-configuration.png)
- [android-edge-back.png](fixed-android-edge-back.png)
- [android-threebutton-landscape-reading.png](fixed-android-threebutton-landscape-reading.png)
- [android-gestural-reading.png](fixed-android-gestural-reading.png)
- [android-threebutton-deck.png](fixed-android-threebutton-deck.png)
- [android-threebutton-configuration.png](fixed-android-threebutton-configuration.png)
- [android-gestural-back.png](fixed-android-gestural-back.png)
- [android-gestural-configuration.png](fixed-android-gestural-configuration.png)
- [android-font-1.3-deck.png](fixed-android-font-1.3-deck.png)
- [android-gestural-deck.png](fixed-android-gestural-deck.png)
- [android-threebutton-landscape-deck.png](fixed-android-threebutton-landscape-deck.png)
- [android-font-1.3-reading.png](fixed-android-font-1.3-reading.png)
- [android-threebutton-reading.png](fixed-android-threebutton-reading.png)
- [android-threebutton-landscape-configuration.png](fixed-android-threebutton-landscape-configuration.png)
- [android-threebutton-back.png](fixed-android-threebutton-back.png)
- [android-gestural-landscape-reading.png](fixed-android-gestural-landscape-reading.png)
- [ios-deck.png](fixed-ios-deck.png)
- [ios-configuration.png](fixed-ios-configuration.png)
- [ios-report.png](fixed-ios-report.png)
- [ios-edge-back.png](fixed-ios-edge-back.png)
- [ios-edge-back-deck.png](fixed-ios-edge-back-deck.png)
- [ios-keyboard-visible.png](fixed-ios-keyboard-visible.png)
- [ios-home-indicator.png](fixed-ios-home-indicator.png)
- [ios-large-text-deck.png](fixed-ios-large-text-deck.png)
- [ios-large-text-configuration.png](fixed-ios-large-text-configuration.png)
- [ios-large-text-report.png](fixed-ios-large-text-report.png)
- [ios-landscape-deck.png](fixed-ios-landscape-deck.png)
- [ios-landscape-configuration.png](fixed-ios-landscape-configuration.png)
- [ios-landscape-report.png](fixed-ios-landscape-report.png)
- [browser-report-landscape.png](fixed-browser-report-landscape.png)
- [browser-deck.png](fixed-browser-deck.png)
- [browser-report.png](fixed-browser-report.png)
- [browser-configuration.png](fixed-browser-configuration.png)
