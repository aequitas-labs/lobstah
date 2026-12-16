# Internal release checklist

Chris does every step here by hand. No agent creates an account, key, certificate, profile or store record, and no agent signs or uploads a build. CI builds the unsigned release on every pull request that changes the app (`.github/workflows/glass-app.yml`) and never holds signing credentials.

Release builds use `dev.lobstah.glass`. Debug builds use `dev.lobstah.glass.debug`, so both can sit on one phone.

## Before the first upload

### Android

1. Create the Aequitas Play Console account and the app for `dev.lobstah.glass`, and enroll in Play App Signing. Keep the upload key outside this repository.
2. Copy the Play app-signing certificate's SHA-256 fingerprint and the upload key's fingerprint into wharf's `ANDROID_APP_IDENTITIES`, for example `[{"package":"dev.lobstah.glass","fingerprints":["AA:BB:…"]}]`. Deploy wharf.
3. Add the app's signing origin, `android:apk-key-hash:<base64url SHA-256 of the Play app-signing certificate>`, to the approved Android app origins in `apps/cli/src/run-passkey.ts`, and ship that lobstah release to the boats.
4. Put the Firebase project's `google-services.json` in `android/app/`.

### iOS

1. Create the App Store Connect record for `dev.lobstah.glass`, an internal TestFlight group, the App Privacy answers and the export compliance answer.
2. Put `<Team ID>.dev.lobstah.glass` in wharf's `APPLE_APP_IDS` and deploy wharf.
3. Enable Push Notifications on the bundle ID and set the APNs secrets in wharf's README, with `APNS_HOST` unset for TestFlight.
4. Register the widget's bundle ID, `dev.lobstah.glass.widget`, the share extension's, `dev.lobstah.glass.share`, and the App Group `group.dev.lobstah.glass`. Add the group to all three bundle IDs.

## Each upload

1. Raise `versionCode` in `android/app/build.gradle` and `CURRENT_PROJECT_VERSION` in all six Xcode configurations: the app's, the widget's and the share extension's. Keep `versionName` and `MARKETING_VERSION` equal.
2. From the repository root:

   ```sh
   pnpm install --frozen-lockfile
   pnpm build
   pnpm --filter @lobstah/glass-app release:check
   pnpm --filter @lobstah/glass-app sync
   ```

   `release:check` refuses a version number already used or lower than the last upload in `release-uploads.json`.
3. Android: in Android Studio, Build › Generate Signed App Bundle, release variant, with the upload key. Upload the `.aab` to the internal testing track.
4. iOS: open `ios/App/App.xcodeproj`, choose the Aequitas team, Product › Archive with the Release configuration, then Distribute App › TestFlight Internal Only.
5. Record the uploaded numbers in `release-uploads.json` and commit them.

## On the installed builds

Install from Play internal testing and from TestFlight, then check on each:

- The icon shows the star and the lobster.
- Sign in with GitHub returns to the app.
- Pair a passkey and run a card.
- Turn on notifications and receive one for a waiting decision.
- Install the next upload over this one and stay signed in.

Play production and the App Store are separate decisions.
