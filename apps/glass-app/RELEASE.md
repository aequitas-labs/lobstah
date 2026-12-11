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
3. Enable Push Notifications on both bundle IDs, copy the Firebase plists as described in README.md, and upload the APNs authentication key to Firebase project `lobstah-glass-cd6de`. Wharf sends both platforms through `FCM_SERVICE_ACCOUNT`.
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

## App Store submission

1. At your own terminal, from `services/wharf`, run `node scripts/review-credential.mjs`. It prints a password and the command that stores only its verifier on wharf. Run that command. Put the password in App Store Connect, App Review Information, Sign-in information, with `app-review` as the user name. Keep it nowhere else.
2. From a fresh install, tap App Review sign-in under Continue with GitHub and enter the password. Check that the deck asks "Ship version 1.4 to everyone today?", that the helm button, the widget and Share work, and that none of your boats appear.
3. Write the listing, screenshots and App Privacy answers, paste the review notes below, and submit.
4. When review ends, run `npx wrangler secret delete REVIEW_CREDENTIAL_VERIFIER` from `services/wharf`. Every review session ends at once. Run step 1 again before the next submission.

A rejection under guideline 4.8 reopens slice 9 of the plan, with the reviewer's notes.

### Review notes

> spyglass is the phone app for lobstah, a development tool that runs coding agents on the developer's own Mac against their GitHub repositories. The app shows what the agents are working on, the pull requests, checks and reports they produce, and asks the developer when an agent needs a decision. People sign in with GitHub, which only confirms who they are. Repository access stays on the paired Mac, which holds its own credentials.
>
> To review without a GitHub account or a Mac, tap "App Review sign-in" under "Continue with GitHub" on the sign-in screen, and enter the password from Sign-in information. It opens a private demo account with one demo boat: a decision waiting on the deck, a finished task with its report, and a task in progress. You can answer the decision, message the helm with the round button, add the widget, share a link or screenshot to spyglass, and ask Siri "What's waiting on me in spyglass". The demo account can't see or reach anyone else's data. Deleting it from the boat list works as it does for any account, and signing in again starts a new demo.
