# Android PWA navigation-strip diagnosis

Tested December 5, 2026. No app fixes, source commits, or PRs. Screenshot publication is confined to the requested `pr-evidence` branch. The test emulator was shut down; the pre-existing Android 17 emulator was left running.

[Screenshot overview](https://github.com/aequitas-labs/lobstah/blob/pr-evidence/android-nav-strip/contact-sheet.jpg). Full-resolution PNGs and sampled pixel values are in the same evidence folder.

## Result

There are three distinct browser behaviours. Android 15 alone does not tell us which one applies:

1. **Chrome 145.0.7632.218:** the standalone activity paints the bottom system area with its native default. In dark mode this measured **`#121318`**. Changing theme-color metadata, HTML/body backgrounds, or the app's fixed bottom bar did not recolour it. Gesture navigation did not make it transparent.
2. **Chromium 161.0.8204.0, default flags:** the native bottom system area uses the **installed manifest's `theme_color`**, independently of the page's current theme-color metadata and CSS. Fresh home-screen installations reproduced this for all three live apps.
3. **Chromium 161 with standalone edge-to-edge explicitly enabled:** with `viewport-fit=cover`, page content draws behind the navigation area. The fixed bottom bar's background paints it; its safe-area padding protects the controls. This is an experimental configuration, **not the default observed above**.

The actual phone's Chrome version, flags and installed manifest were not available. Therefore this report identifies the exact mechanisms and the deployed mismatches, but does not claim to have identified which browser path Chris's phone uses.

## Per-app findings

Colours below are dark-theme measurements, away from navigation icons and borders. The 161 column uses fresh installations from the live URLs, with default flags.

| App | Current system strip, Chromium 161 | App bottom-bar colour | Current strip, Chrome 145 | What needs to change |
| --- | --- | --- | --- | --- |
| Matcha | `#f3f1e8` | `#3d4f3c` | `#121318` | Publish `matcha/public/manifest.json` with `theme_color: "#3d4f3c"`; the pending product branch already has it. |
| ume | `#281d24` | `#281d24` | `#121318` in the standalone activity control | No dark-theme colour correction is needed on `origin/mvp`; its live manifest already matches the bottom bar. An older browser's native default is not repaired by changing these CSS colours. |
| lobstah glass | `#0e1116` | `#161b22` | `#121318` in the standalone activity control | Set hosted `GLASS_MANIFEST.theme_color` to `#161b22` in `services/wharf/src/glass-install.ts`; mirror the manifest in `apps/cli/src/glass.ts` and the theme-color meta in `apps/cli/glass/index.html`. |

On the older browser, none of those manifest edits can be promised to fix the native strip: a browser build with the navigation-colour fix, or an actually active edge-to-edge path, is required. I verified the corrected behaviour in Chromium 161; I did not establish the first stable Chrome release containing the fix.

### Matcha: production is behind both supplied branches

Read-only refs: `origin/main` = `6b1beb386f3ba6bfc3eea4a029e417eadb347b38`; `origin/product/matcha` = `ac12525d2de6057a396e879cb508b5c4290f1a50`.

| Setting | Live `matcha.money` | `origin/main` | `origin/product/matcha` |
| --- | --- | --- | --- |
| Manifest `theme_color` | `#f3f1e8` | `#88b04b` | `#3d4f3c` |
| Manifest `background_color` | `#f3f1e8` | `#2f3e2e` | `#2f3e2e` |
| Dark page theme-color metadata | `#2f3e2e` at runtime | `#2f3e2e` in layout | `#3d4f3c` in layout and sync component |
| `viewport-fit=cover` | Present | Absent in layout | Present |

The latest commit is **not deployed at the tested URL**. Deploying `main` as inspected would still leave the native bar wrong, just a different wrong green. Publish the product-branch manifest value instead. Keep `background_color: "#2f3e2e"` for the intended dark launch background; changing that property alone is not the navigation-strip fix.

The actual layout path is `matcha/src/app/layout.tsx`; the synchronizer is `matcha/src/components/ThemeColorSync.tsx`. The product branch already sets page theme colours to `#ffffff` in light mode and `#3d4f3c` in dark mode. `matcha/src/components/ui/BottomNav.tsx` already uses `bg-card` and `pb-[env(safe-area-inset-bottom)]`; `matcha/src/app/globals.css` defines dark `--card: #3d4f3c` and page `--background: #2f3e2e`. Do not change the whole page background to the card colour to fix a native bar.

[Real demo bottom bar on Chrome 145](https://github.com/aequitas-labs/lobstah/blob/pr-evidence/android-nav-strip/matcha-baseline.png), [fresh 161 installation](https://github.com/aequitas-labs/lobstah/blob/pr-evidence/android-nav-strip/matcha161-installed.png), [161 with an empty swatch using the bottom bar's CSS properties](https://github.com/aequitas-labs/lobstah/blob/pr-evidence/android-nav-strip/matcha161-bar-swatch.png).

### ume: dark colours are already aligned

Read-only ref `origin/mvp` = `4a068a93c73f2baa10740ea7ebad62bcbe95a130`.

`next/app/public/manifest.webmanifest` already has `theme_color: "#281d24"` and `background_color: "#1e151b"`, matching the live manifest. `next/app/src/components/organisms/nav/BottomTabs.tsx` uses `bg-surface` with safe-area bottom padding. The shared `ume/tokens/tokens.css` defines dark `--surface: #281d24` and light `--surface: #ffffff`. `next/app/index.html` already requests `viewport-fit=cover`. `next/app/src/lib/theme.ts` synchronizes the page theme-color metadata to the surface.

No dark-mode CSS or manifest value needs changing. If the phone still shows a default near-black strip, check its browser path and installed manifest before editing the app. Page theme synchronization is not sufficient to update a native bar that reads the installed manifest.

There is a separate light-mode limitation: a single installed `theme_color: "#281d24"` cannot also equal the light bottom bar's `#ffffff`. Page metadata updates alone did not change that native bar in the tested default 161 path. Setting the manifest to `#ffffff` would favour light mode and break the dark match. Adaptive matching requires the browser's edge-to-edge path or a browser-supported adaptive native theme; do not treat changing both page meta tags as a complete fix.

[Installed ume on 161](https://github.com/aequitas-labs/lobstah/blob/pr-evidence/android-nav-strip/ume161-installed.png), [red page metadata changes only the top bar](https://github.com/aequitas-labs/lobstah/blob/pr-evidence/android-nav-strip/ume161-meta-red.png), [blue page CSS leaves the bottom strip plum](https://github.com/aequitas-labs/lobstah/blob/pr-evidence/android-nav-strip/ume161-css-blue.png).

### Glass: manifest intentionally differs from the bottom bar

The live hosted manifest is `theme_color: "#0e1116"`, `background_color: "#0e1116"`. The hosted page also emits theme-color `#0e1116`. `packages/glass-ui/ui/glass.css` sets `.bottombar` to `background: var(--card)`, with `--card: #161b22`, and already includes safe-area bottom padding.

For native-strip matching, change **only the manifest theme colour** to `#161b22` at both manifest producers: hosted `services/wharf/src/glass-install.ts` and local `apps/cli/src/glass.ts`. The hosted meta is derived from that manifest constant; update the separate development-page meta in `apps/cli/glass/index.html` to `#161b22` as well. Keep `background_color: "#0e1116"` and the page background unchanged.

For browsers that actually enable standalone edge-to-edge, glass additionally needs `viewport-fit=cover`: add it to the viewport content in `apps/cli/glass/index.html` and in the hosted document producer `services/wharf/src/glass-page.ts`. The existing bottom-bar padding then protects the controls while `#161b22` extends behind them. This viewport edit is **not sufficient on its own** to bypass an older/default native strip.

[Hosted glass with an empty `.bottombar` swatch](https://github.com/aequitas-labs/lobstah/blob/pr-evidence/android-nav-strip/glass161-bar-swatch.png).

## Controlled tests

| Test | Observation | Conclusion |
| --- | --- | --- |
| Chrome 145 Matcha demo: theme-color metadata red | Bottom strip stays `#121318` | Page theme metadata does not control this native strip. |
| Same activity: HTML/body blue, actual bottom nav green | Bottom bar becomes green; system strip stays `#121318` | The page is not drawing behind the native strip. |
| Installed ume, default 161: metadata red, then HTML/body blue | Status bar turns red; bottom stays `#281d24` | Installed manifest and page theme metadata have different jobs. |
| Glass manifest interception before a fresh 161 install: `theme_color` red | System strip becomes `#ff0000` | Installed manifest controls the default native strip. |
| Same installed test app: metadata blue and page CSS green | Top becomes blue, page green, bottom stays red | Native strip is independent of both page inputs. |
| Same red-manifest installation, gesture navigation | Strip remains red | Gesture navigation alone does not imply CSS behind the strip. |
| Explicit 161 standalone edge-to-edge experiment, ume viewport cover | `innerHeight` 851 CSS px, bottom inset 24px; changing fixed bar to green changes pixels behind the gesture handle to green | In this path, the fixed bar's background paints the strip. |
| Same edge-to-edge control, remove viewport cover | `innerHeight` drops to 777; inset becomes 0; separate native default strip returns | Viewport opt-in matters when the browser enables this path. |

The experiment flag was `--enable-features=WebAppShortEdgesCutoutMode:enable_standalone/true`. It required a second process launch because Chromium caches startup feature parameters. The experiment is diagnostic evidence, not a recommended production dependency.

Screenshots: [145 green nav / unchanged native strip](https://github.com/aequitas-labs/lobstah/blob/pr-evidence/android-nav-strip/matcha-css-blue-green.png), [red installed manifest](https://github.com/aequitas-labs/lobstah/blob/pr-evidence/android-nav-strip/glass161-manifest-red.png), [green page / blue metadata / red strip](https://github.com/aequitas-labs/lobstah/blob/pr-evidence/android-nav-strip/glass161-manifest-red-css-green.png), [red gesture strip](https://github.com/aequitas-labs/lobstah/blob/pr-evidence/android-nav-strip/glass161-gesture-red.png), [edge-to-edge green CSS behind gesture handle](https://github.com/aequitas-labs/lobstah/blob/pr-evidence/android-nav-strip/ume161-edge-green-meta-red.png), [cover removed](https://github.com/aequitas-labs/lobstah/blob/pr-evidence/android-nav-strip/ume161-edge-cover-removed.png).

## Method and limits

Android emulator `bao_test`, API 35 / Android 15, fingerprint `google/sdk_gphone64_arm64/emu64a:15/AE3A.240806.043/12960925:userdebug/dev-keys`, 1080×2340, DPR 2.75. It ran separately on port 5556 with `-read-only -no-snapshot-save`; no AVD files were changed. Both three-button and gesture navigation were tested in Android dark mode. Pixel values were sampled from lossless native `adb screencap` PNGs.

The image shipped Chrome 124. Chrome 145 and its Trichrome library were copied read-only from the already-running emulator and installed into the disposable instance. The current comparison build came from Google's Chromium snapshot server, Android_Arm64 revision `1763777`, version 161.0.8204.0. It is a development snapshot, not a claimed stable release.

Matcha's 145 home-screen icon already existed in the AVD snapshot and opened the public Demo User dashboard. No real credentials were used. Chrome 145's ume Install action did not yield a WebAPK on this Google APIs image; ume/glass 145 comparisons used the same standalone WebappActivity shell launched directly. Under Chromium 161, all three live sites were installed through the browser's Install action and opened from home-screen icons, with standalone display mode verified. These were Chrome-hosted shortcuts, not minted WebAPK packages. Thus **WebAPK refresh timing was checked against documentation, not measured end to end**.

The public ume and glass pages do not render the authenticated bottom nav. Their bottom-bar values were read from source; the glass comparison adds an empty bar using the existing `.bottombar` CSS. The Matcha 161 sign-in comparison adds an empty fixed bar with the same background and safe-area properties as its real bottom nav. The experimental ume screenshots similarly use an empty nav with its source styling. These swatches are local DevTools mutations, not claimed authenticated UI. Unmodified login-page screenshots are provided separately.

The red-manifest test intercepted only the manifest response through CDP before installation. It changed `theme_color` and gave the test installation a distinct `id`/`start_url` query (`nav-strip-red`); it did not change `background_color`. No origin deployment was changed.

## Browser implementation and refresh evidence

Chromium's [August 6, 2026 navigation-bar fix](https://chromium.googlesource.com/chromium/src/+/0a6ab4f0e2ce17e572b05400ae6eacd7fc5389f0) explicitly adds installed-manifest theme colouring to webapp/WebAPK activities, which previously retained the native default. This agrees with the 145/161 measurements.

The current [native activity implementation](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/chrome/android/java/src/org/chromium/chrome/browser/customtabs/BaseCustomTabActivity.java) and [installed-app architecture](https://github.com/chromium/chromium/blob/main/components/webapps/docs/android_architecture.md) distinguish native colouring from opt-in page drawing behind the bars. The standalone short-edges parameter is off by default in the inspected source. The general [Chrome edge-to-edge guide](https://developer.chrome.com/docs/css-ui/edge-to-edge) does not establish that every installed standalone PWA has this behaviour.

For a real WebAPK, [Chrome's manifest-update documentation](https://web.dev/articles/manifest-updates) describes checks throttled to roughly 24 hours, followed by an asynchronous update with app windows closed and suitable power/network conditions. It documents `about://webapks` → Update for manually scheduling a refresh. This is not a guaranteed one- or two-day completion time, and cannot compensate for a manifest that production never published. The non-WebAPK shortcuts tested here do not exercise that updater; reinstalling creates a fresh metadata baseline.
