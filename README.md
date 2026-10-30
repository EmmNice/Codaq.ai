# Codaq

Codaq is an AI app builder: a user describes an app, the agent writes it with a live preview,
and the user publishes it with one click. It runs entirely on AWS.

## Repository layout

```
apps/
  web/        Customer site: landing page, sign-up, dashboard, workspace (Next.js static export)
  console/    Staff console: users, finances, FraudShield, audit log (separate app, host anywhere)
mobile/       iOS and Android app (Expo, own lockfile, not an npm workspace) — see mobile/README.md
packages/
  core/       Shared business rules: money, billing math, plans, models, routing, fraud rules, security scan
  ui/         Shared brand components and the Tailwind design tokens
services/
  api/        All Lambda handlers (platform API, WebSocket generation, Admin API, jobs)
infra/        AWS CDK app that deploys everything (one stack per environment)
docs/         Architecture and operations guides; feature specs in docs/specs/
```

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) first, then [docs/OPERATIONS.md](docs/OPERATIONS.md).

## Prerequisites

- Node.js 22+, npm 10+
- AWS credentials for the target account (`aws sts get-caller-identity` works)
- Bedrock model access in `us-east-1` (see Operations → "Bedrock models")

## Common tasks

```bash
npm install                       # once, from the repo root

npm test                          # unit tests for every package
npm run typecheck
npm run lint

npm run dev -w @codaq/web         # customer site on http://localhost:3000 (needs apps/web/.env.local)
npm run dev -w @codaq/console     # staff console on http://localhost:3001 (needs apps/console/.env.local)

cd infra
npm run deploy:dev                # builds everything and deploys the dev stack
npm run deploy:prod               # same for production (asks for approval of IAM changes)

cd services/api
npm run e2e                       # live end-to-end tests against the deployed dev stack (~$0.01 of AI usage)
```

Copy `apps/web/.env.example` / `apps/console/.env.example` to `.env.local` and fill in the values
from the stack outputs (`aws cloudformation describe-stacks --stack-name CodaqDev --query 'Stacks[0].Outputs'`).

## Where things are configured

| What | Where |
|------|-------|
| Budgets, daily AI spend caps, allowed origins, support email, WAF on/off | `infra/config/stages.ts` |
| Plans and prices | `packages/core/src/plans.ts` |
| AI models, rates, output limits | `packages/core/src/models.ts` |
| Fraud thresholds | `packages/core/src/fraud.ts` (`FRAUD_LIMITS`) |
| Secrets (Bachs, signing key) | AWS Secrets Manager `codaq-<stage>-app` — never in the repo |
