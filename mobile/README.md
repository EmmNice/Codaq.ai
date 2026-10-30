# Codaq mobile (iOS and Android)

Expo SDK 58 · React Native 0.88 · TypeScript · Expo Router. It uses the same backend as
`apps/web`: Cognito sign-in, the platform HTTP API and the generation WebSocket.

The app covers the core build-with-AI loop and nothing else:

| Screen | What it does |
|---|---|
| Sign in / Create account / Reset password | Cognito SRP sign-in with optional TOTP. Sign-up goes through `POST /auth/signup` (FraudShield) and is confirmed with the 6-digit email code. |
| Home (`src/app/index.tsx`) | Prompt box, model picker and your projects. **Build** creates the project and starts the agent. Pull to refresh; long-press a project to delete it. |
| Project (`src/app/project/[id].tsx`) | **Chat**: history, the live plan and files being written, stop, steering messages, permission requests and questions. **Preview**: the app running in a WebView. **Publish / Update / Open**. |
| Account | Plan and balance, sign out, delete account. A link to web billing appears only in builds with `EXPO_PUBLIC_PURCHASE_LINKS=1` (see below). |
| Import (`src/app/import.tsx`) | GitHub / GitLab (your repo list once connected, or any public repo by URL + branch) and upload of a .zip or files, filtered by the same `selectImportFiles` rules as the web. |
| Deployments / Integrations | Where each app is live (Codaq hosting, Vercel, Netlify, Railway) and connect/disconnect of Git and hosting tokens. |
| Workspaces | Switch or create workspaces from the sidebar, rename, invite, remove members, delete. |
| Plans & billing (`src/app/plans.tsx`, the sidebar's plan card) | Credits, your subscription (renewal date, card, cancel/keep, remove card), plans monthly or yearly with Subscribe / Switch, Pay as you go top-ups, credit history. Bachs checkout in a secure browser tab; the app confirms the payment with the server afterwards. Buying shows only with `EXPO_PUBLIC_PURCHASE_LINKS=1` (on for the preview and lab APKs, off for the store build: the release guard refuses it there until store billing is approved). |

These stay on the web: the code editor, billing checkout, support, docs and onboarding.

## Phones, tablets and foldables

`src/lib/device.ts` detects the hardware (`expo-device`: phone / tablet / foldable) and picks the
layout from the current window size, so it follows rotation, unfolding and split screen:

- under 360dp wide: tighter padding and type (small phones);
- 600dp and up on the shortest side: wider gutters, content capped at 760dp;
- 900dp and up wide (tablet landscape, open foldable): the sidebar stays pinned, and a project
  shows chat next to preview/code.

Phones stay portrait. Tablets and foldables rotate. Android 16 ignores orientation locks on large
screens, so every screen adapts to its size instead of relying on a lock. Diagnostics show the device
line, e.g. `Google Pixel 8 · phone · Android 14 (API 34) · 411×914dp · 7 GB RAM`.

## Weak or no connection

- Reads (GET) retry up to 3 times with backoff on network errors, timeouts, 429 and 502–504.
  Writes are never retried automatically, so nothing gets created or charged twice.
- The last account and project list are saved per account (the key includes the Cognito sub) and
  shown at once on the next start. When Codaq can't be reached, a banner says the data is saved,
  not live. Log out deletes the saved copy, workspace choice and pins, so the next person on the
  same phone never sees them.
- An offline banner follows the OS's validated-internet signal.

## How it reuses the platform

- **`@codaq/core`** is imported from `../packages/core/dist`; `metro.config.js` sets this up. Its
  imports (Sucrase) resolve from this app's `node_modules`. The preview and publish builds use
  `buildApp` / `previewDocument`, the same code the web editor runs. Run `npm run core:build`
  after core changes.
- **Auth**: `amazon-cognito-identity-js` stores the session in the Keychain or Keystore
  through `expo-secure-store` (see `src/lib/secure-storage.ts`). The ID token goes in
  `Authorization: Bearer` and in the WebSocket `?token=`, the same as on the web.
- **Agent stream**: `src/lib/use-agent.ts` ports the web workspace's state machine. If the
  OS drops the socket mid-task, the app reconnects and polls `/generations` for the result,
  because the worker keeps posting to the old connection.
- **Not an npm workspace**: `mobile/` has its own `package-lock.json`, so the React Native
  dependency tree never touches the root lockfile or the main CI.
  `.github/workflows/mobile.yml` checks it on its own.

## Run it

```bash
npm ci && npm run build -w @codaq/core   # repo root, once (builds core dist)
cd mobile
npm ci
cp .env.example .env                     # fill in from the stack outputs
npx expo start                           # Expo Go or a dev build
```

Every native module the app uses ships in Expo Go. For store builds use EAS
(`npx eas-cli@latest build`). The bundle ids are `ai.codaq.app`.

## Build flags (EXPO_PUBLIC_*)

| Flag | Default | Effect |
|---|---|---|
| `EXPO_PUBLIC_PURCHASE_LINKS=1` | off | Shows "See plans / Manage plan" links to web billing. Keep it off for store builds unless the storefront allows it: Apple 3.1.1/3.1.3 allow external purchase links on the **US** storefront only, and elsewhere digital credits need In-App Purchase. Google Play requires Play Billing for digital goods unless you enroll in its US external-links or alternative-billing programs, which carry reporting duties and fees. While the flag is off, plan-limit messages have their "Upgrade…" sentences removed. |
| `EXPO_PUBLIC_DIAGNOSTICS=1` | off | Test builds only: adds `codaq://diagnostics` (on-device checks) and a "Simulate connection loss" control. |

`eas.json`: the `preview` profile builds an internal APK against **CodaqDev**. `production` has no
stage config yet; add it (and store credentials) before the first store build.

## Shipping changes to the phone app

Every change that affects something the app also shows (UI, copy, models, plans, chat) is made in
`mobile/` in the same piece of work, checked with `npx tsc --noEmit`, `npx expo lint` and
`npm test`, and shipped by OTA after the server is deployed:

- `CodaqDev` deployed → `node scripts/publish-update.mjs preview "<what changed>"` (the owner's phone
  runs `preview`).
- `production` channel: only with the owner's go-ahead. The script refuses it; publish with the
  `production` profile's settings from `eas.json` after `npm run release:check` passes and the
  update's runtime matches the latest production build.
- The Expo token comes from `EXPO_TOKEN` or AWS Secrets Manager `codaq/expo-token`. An update counts
  as published only when the command prints its update group id.
- OTA ships JavaScript and assets only. A new native module or an `app.json` plugin or permission
  change needs a new EAS build first; the script refuses mismatched runtimes.

## Local builds and OTA updates

- **Local release APK** (~1–5 min, no EAS queue): `npx expo prebuild --platform android --clean`
  then `cd android && ./gradlew assembleRelease`. It uses `.env`, takes its update channel from
  `CODAQ_PROFILE` (default `lab`, see `app.config.js`), and is **signed with the debug key**, so it
  is for testing only and can never go to Google Play.
- **OTA (EAS Update)**: `node scripts/publish-update.mjs <lab|preview> "what changed"`. It refuses
  to publish when the update's runtime (fingerprint) doesn't match the latest finished EAS build on
  that channel, because such an update reaches no phone. Every launch logs
  `[codaq] js=<embedded|update id> channel=… runtime=…`; support and the device tests read it. It takes the
  stage settings from that eas.json profile and ignores `.env`. It refuses `production`.
  `runtimeVersion` uses the `fingerprint` policy, so an update only reaches builds with the same
  native code. A change to native modules or the app config needs a new build. Installed apps
  download the update on launch and run it from the next cold start.
  Verified on real devices: the Pixel 8 and Redmi Note 13 switched from the embedded JS to the
  published update after one restart.

## Google Play readiness (Android)

`scripts/release-guard.mjs` runs before every EAS build (`eas-build-pre-install`) and with
`npm run release:check`. A `production` build stops if any of these is wrong:
- the config isn't the CodaqProd stack, or is a dev/lab/placeholder value;
- diagnostics are on;
- the build isn't an AAB on the `production` channel with auto-incremented version codes;
- the target SDK is below Play's minimum (API 36 since 31 Aug 2026).

Checked on the release build: target SDK 36; 25/25 native libraries 16 KB page-aligned. The
permissions are INTERNET, ACCESS_NETWORK_STATE and VIBRATE; `blockedPermissions` drops
overlay/storage/biometric. `allowBackup=false`, so tokens and the Keychain-backed session aren't
copied to backups.

Before the first Play upload (not code):
- **Signing**: let EAS create the upload keystore, and enrol in Play App Signing. Keep the upload
  key in EAS; losing it means a key reset with Google.
- **Play Console**: privacy policy URL, Data safety form (email and account data; AI prompts and
  project code sent to the backend), an account deletion URL (Play requires a web link as well
  as the in-app option), and a content rating.
- **Payments**: keep `EXPO_PUBLIC_PURCHASE_LINKS` off unless enrolled in Play's US external-links
  programme, or add Play Billing.
- `EXPO_PUBLIC_SITE_URL` for production is the CloudFront URL, because getcodaq.com didn't
  resolve when checked. Switch it once the domain is live.

## Task status after backgrounding or network loss

The worker posts events only to the WebSocket connection that started the task. A watchdog
(`use-agent.ts`) notices when that connection closes or goes quiet for 45s, then checks the saved
state: the task's generation record, and `activeGenerations` on `GET /me` (added for this). It
ends the task when the result lands, reports "ended without saving changes" when the account has
no running task, and stops at the worker timeout. `task-status.ts` holds that decision and has unit
tests (`npm test`).

## Real-device tests (AWS Device Farm)

```bash
cd android && ./gradlew assembleRelease     # with a .env that sets EXPO_PUBLIC_DIAGNOSTICS=1 and the CodaqLab values
cd ../../services/api
DF_DEVICES=<device ARNs> DF_LIVE_DEVICES="Pixel 8" npx tsx ../../mobile/devicefarm/orchestrate.ts <apk>
```

This takes the shared test-account lock and creates a throwaway CodaqLab account with $5 of test
credit. Each device then runs the diagnostics, signs in, starts a build, drops the socket, sends
the app to the background, and requires the result to appear. A second request is backgrounded
for 60s. The account is deleted at the end. Screenshots, video and logs are saved in
`.verify/devicefarm/`.

## Checks

```bash
npm run typecheck && npm run lint
npm run verify:core     # Metro-bundles scripts/core-smoke.ts, checks resolution, runs it in Node,
                        # compiles it with React Native's hermesc
HERMES_BIN=/path/to/hermes npm run verify:core   # also runs the bytecode in Hermes
npm run export          # production bundles for iOS and Android
```

To get a Hermes CLI that matches the app, build the tag in
`node_modules/react-native/sdks/.hermesv1version` from
[facebook/hermes](https://github.com/facebook/hermes) with
`cmake -G Ninja -DCMAKE_BUILD_TYPE=Release && ninja hermes`, which takes about 4 minutes on
8 cores. The public 0.13 CLI release can't run the bundle because it doesn't support classes.
