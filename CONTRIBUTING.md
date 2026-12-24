# Contributing

## Branches

- `feat/platform-foundation` is the release branch. Production is deployed only from it.
- Work on a feature branch (for example `feat/<topic>` or `fix/<topic>`) and open a pull request
  into `feat/platform-foundation`.
- Before you push, bring your branch up to date: `git fetch` and then rebase onto or merge
  `origin/feat/platform-foundation`. Push soon after you commit.
- Never force-push.
- Keep changes scoped to your area. Don't reformat or reorganize files you aren't changing.
- After changing dependencies, run `npm install` at the root and commit `package-lock.json` in the
  same commit. CI runs `npm ci` and fails on an out-of-date lockfile.

## Commits

- Subject: a short, imperative summary ("Add retry to phase queue", not "Added…" or "Fixes").
- Body: explain why the change is needed and anything a reviewer can't see from the diff.

## Checks before a pull request

Run the same checks as CI (`.github/workflows/ci.yml`):

```bash
npm ci
npm run build -w @codaq/core
npm run typecheck
npm run lint
npm test

cd infra
npm run prebuild
npx cdk synth --all >/dev/null
node scripts/check-stack-sizes.mjs cdk.out
```

The last step fails if any stack has more than 450 resources (CloudFormation's hard limit is
500). Put new resources in a nested stack, and add customer API routes through
`infra/lib/constructs/api-routes.ts` (`routes.route(...)`, `routes.lambda(...)`).

Changes under `mobile/` have their own checks; see [mobile/README.md](mobile/README.md#checks).

## Capability flags

New features ship off by default behind a flag in the `capabilities` field of
`infra/config/stages.ts`.

1. Add the flag to `Capabilities` and leave it off in `OFF`. The lab stage uses `ALL`, so it is on
   there.
2. Verify the feature on `CodaqLab`.
3. Turn it on for dev, then prod, in `stages.ts`. Production needs the owner's approval.

A half-finished feature must never break a dev build or change behaviour on a stage where its flag
is off.

## Stages and deploys

| Stack | How to deploy | Notes |
|---|---|---|
| `CodaqLab` | `cd infra && npm run prebuild && npx cdk deploy CodaqLab -c lab=true` | Isolated stage for feature work and live tests. Resources are named `codaq-lab-*`. Without `-c lab=true` it isn't synthesized. |
| `CodaqDev` | `npm run deploy:dev -w @codaq/infra` | Shared integration stage. |
| `CodaqProd` | `npm run deploy:prod -w @codaq/infra` | Only with the owner's approval. |

Production rules:

- `CodaqProd` exists only with `-c prod=true`, which `deploy:prod` sets.
- `infra/bin/app.ts` refuses the deploy unless HEAD is on `origin/feat/platform-foundation` and
  the working tree has no uncommitted changes. Merge first, then deploy.
- Review the IAM and security change summary before you approve it.
- Optional overrides go after `--`, for example
  `npm run deploy:prod -w @codaq/infra -- -c alertEmails=ops@codaq.com -c consoleOrigins=https://console.codaq.com`.
  Pass `consoleOrigins` when the console is hosted outside the stack (see
  [Operations](docs/OPERATIONS.md#hosting-the-console-somewhere-else)).

Don't use `-c` overrides to change another person's stage settings, such as spend caps.

## Live tests

Live suites in `services/api/eval/` and `services/api/e2e/` run against a deployed stack and cost
real AI usage. CI doesn't run them.

```bash
cd services/api
STACK=CodaqLab npm run eval
STACK=CodaqDev npm run e2e
```

- Run new capability tests on `CodaqLab`.
- Only one live suite runs per stage at a time. Every suite takes the shared test lock
  (`services/api/eval/test-lock.ts`) and waits if another holds it. Don't bypass it.
- Results go to `services/api/eval/results/`, which is ignored by git. Don't commit them.
- Delete test resources you create by hand (clusters, guardrails, sandboxes) in the same session.

## Mobile OTA updates

When a change affects something the mobile app shows, update `mobile/` in the same piece of work.
After the server change is deployed, publish the JavaScript update:

```bash
cd mobile
node scripts/publish-update.mjs preview "what changed"
```

- The script refuses to publish when the update's runtime doesn't match the latest build on that
  channel. Native changes need a new EAS build first.
- The script refuses the `production` channel. A production update needs the owner's approval, a
  passing `npm run release:check`, and a runtime that matches the latest production build.

Details: [mobile/README.md](mobile/README.md#shipping-changes-to-the-phone-app).
