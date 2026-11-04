# Security and abuse prevention

Codaq's abuse protection works in two layers:

1. **Deterministic, server-side enforcement.** This does all the enforcing and keeps working when AI is off or down.
2. **Optional AI-assisted analysis.** It is budgeted, only advises, and runs on ambiguous cases only.

The protection is built for proportionate responses. It slows down and challenges suspicious activity before it restricts anything, so it doesn't block or limit real customers. Any account-level restriction is temporary and goes to a human for review. Nothing bans an account automatically.

## Architecture

```
signal(kind, account | IP)  ─► event log (TTL) ─► decaying risk score per subject ─► decide()
   sign-up, sign-in, prompts, AUP,                                                    │
   generated code, payments, probing                                                  ▼
                                    allow · monitor · challenge · throttle · block_action · restrict
                                                                                      │
                     optional AI assessment (sweeper, budgeted) ──► may raise ONE step, max "throttle",
                                                                    and open a review case; never restricts
```

| Piece | Where |
|---|---|
| Policy: every threshold, weight, limit, allowlist and budget, validated and clamped | `packages/core/src/security-policy.ts`, stored as DynamoDB item `CONFIG/SECURITY`, edited in Console → Security → Policy |
| Risk engine (pure, unit-tested) | `packages/core/src/risk.ts` |
| Acceptable-use screen, malicious-code scan, prompt-injection detection | `packages/core/src/abuse.ts` |
| Proof-of-work sign-up challenge (client and server) | `packages/core/src/pow.ts`, `services/api/src/lib/challenge.ts` |
| Signals, risk state, restrictions, alerts, AI queue | `services/api/src/lib/security.ts` |
| AI analyst | `services/api/src/lib/security-ai.ts`, run every 10 minutes by `jobs/sweeper.ts` |
| Staff API | `services/api/src/admin/security.ts` (`/v1/security/*`) |
| Console | `apps/console/src/app/(staff)/security/page.tsx`, `components/security-risk.tsx` |

### Guarantees (enforced in code and covered by tests)

- AI can never restrict or ban an account, lower a deterministic outcome, lift a limit, grant credit, or change permissions or billing. It can raise the outcome by at most one step, up to a temporary throttle. A "restrict" recommendation only opens a human review case. See `risk.ts` `decide()` step 3 and `security-ai.ts` `applyAssessment`.
- No single signal can throttle an account on its own. An automatic restriction needs all of the following:
  - a score at or above the restrict threshold,
  - evidence from at least 2 different signal kinds,
  - at least one strong signal.

  The restriction lasts 72 hours by default and always opens a review case.
- Automatic actions never override a staff decision and never downgrade an existing restriction. The checks are conditional writes, verified against real DynamoDB by `eval/security-ddb.ts`.
- Restricted accounts can still:
  - sign in,
  - view and export their work,
  - delete their own projects, keys, integrations or the whole account,
  - cancel their subscription or remove their card,
  - stop running tasks,
  - contact support and appeal.
- Shared IPs are normal. Nothing blocks an IP automatically. Many sign-ups from one network trigger a proof-of-work check, and a network only has to wait above 30 attempts an hour (default). Staff can still block IPs manually.
- Allowlisted accounts, networks and email domains are never challenged or restricted automatically. Their events are still logged.
- Monitor mode (`mode: "monitor"`) records what would have happened (`shadowOutcome`) and enforces only the baseline controls: limits, ceilings and payment checks. Use it for a safe rollout.

## Coverage

| Area | Protection |
|---|---|
| Fake sign-ups | <ul><li>Disposable emails refused</li><li>One free credit per canonical inbox (existing)</li><li>Per-IP, per-/24 (or /64) and platform-wide attempt counters</li><li>Hidden honeypot field</li><li>Scripted-client and look-alike-email signals</li><li>Proof-of-work challenge (HTTP `428 CHALLENGE_REQUIRED`) that gets harder as evidence grows (14 to 18 bits, about 1 s on a phone at 14)</li><li>Each challenge is single-use</li><li>Optional Cloudflare Turnstile CAPTCHA on top, only for sign-ups that clearly look automated (hidden field filled, high risk score, or 3+ warning signs), in web and mobile. Off until keys are added (see Configuration). A Cloudflare outage never blocks sign-ups.</li></ul> |
| Sign-in | <ul><li>Cognito PreAuthentication: limit of 30 attempts per account per hour</li><li>Platform-wide failed sign-ins in 10 minutes trigger a credential-stuffing alert</li><li>Password-reset emails: 5 per account per hour</li><li>Cognito lockout and WAF on the pool still apply (the WAF also has an IPv6 set now)</li><li>Cognito threat protection (prod `enforce`, dev `audit`): passwords known from data breaches can't be chosen at sign-up or on a change; a risky sign-in (unusual IP, device or location, scored per IP by Cognito) asks for the MFA code when the customer has MFA, otherwise it's allowed and recorded. Nobody is locked out by it</li></ul> |
| AuthN / AuthZ / tenant isolation | <ul><li>`liveCaller` checks the account on every request: suspended, under review or restricted accounts are read-only</li><li>Cross-tenant probing (many 404/403 on resource paths in an hour) raises a strong signal</li><li>Existing isolation tests: `eval/tenant-isolation.ts`</li></ul> |
| AI / compute cost | <ul><li>Per-account daily safety ceiling in the ledger transaction (customer USD, counting settled and in-flight spend): FREE $6, PAYG $150, PRO $75, SCALE $250, TEAM $750. In-app warning at 80%</li><li>Platform daily raw caps enforced atomically and in-flight aware, rolled back on failure</li><li>Emergency stop and "pause Free AI" switches</li><li>Prompt-rate throttle instead of the old indefinite suspension</li><li>Fix-loop breaker (existing)</li></ul> |
| Malicious use | <ul><li>Acceptable-use screen on every prompt: phishing, credential theft, malware, ransomware, cryptojacking, DDoS, carding, spam/fake accounts, CSAM. Defensive and educational requests are allowed; borderline requests run with a weak signal</li><li>The Bedrock Guardrail now also screens fix-jobs (only the customer's own text)</li><li>Publish and deploy are blocked when the generated code contains a miner, credential exfiltration to chat webhooks, a reverse shell, or obfuscated eval</li><li>Agent prompt: tool/file/web content is data, not instructions</li></ul> |
| Payments | <ul><li>Amount and currency checks (existing)</li><li>Renewals must use a Codaq-issued reference</li><li>Bachs webhooks are signed (`X-Bachs-Signature-V2`, HMAC-SHA256, 5-minute tolerance), processed once per event id, and every amount is re-read from the Bachs API rather than taken from the webhook body</li><li>Bachs `dispute.*` and `refund.*` events are audited; a dispute (`dispute.created`) holds the rest of the credit that payment bought, opens a review case and sends a high-severity alert; staff give the credit back from Users if the dispute is won</li><li>A paid refund (`refund.paid`, from the console or the Bachs dashboard) takes back the refunded share of the credit that payment bought, once per refund, never below a zero balance. Credit already used is recorded as a shortfall and sent to staff for review</li><li>Checkout velocity: 10 per account per hour</li></ul> |
| Sandboxing | <ul><li>Isolated Fargate tasks, no AWS role, egress only through the allowlisting proxy (existing)</li><li>**Console runs:** the customer's code runs as an unprivileged user (uid 1000) on a read-only root filesystem with every capability dropped; only `/tmp`, `/app` and its home directory are writable</li><li>**Agent workspaces:** every agent command runs as uid 1000 and can't change system files, read the daemon's token, or signal the daemon. Only the daemon (root, with just SETUID/SETGID/KILL) installs Python or Go, using a fixed environment the project can't influence. Setuid binaries are stripped at start</li><li>The proxy no longer allows all of `*.amazonaws.com`, which let code send data to any attacker-owned S3 bucket or API Gateway; only Codaq's own API is added. Cloud-wide domains can't be allowlisted even by configuration</li><li>VPC endpoint policies: S3 only Codaq's projects bucket and the ECR layer bucket; ECR, CloudWatch Logs and DynamoDB only this account's identities. Code can't use an attacker's own AWS keys through them</li></ul> |
| Monitoring and alerts | <ul><li>`SECURITY_EVENT` / `SECURITY_ALERT` JSON log lines</li><li>Embedded metric `Codaq/<stage> SecurityAlertsHigh` with alarm `SecurityHighAlerts` (3 or more in 5 minutes)</li><li>Staff email via the alerts SNS topic, deduplicated per (kind, subject) for 60 minutes</li><li>Burst alert at 100 or more events in 10 minutes platform-wide</li></ul> |

## AI-assisted analysis

- **When it runs:** only for subjects whose score lands in the ambiguous band (`aiReview` ≤ score < 2×`escalate`). Nothing runs in the request path.
- **Model:** Bedrock `us.amazon.nova-micro-v1:0`. Each analysis costs about $0.00003.
- **Limits:** 300 analyses a day and $2 a day. At most 5 subjects per 10-minute sweep. At most one analysis per subject every 6 hours. 8-second timeout, 1 retry. The circuit breaker opens after 3 consecutive failures and stays open for 30 minutes.
- **Input:** signal names, counts and our own short notes, sent as JSON inside a `<data>` block that the model is told is untrusted. Prompt text, emails and secrets are never sent.
- **Output:** a closed JSON schema (zod). Anything else is discarded.
- **Turning it off:** Console → Security → Policy → "Turn AI-assisted analysis off", or set `ai.enabled: false`. Every deterministic protection keeps working.

## Data collected and retention

| Data | Purpose | Retention |
|---|---|---|
| Security events: kind, account ID, IP for unauthenticated events, short note, outcome | Abuse detection, staff review | 90 days (`retention.eventDays`, DynamoDB TTL) |
| Risk state per account or IP: score, signal counts, last 20 evidence lines, AI assessment | Scoring | 90 days after the last signal (`retention.riskStateDays`) |
| Restrictions and appeals | Enforcement, appeals | Until 30 days after expiry |
| Recent sign-up email local parts per network | Look-alike (account farming) detection | 24 hours |
| Counters (rate windows) | Limits | Window × 2 |
| Audit log of staff and automated actions | Accountability | 400 days (existing) |

No prompt text is stored in security events. IPs are stored only for sign-up events and staff blocks.

## Configuration

| Setting | Where | Default |
|---|---|---|
| Thresholds, weights, limits, ceilings, allowlists, AI budget, retention, mode, emergency switches | Console → Security → Policy (`PUT /v1/security/policy`, `security:write`) | Safe defaults in code |
| Cognito threat protection (PLUS plan, billed per MAU; covered by the account's AWS Activate credits) | `cognitoThreatProtection` in `infra/config/stages.ts`, or `-c cognitoThreatProtection=off\|audit\|enforce` | dev `audit`, prod `enforce`, lab `off` |
| WAF on the user pool | `enableWaf` in `infra/config/stages.ts` | prod on, dev off |
| Staff alert emails | `alertEmails` per stage (each address confirms once) | — |
| CAPTCHA on high-risk sign-ups | `signup.captcha` in the policy: `high_risk`, `always` or `off` | `high_risk` (active only once keys exist) |
| Turnstile keys | `turnstileSiteKey`, `turnstileSecretKey` in the app secret `codaq-<stage>-app` | not set (off) |

Challenges are signed with the existing `signupHmacKey` in the app secret, using a separate HMAC domain.

**Turning on Turnstile:**

1. In Cloudflare: Turnstile → Add widget. Allow the hostnames of the customer site (e.g. `getcodaq.com` and the CloudFront domain). The mobile app loads the widget with the site URL (`EXPO_PUBLIC_SITE_URL`) as its origin, so the same widget works there. Use mode "Managed".
2. Add `turnstileSiteKey` and `turnstileSecretKey` to the stage's app secret. They take effect within 5 minutes, with no deploy.
3. For test stages, Cloudflare's test keys (site `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA`) always pass; the eval harness then sends Cloudflare's dummy token.

## Incident runbook

All actions below need a written reason and are audited.

**Widespread abuse or runaway cost**

1. Console → Security → Policy → **EMERGENCY STOP**. No new AI or compute tasks start, running ones finish, and balances are untouched. For a Free-tier-only problem, use **Pause Free-plan AI** instead.
2. If needed, lower the daily caps in Console → Settings.
3. Look at Risk & restrictions → Highest risk now, and the recent events.
4. Once it's under control, lift the switch.

**A suspicious or abusive account**

1. Open the case from Risk & restrictions.
2. Choose **Throttle**, **Restrict** (temporary, you choose the hours) or **Lift**. For a permanent decision, use Users → Suspend or Ban (existing). Add a note for the team.
3. If it was a false positive: **Lift**, then **Clear score**. If it keeps happening for one customer or office, add the account, network or email domain to the allowlist in the policy.

**Sign-up flood**

The proof-of-work challenge already applies automatically. If the flood continues, set `signup.challengeAll: true` and/or raise `signup.challengeBits` (keep it at 18 or lower for phones). As a last resort, use Feature switches → turn sign-ups off (existing). Block an IP manually only when it clearly belongs to one actor.

**Credential stuffing alert**

1. Check the WAF metrics if WAF is enabled.
2. Look at Cognito → User pool → Threat protection → the risky sign-in events (prod enforces, dev only records).
3. Tell affected users to reset their password.

**Compromised staff account or API key**

1. Remove the staff member's roles (Console → Staff).
2. Rotate the app secret values in Secrets Manager (`codaq-<stage>-app`): roll the Bachs secret key in the Bachs dashboard (Developer portal → API keys) first and rotate the webhook signing secret (`scripts/bachs-webhook.ts`), then update the secret.
3. Review the audit log filtered by that actor.

**Leaked customer credential (a customer's key in their code)**

The existing static scan flags hardcoded secrets. Ask the customer to rotate the key and to use project environment variables.

**Payment dispute**

You'll get an email and a review case opens. Respond in the Bachs dashboard before the deadline. The rest of the credit that payment bought is held automatically; nothing else changes on the account. If the dispute is won, give the credit back (Users → Adjust credits); decide on any suspension yourself.

**Stopping a running task**

Use Runtime → Stop run (existing).

## Rollout and rollback

1. Deploy to dev and run the post-deploy checks (below).
2. Optionally start prod in monitor mode for a few days (`mode: "monitor"`), then review the shadow outcomes in Console → Security and switch to enforce.
3. **Rollback:**
   - Behaviour: switch to monitor mode or turn AI analysis off. This takes effect within 15 seconds, no deploy needed.
   - Code: redeploy the previous commit. The new DynamoDB items (`RISK#`, `SECEVT#`, `SPEND#`, `RESTRICTION`, `SECQ`, `SECAI`, `POW#`) are additive and expire by TTL.
   - Accounts restricted by the new system: lift them from the console before rolling back, because an older build won't show the restriction to the customer.

## Tests

- `npm test`: core engine, policy clamps, AUP and code-scan false-positive and true-positive sets, PoW, sign-up gate, write blocking, WS throttle and AUP, AI parsing, timeout, breaker, budget, prompt injection, advisory-only application.
- `services/api/eval/security-ddb.ts` (needs AWS): ceilings, caps, rollback, restrictions, concurrency, restrict → review → appeal flow, monitor mode and allowlist, refund clawback, against a throwaway real DynamoDB table.
- `services/api/eval/egress.ts` (after deploy): sandbox network and process isolation on the real stage, including the hardening above.
- The container hardening was verified on real Fargate before shipping: npm, pip (uvicorn/FastAPI) and Go module installs and servers work as uid 1000 on a read-only root; agent commands can't read the token, kill the daemon or write system files, and on-demand Python install still works.
- `services/api/eval/security-live.ts` (after deploy): live checks against a stage.

## Remaining risks

- **Keyword screening** can still be wrong. It is deliberately narrow: borderline requests run and are logged, never refused. It's checked against a corpus of real customer requests (`abuse-corpus.test.ts`); add any false positive you find there. The coding model's own refusals and the publish-time code scan are the backstops.
- **Credential stuffing on accounts without MFA:** threat protection scores every sign-in, but for customers without MFA a risky sign-in is recorded rather than blocked, so that real people on new devices aren't locked out. Encourage MFA; to block high-risk sign-ins outright, change `highAction` to `BLOCK` in `customer-auth.ts`.
- **Sign-up bots** that pay for compute and CAPTCHA-solving services can still get through. Proof-of-work and Turnstile raise the cost, and the per-account ceilings, one free credit per inbox and the risk engine limit what each fake account can do.
- **Allowed registries:** the egress proxy filters by hostname without inspecting TLS. Code that is allowed to reach a package registry (e.g. npm) could also publish to it. The only data in a workspace is that customer's own project and the variables they set.
- **Older payments:** refunds of payments settled before this change can't be clawed back automatically (they didn't record what they granted). Staff get a review case instead.
