# Operations

Replace `<stage>` with `dev` or `prod` and `<Stack>` with `CodaqDev` or `CodaqProd`.
Read stack outputs with:

```bash
aws cloudformation describe-stacks --stack-name <Stack> --query 'Stacks[0].Outputs' --output table
```

## Deploying

```bash
cd infra
npm run deploy:dev
npm run deploy:prod            # review the IAM / security change summary before approving
```

Override per-environment settings without editing code:

```bash
npx cdk deploy CodaqProd -c alertEmail=ops@codaq.com -c consoleOrigins=https://console.codaq.com
```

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
   `npm run build -w @codaq/console` → upload `apps/console/out/` to any static host.
2. Add the new URL to `consoleOrigins` in `infra/config/stages.ts` (or `-c consoleOrigins=…`) and redeploy so CORS allows it.
3. Set these response headers at the new host: `Content-Security-Policy` (copy from
   `infra/lib/codaq-stack.ts`), `X-Frame-Options: DENY`, `Strict-Transport-Security`.
4. Optionally set `hostConsole: false` for that stage to stop deploying the bundled copy.

## Secrets

Everything lives in Secrets Manager `codaq-<stage>-app` (JSON). `signupHmacKey` is generated
automatically. Add the others when you have them:

```bash
aws secretsmanager get-secret-value --secret-id codaq-<stage>-app --query SecretString --output text > /tmp/s.json
# edit /tmp/s.json → add "stripeSecretKey" and "stripeWebhookSecret"
aws secretsmanager put-secret-value --secret-id codaq-<stage>-app --secret-string file:///tmp/s.json && rm /tmp/s.json
```

Lambdas cache the secret for up to 5 minutes.

## Stripe

1. Add `stripeSecretKey` (start with a test key) to the secret.
2. In Stripe → Developers → Webhooks, add the `StripeWebhookUrl` output with events
   `invoice.paid` and `customer.subscription.deleted`.
3. Add the signing secret as `stripeWebhookSecret`.

Until a key is set, the billing page shows "Paid plans are launching soon" and checkout is disabled.

## Bedrock models

Claude models require the Anthropic use-case form (Bedrock console → Model catalog → any Claude
model). Until it's approved, "Auto" falls back to Amazon Nova Pro and the e2e tests still pass.
Rates in `packages/core/src/models.ts` must match the inference endpoint (`us.` = regional
pricing). After changing a rate, run `npm test`.

## Spend safety

- Daily raw AI spend caps: `globalDailyRawCapUsd` / `freeDailyRawCapUsd` in `infra/config/stages.ts`.
  When reached, generation pauses until 00:00 UTC; the Console overview shows the live status.
- CloudWatch alarms (worker errors/throttles, API errors) notify `alertEmail`.
- Set an AWS Budget in the Billing console for the whole account as a final backstop.

## Incident playbook

| Symptom | Check |
|---------|-------|
| Users stuck "Generating" | Worker logs `/aws/lambda/codaq-<stage>-worker`; reservations are settled by the sweeper within 30 min |
| "Codaq is at capacity" | Daily cap reached — Console → Overview → Spend safeguards |
| Wrong charges | Console → user → Credit ledger shows tokens and raw cost for every generation |
| Abuse | Console → FraudShield; suspend/ban from the user page (all actions are audited) |
