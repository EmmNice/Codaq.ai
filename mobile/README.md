# Codaq mobile (iOS and Android)

Expo SDK 58 · React Native 0.88 · TypeScript · Expo Router. It uses the same backend as
`apps/web`: Cognito sign-in, the platform HTTP API and the generation WebSocket.

The app covers the core build-with-AI loop and nothing else:

| Screen | What it does |
|---|---|
| Sign in / Create account / Reset password | Cognito SRP sign-in with optional TOTP. Sign-up goes through `POST /auth/signup` (FraudShield) and is confirmed with the 6-digit email code. |
| Home (`src/app/index.tsx`) | Prompt box, model picker and your projects. **Build** creates the project and starts the agent. Pull to refresh; long-press a project to delete it. |
| Project (`src/app/project/[id].tsx`) | **Chat**: history, the live plan and files being written, stop, steering messages, permission requests and questions. **Preview**: the app running in a WebView. **Publish / Update / Open**. |
| Account | Plan and balance, a link to billing on the web, sign out, delete account. |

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
