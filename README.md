# Codaq

Codaq is an AI app builder. A user describes an app, the agent writes it with a live preview, and
the user publishes it in one click. Everything runs on AWS: a web app, an Expo mobile app, a staff
console, API Lambdas, and the CDK app that deploys them.

## Repository layout

```
apps/
  web/        Customer site: landing page, sign-up, dashboard, workspace (Next.js static export)
  console/    Staff console: users, finances, FraudShield, audit log (static site, host anywhere)
mobile/       iOS and Android app (Expo). Own lockfile, not an npm workspace. See mobile/README.md
packages/
  core/       Shared business rules: money, billing, plans, models, routing, fraud rules, security scan
  kits/       Versioned modules and starter templates the agent adds to customer apps
  ui/         Shared brand components and Tailwind design tokens
services/
  api/        All Lambda handlers (platform API, WebSocket generation, Admin API, jobs), live tests
infra/        AWS CDK app: one stack per stage (CodaqDev, CodaqProd, opt-in CodaqLab)
docs/         Architecture, operations and team guides; feature specs in docs/specs/
```

## Prerequisites

- Node.js 22 or later, npm 10 or later
- AWS credentials for the target account (`aws sts get-caller-identity` works)
- Bedrock model access in `us-east-1` (production) and `us-east-2` (dev and lab). See
  [Operations: Bedrock models](docs/OPERATIONS.md#bedrock-models).

## Common tasks

Run from the repo root unless noted.

```bash
npm ci                            # install (CI uses the same command)
npm run build -w @codaq/core      # build core first: other packages typecheck against its dist

npm run typecheck
npm run lint
npm test                          # unit tests for every workspace

npm run dev -w @codaq/web         # customer site on http://localhost:3000 (needs apps/web/.env.local)
npm run dev -w @codaq/console     # staff console on http://localhost:3001 (needs apps/console/.env.local)

npm run deploy:dev -w @codaq/infra    # build everything and deploy CodaqDev
npm run deploy:prod -w @codaq/infra   # production: release branch only, with the owner's approval

cd services/api && npm run e2e    # live end-to-end tests against CodaqDev (set STACK for another stage)
```

To run the apps locally, copy `apps/web/.env.example` and `apps/console/.env.example` to
`.env.local` and fill in the values from the stack outputs:

```bash
aws cloudformation describe-stacks --stack-name CodaqDev --query 'Stacks[0].Outputs'
```

## Where things are configured

| What | Where |
|------|-------|
| Budgets, daily AI spend caps, allowed origins, support email, WAF, capability flags, Bedrock Region | `infra/config/stages.ts` |
| Plans and prices | `packages/core/src/plans.ts` |
| AI models, rates, output limits | `packages/core/src/models.ts` |
| Fraud thresholds | `packages/core/src/fraud.ts` (`FRAUD_LIMITS`) |
| Secrets (Bachs, signing key) | AWS Secrets Manager `codaq-<stage>-app`, never in the repo |

## Further reading

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the system fits together. Start here.
- [docs/OPERATIONS.md](docs/OPERATIONS.md): deploys, staff accounts, secrets, payments, incidents.
- [CONTRIBUTING.md](CONTRIBUTING.md): branches, checks, capability flags, stages and live tests.
- [docs/COORDINATION.md](docs/COORDINATION.md): rules for working in parallel on shared stacks.
- [docs/AGENT_QUALITY.md](docs/AGENT_QUALITY.md): how agent quality is measured.
- [docs/security/](docs/security/): security and abuse prevention.
- [mobile/README.md](mobile/README.md): the mobile app, builds and OTA updates.
