# C2 — published-app isolation (CodaqDev, live)

Server-side build + validation and opaque-origin isolation, deployed to `CodaqDev` and verified live.

## Automated test
`services/api/src/http/publish-build.test.ts` (4): builds a clean app; refuses no-web-entry, a failed build, and a HIGH security finding. Runs in `npm test`.

## Live test — `services/api/eval/publish-isolation.ts`
Two apps published via the API (files written directly, no AI usage); a real headless Chromium with web security **on** (`--disable-web-security` filtered out of the launch args).

```
PASS  app A published (server-side build): 200
PASS  app B published (server-side build): 200
PASS  CSP sandbox (opaque origin, no allow-same-origin): "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
PASS  HSTS present: "max-age=63072000; includeSubDomains; preload"
PASS  X-Content-Type-Options nosniff: "nosniff"
PASS  X-Frame-Options DENY: "DENY"
PASS  tampered publish still returns 200 (server rebuilds): 200
PASS  served HTML is the server build, not the client's tampered HTML: {"hasTamper":false,"hasRuntime":true}
PASS  a project that doesn't build is refused: {"status":400,"code":"BUILD_FAILED"}
PASS  app A runs on an opaque origin (origin === null): "null"
PASS  app A cannot read app B's response (cross-origin fetch blocked): "blocked:TypeError"
PASS  app B cannot read a localStorage key app A wrote (storage not shared): null
ALL CHECKS PASSED
```

The last three are the exact vulnerability from the audit (shared origin → one app reads another's storage), now closed: each app document is an opaque origin, so cross-app `fetch` and `localStorage` reads fail.

## Not covered live
Staff takedown → 404 within 2 minutes: the CDN invalidation code and `cloudfront:CreateInvalidation` permission are deployed and present in the synth, but exercising it needs a staff MFA login (the e2e staff flow), which this test doesn't drive. Verified by code + IAM + synth, not a live run.
