# Glass geometry fixture

Slice 1 is a Debug-only app with bundled data and no live authentication, boat connection or mutations. It renders the shared Deck, Configuration and standalone ReportShell. The existing browser app is unchanged.

Use Node 22 or newer, pnpm, JDK 21 and Android SDK 36. iOS requires Xcode 26 or newer; the Simulator needs no Apple account or development team. Capacitor core, CLI, Android and iOS are pinned to 8.6.3. The app starts at version 0.1.0, build 1, with the separate fixture identity `dev.lobstah.glass.fixture`.

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm --filter @lobstah/glass-app sync
```

Chris runs the Android build and installation. `assembleDebug` uses the Android toolchain's local debug signing identity, creating its standard debug keystore if needed. Agents do not run this step.

```sh
cd apps/glass-app/android
./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n dev.lobstah.glass.fixture/.MainActivity
```

Set `ANDROID_HOME` to the SDK directory if the machine does not already configure it. On this Mac it is `/Users/chris/Library/Android/sdk`. No Play account or upload is involved.

For iOS, list Simulator targets, then run the fixture on an available iPhone 17 Pro:

```sh
pnpm --filter @lobstah/glass-app exec cap run ios --list
pnpm --filter @lobstah/glass-app exec cap run ios --target <simulator-id>
```

Alternatively, `pnpm --filter @lobstah/glass-app ios:open` opens Xcode. Select the App scheme, Debug configuration and an iPhone Simulator, then Run. Do not select a physical iPhone, configure a development team or archive this fixture.

The top banner identifies the fixture and links to Deck, Configuration and the standalone report. Use the keyboard field to check focus and resizing; its text stays on the device. On Android, inspect the bottom strip against the visible footer on Deck and Configuration, then against the reading background on the report. Repeat in gesture and three-button navigation and check button readability. Android Back and the iOS edge swipe should return through the screen history.

On iPhone 17 Pro, check the status bar, Dynamic Island, home indicator and side cutouts in portrait and landscape. Enlarge text, scroll to both ends, rubber-band the report and open the keyboard. Record the device, OS, WebView version and any gaps. Simulator and browser evidence cannot establish how Chris's physical Android phone draws its system bars. Keep screenshots outside Git.
