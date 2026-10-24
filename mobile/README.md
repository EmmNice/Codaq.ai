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

These stay on the web: the code editor, billing checkout, workspaces and teams, support,
integrations, deploy targets, import and onboarding.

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
