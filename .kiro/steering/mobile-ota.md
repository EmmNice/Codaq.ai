---
inclusion: always
---

# Every change also ships to the mobile app

The owner wants each update to reach the phone app, not only the web.

- When a change affects something the mobile app also shows (UI, copy, models, plans, chat), make the matching change in `mobile/` in the same piece of work, then run `npx tsc --noEmit`, `npx expo lint` and `npm test` in `mobile/`.
- After deploying, publish an OTA update to every channel the deployed stage serves: `CodaqDev` → `node scripts/publish-update.mjs preview "<what changed>"` (the owner's phone runs `preview`). Production (`production` channel) still needs the owner's explicit go-ahead.
- The Expo token comes from `EXPO_TOKEN` or AWS Secrets Manager `codaq/expo-token`. If neither exists, say so plainly; never report an update as published unless the command printed the update group id.
- OTA ships JavaScript and assets only. A new native module or an `app.json` plugin/permission change needs a new EAS build first; the publish script refuses mismatched runtimes.
