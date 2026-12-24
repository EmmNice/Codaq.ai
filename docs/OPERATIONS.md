# Operations

Replace `<stage>` with `dev`, `prod` or `lab` and `<Stack>` with `CodaqDev`, `CodaqProd` or `CodaqLab`.
Read stack outputs with:

```bash
aws cloudformation describe-stacks --stack-name <Stack> --query 'Stacks[0].Outputs' --output table
```

## Deploying

```bash
npm run deploy:dev -w @codaq/infra
npm run deploy:prod -w @codaq/infra    # review the IAM and security change summary before approving
```

`deploy:prod` runs only from `feat/platform-foundation` with a clean working tree, and only with
the owner's approval (see [CONTRIBUTING.md](../CONTRIBUTING.md#stages-and-deploys)). The lab stage
is deployed with `cd infra && npm run prebuild && npx cdk deploy CodaqLab -c lab=true`
(`prebuild` builds the apps and packages the stack deploys).

Override per-stage settings without editing code by passing CDK context after `--`:

```bash
npm run deploy:prod -w @codaq/infra -- -c alertEmails=ops@codaq.com -c consoleOrigins=https://console.codaq.com
```

The full list of overrides is in `resolveStage` in `infra/config/stages.ts`.

## Staff console sections

All sections read live data through the Admin API (`services/api/src/admin/`). Routes are
declared once in `admin/routes.ts`; the Lambda and API Gateway both read that list.

| Section | Data source | Changes allowed (role, always with a written reason, all audited) |
|---|---|---|
| Overview | STATS counters (daily + all-time), CloudWatch alarms, spend caps, active runs, open alerts | none |
| Users | Profiles (GSI2 `USERS`), ledger, projects, runs, connected clouds | suspend/reactivate (SUPPORT), credits ±$50 (SUPPORT) / ±$1,000 (ADMIN), ban, plan (ADMIN) |
| AI operations | Per-model counters written by the worker, eval runs (`EVAL#<stage>`) | enable/disable models in Settings |
| Agent monitoring | Generations (GSI2 `GEN#<day>`), Lambda logs | none (logs need SUPPORT) |
| Runtime & previews | Runs (GSI1 `RUN#ACTIVE`, GSI2 `RUNS`), runner logs | stop a run (SUPPORT) |
| Projects & deployments | Projects (GSI2 `PROJECTS`), deploy attempts (GSI2 `DEPLOYS`), `PUBLISHED` pointers | take a published app offline (ADMIN) |
| Billing & credits | Plans, revenue counters (Bachs payments), ledger (GSI1 `LEDGER`), customer balances | none |
| FraudShield & security | Fraud alerts, blocked IPs, scan counters | resolve alerts (SUPPORT), block/unblock IPs (ADMIN) |
| Audit log | `AUDIT#<day>`, GSI1 `ACTOR#<actor>` | none (ADMIN only) |
| Platform settings | `CONFIG/PLATFORM` item, Bedrock access, Bachs/SNS/WAF status, Connect Bachs (super/technical admin), staff pool | feature switches, models, lower spend caps, maintenance message (ADMIN) |

Settings take effect on every Lambda within about 15 seconds. Staff with cap access can lower the
daily spend caps in the console. Owners and admins can raise them, but only up to the ceilings
deployed in `infra/config/stages.ts` (`globalDailyRawCapCeilingUsd`, `freeDailyRawCapCeilingUsd`).
If the settings item can't be read, the platform falls back to the defaults (everything on).

After deploying the console expansion to a stage that already has data, run once:

```bash
cd services/api && TABLE=codaq-<stage>-main npx tsx scripts/backfill-admin-indexes.ts
```

**Staff and customer accounts are separate.** They live in different user pools, so one email can
have both, with different IDs and passwords. Staff can't change the customer account registered to
their own email: the API returns `OWN_CUSTOMER_ACCOUNT`, and another staff member must do it.

## Staff accounts (Console)

Staff are invited, never self-registered. They set a new password and enroll an authenticator app
at first sign-in.

```bash
POOL=<StaffPoolId output>
aws cognito-idp admin-create-user --user-pool-id $POOL --username jane@codaq.com \
  --user-attributes Name=email,Value=jane@codaq.com Name=email_verified,Value=true
aws cognito-idp admin-add-user-to-group --user-pool-id $POOL --username jane@codaq.com --group-name SUPPORT
```

Roles: `VIEWER` (read-only), `SUPPORT` (suspend/reactivate, ±$50 credit, resolve fraud alerts),
`ADMIN` (everything, including bans, plan overrides, ±$1,000 credit and the audit log).

Remove access: `aws cognito-idp admin-disable-user --user-pool-id $POOL --username jane@codaq.com`.

## Hosting the console somewhere else

The console is a static site that only talks to the Admin API.

1. Build it with the `NEXT_PUBLIC_*` values from `apps/console/.env.example`:
   `npm run build -w @codaq/console`, then upload `apps/console/out/` to any static host.
2. Add the new URL to `consoleOrigins` in `infra/config/stages.ts` (or `-c consoleOrigins=…`) and redeploy so CORS allows it.
3. Set these response headers at the new host: `Content-Security-Policy` (copy from
   `infra/lib/codaq-stack.ts`), `X-Frame-Options: DENY`, `Strict-Transport-Security`.
4. Optionally set `hostConsole: false` for that stage to stop deploying the bundled copy.

## Secrets

Everything lives in Secrets Manager `codaq-<stage>-app` (JSON). `signupHmacKey` is generated
automatically. Add the others when you have them:

```bash
aws secretsmanager get-secret-value --secret-id codaq-<stage>-app --query SecretString --output text > /tmp/s.json
# edit /tmp/s.json and add the keys you need (for example "githubClientId")
aws secretsmanager put-secret-value --secret-id codaq-<stage>-app --secret-string file:///tmp/s.json && rm /tmp/s.json
```

Lambdas cache the secret for up to 5 minutes.

## Bachs (payments)

In the staff console, open Settings → Integrations → **Bachs payments** and paste the secret key.
Only super admins and technical admins can do this. Production accepts only `sk_live_…` keys, and
every change emails the ops alert topic. The API checks the key with Bachs, stores it as
`bachsSecretKey`, registers `<HttpApiUrl>/billing/webhook` (or rotates its secret) and stores
`bachsWebhookSecret`. The key is never returned or logged; the audit log keeps its last 4
characters.

From a terminal instead: put `bachsSecretKey` in the secret (above), then
`STACK=CodaqProd npx tsx services/api/scripts/bachs-webhook.ts`.

Until a key is set, the webhook answers 503 `PAYMENTS_NOT_CONFIGURED` and checkout is disabled.

## Bedrock models

Claude models require the Anthropic use-case form (Bedrock console, Model catalog, any Claude
model). Until it's approved, "Auto" falls back to Amazon Nova Pro and the e2e tests still pass.

Production calls Bedrock from `us-east-1`. Dev and lab call it from `us-east-2` (`bedrockRegion` in
`infra/config/stages.ts`), so test traffic has its own daily token limit and can't use up
production's. Model access must be enabled in both Regions.
Rates in `packages/core/src/models.ts` must match the inference endpoint (`us.` = regional
pricing). After changing a rate, run `npm test`.

## Spend safety

- Daily raw AI spend caps: `globalDailyRawCapUsd` / `freeDailyRawCapUsd` in `infra/config/stages.ts`.
  When reached, generation pauses until 00:00 UTC; the Console overview shows the live status.
- CloudWatch alarms (worker errors and throttles, API errors, billing, support and scheduled jobs) notify `alertEmails`.
  The lab stage has no alarms.
- Set an AWS Budget in the Billing console for the whole account as a final backstop.

## Incident playbook

| Symptom | Check |
|---------|-------|
| Users stuck "Generating" | Worker logs `/aws/lambda/codaq-<stage>-worker`. The sweeper settles stuck reservations within 30 minutes |
| "Codaq is at capacity" | Daily cap reached: Console → Overview → Spend safeguards |
| Wrong charges | Console → user → Credit ledger shows tokens and raw cost for every generation |
| Abuse | Console → FraudShield; suspend/ban from the user page (all actions are audited) |
