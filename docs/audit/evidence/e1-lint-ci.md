# E1 — lint fixes + CI

## Lint: 10 → 0
`npm run lint` now exits 0 (was 10 errors: 9 console, 1 web; rules `react-hooks/refs`, `react-hooks/set-state-in-effect`, `react-hooks/purity`).

Real fixes:
- `apps/console/src/components/ui.tsx` — `useLoad`/`usePaged` now write the loader ref in an effect instead of during render (`react-hooks/refs`).
- `apps/console/src/app/(staff)/credits/page.tsx` — the date-input `min` is memoized instead of recomputed in render.

Justified inline suppressions (intentional load-on-mount / reset-on-change / clock reads), each with a reason comment: `ui.tsx` (mount loads, dialog reset), `billing`, `settings`, `shell`, `credits` (clock), `apps/web/.../support`.

## CI: `.github/workflows/ci.yml`
On every push/PR: `npm ci` (catches lockfile drift), build `@codaq/core`, `typecheck`, `lint`, `npm test` (unit), and `cdk synth --all` (both stacks). Live suites (`eval/`, `e2e/`) are excluded — they need deployed stacks + AWS credentials.

Verified by running the exact pipeline locally:
```
npm ci                     ok (lockfile in sync)
npm run build -w @codaq/core  ok
npm run typecheck          0 errors
npm run lint               0 errors
npm test                   core 172 + api 104 passed
cd infra && npm run prebuild && npx cdk synth --all   exit 0 (CodaqDev + CodaqProd)
```
The workflow is registered on GitHub (`CI`, active). Hosted runs currently report `startup_failure` with event "(Unknown event)" and no jobs — this sandbox's GitHub mirror doesn't provision Actions runners. On real GitHub infrastructure (Actions enabled) the workflow will execute the steps proven above.
