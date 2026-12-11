# Glass widget paging and header checks

Browse waiting cards directly from the home-screen widget: swipe up/down on Android, or use Previous/Next on iOS 17+. Each card keeps its title, a short summary or answer options, and its link to the decision. The feed returns up to 10 cards, oldest first, with an explicit total. Existing `count`/`items` fields remain compatible with installed widgets.

The iOS widget preserves the selected decision across refreshes and shows its position. Android resets its page when the list changes and ignores requests for rows removed during a refresh, preventing blank cards and service crashes after answers.

Stacked above #761 (`feat/glass-fcm-ios`). Existing stack branches were not changed.

The app uses the same glass page as the browser. With one local wharf build at a 393px viewport, both headers start at x=16/y=14, are 24px high, and use the same 15px title font. Android's status-bar inset is native padding; `body::before` is 0px high. Local CLI and wharf desktop headers also match at x=16/y=14/height=34. The deployed `glass.lobstah.dev` page is older: its script has no native bridge marker and its CSS has no app safe-area rules. No header CSS change or deployment was needed.

| Check | Result | Evidence |
| --- | --- | --- |
| Pixel 5 / API 35: swipe across 3 decisions and back | Pass | [1](android-page-1.png), [2](android-page-2.png), [3](android-page-3.png), [back](android-previous.png) |
| Android: tap selected card | Pass | [Decision opened](android-tap-through.png) |
| Android: answer from last page, then single/empty states | Pass | [Last page](android-reset-last-page.png), [refresh](android-answered-refresh.png), [single](android-single.png), [empty](android-empty.png) |
| Android header before/after and phone-width browser | Pass | [Before](android-header-before.png), [after](android-header-after.png), [browser](phone-web-matched-width.png) |
| Desktop local CLI and wharf header | Pass | [CLI](desktop-local.png), [wharf](desktop-wharf.png) |
| iPhone 17 Pro / iOS 26.3: Next/Previous across 3 decisions | Pass | [1](ios-page-1.jpg), [2](ios-page-2.jpg), [3](ios-page-3.jpg), [previous](ios-previous.jpg) |
| iOS: tap-through, answer refresh, single card | Pass | [Decision](ios-tap-through.jpg), [refresh](ios-answered-refresh.jpg), [single](ios-single.jpg) |

Validation: five wharf feed tests; 32 parity/bridge/Swift paging tests; Android build and all 13 JVM tests; signed iOS Simulator build; comment and whitespace checks. The final build and all 32 checks also pass on the updated parent. Native checks use a local demo account. Both test devices were shut down after testing. No AndroidRuntime errors occurred while removing the final cards.

All captures are on `pr-evidence`; the feature branch contains no screenshots.

