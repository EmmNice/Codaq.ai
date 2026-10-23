# Remediation plan: critical blockers first

This plan follows from the [baseline audit](PRODUCTION_READINESS_AUDIT.md). A blocker counts as **resolved** only when all four of these are true:
1. the change is deployed to `CodaqDev` **and** `CodaqProd`;
2. its automated tests pass in CI;
3. the live acceptance test below passes against the deployed stack;
4. the result is recorded in `evidence/`.

A commit on its own doesn't resolve anything.

Effort is in engineer-days for one person who knows the codebase. Running costs are on-demand list prices in `us-east-1`.

## Order of work

| Step | Item | Why it comes here | Depends on | Effort | Added cost |
|---|---|---|---|---|---|
| 0 | **Enablers:** lockfile sync, eval-harness isolation fix | Every acceptance test below depends on reproducible installs and a harness that doesn't delete its own accounts | – | 0.5 | $0 |
| 1 | **C4** Task timeout and cost accounting | The code fix exists (`1825452`). It needs the remaining guard, tests and deployment | 0 | 1 | $0 |
| 2 | **C3** Alert delivery | Small change. Every later fix needs working alarms to be observable | 0 | 1 | ≈ $2.50/mo (25 alarms ≈ $0.10 each per stage) |
| 3 | **C2** Published-app isolation, server-side build and validation | A tenant-isolation hole that is live today | 0 | 2 | $0 |
| 4 | **C1** Network egress control for untrusted code | Largest change. It modifies the VPC, so it is deployed after the smaller fixes are stable | 0, 2 | 4 | ≈ $33/mo per stage (below) |
| 5 | Prod rollout of 1–4, then re-run every acceptance test against prod | Blockers are resolved only on the deployed system | 1–4 | 0.5 | – |
| 6 | **E4** Persist files written by commands | | 4 | 1 | $0 |
| 7 | **E5** Don't overwrite user edits (optimistic concurrency and merge) | | – | 1 | $0 |
| 8 | **E6** Agent task cancellation (owner-checked) | | – | 0.5 | $0 |
| 9 | **E3** Platform-side backend health check | | 4 | 1 | $0 |
| 10 | **E1** 10 lint errors and CI (GitHub Actions: `npm ci`, build, test, typecheck, lint, `cdk synth`) | | 0 | 1 | $0 (public-repo minutes) |

## C1: Network restrictions for untrusted code

**Status: partial.** The browser-check SSRF hardening (metadata/credential/loopback protection + web security on) is **done, deployed and live-verified** on dev ([evidence/c1-browser-check.md](evidence/c1-browser-check.md)). The egress proxy + private-subnet migration below is **designed but not built** — it needs a go-ahead on the ~$33/mo/stage recurring cost and a coordinated deploy window (a wrong allowlist breaks every dependency install, and a second session currently redeploys this stack ~every 23 min).

**Design.** The current design trusts a regex blocklist. This replaces it with default-deny enforced by AWS.
- **Isolated subnets.** Agent workspaces and Console runs move to new `PRIVATE_ISOLATED` subnets: no internet route and no public IP. They are added alongside the existing public subnets, so the CIDRs of the existing subnets don't change.
- **Egress proxy** (new: `services/egress-proxy/proxy.mjs`, zero dependencies). It runs as a small Fargate service (0.25 vCPU / 0.5 GB ARM) in the public subnet and is the only route out.
  - It allows only package registries: npm, PyPI, the Go module proxy, and Debian apt for the on-demand Python/Go install.
  - It resolves each name itself and refuses private, loopback and link-local addresses. That blocks the metadata services and the VPC itself, including DNS-rebinding tricks.
  - It logs every allow and deny decision.
  - Containers receive `HTTP(S)_PROXY`. Anything that ignores the proxy simply has no route out.
- **Security groups.** Untrusted tasks may only reach the proxy on 3128, the VPC endpoints on 443, and S3 through the gateway endpoint. Nothing else.
- **VPC endpoints** that untrusted tasks need now that they have no internet:
  - `ecr.api`, `ecr.dkr` and `logs` interface endpoints, placed in **one AZ** to halve the cost (cross-AZ traffic is $0.01/GB);
  - an S3 gateway endpoint (free).
  - Base images come through an **ECR pull-through cache** of `public.ecr.aws`, so no Docker build is needed.
  - The gateway endpoint policies are narrowed: the DynamoDB endpoint to the platform table, the S3 endpoint to the projects bucket and ECR's layer bucket.
- **Route 53 Resolver DNS Firewall** on the VPC. It allows only AWS service names, the internal proxy name and the registry names, and blocks DNS tunnelling to arbitrary domains.
- **VPC flow logs** to S3 with a 30-day lifecycle.
- **Browser-check Lambda.** Chromium's `--disable-web-security` flag is dropped. I found during planning that it lets page scripts read any cross-origin response. Requests to private, loopback and link-local addresses (such as the Lambda Runtime API at 127.0.0.1:9001) are blocked, and the number of requests per check is capped.
- **Metadata and credentials.** Untrusted tasks keep no task role. A CDK assertion test fails the build if one is ever added.

**Cost per stage:**
- 3 interface endpoints × 1 AZ: ≈ $21.90/mo
- proxy task: ≈ $7.20/mo
- proxy public IPv4: $3.65/mo
- Cloud Map private DNS: $0.50/mo
- DNS Firewall and flow logs: < $1/mo at current volume
- ECR cache: < $0.10/mo

That comes to **≈ $33/mo per stage, ≈ $66/mo for dev + prod**. Workspaces and runs also stop paying for their own public IPv4 addresses. A cheaper option exists, a NAT instance acting as a transparent SNI proxy (≈ $7/mo), but I rejected it. It adds an EC2 instance that someone has to patch and that would be a single point of failure, so it should only be used if cost outweighs operational simplicity.

**Behaviour change.** Console-run backends can no longer call arbitrary external APIs, such as Stripe or OpenAI, at runtime. If you want that, an allowlist that staff can edit can follow later.

**Acceptance (dev, then prod):**
1. From a workspace **and** from a Console run, each of these fails:
   - `fetch("https://example.com")`, both directly and through the proxy;
   - `curl` to `169.254.169.254` and to `169.254.170.2/v2/credentials`;
   - a raw TCP connection to an internet IP;
   - `nslookup <random>.example.com`.
2. These succeed: `npm install react`, `pip install fastapi`, `go mod download`, and apt installing python3.
3. Flow logs and proxy logs record the denied attempts.
4. The eval cases `run-node`, `run-python` and `run-go` pass.
5. The browser check still passes a healthy app. A page that fetches `http://127.0.0.1:9001/` or `http://169.254.169.254/` gets blocked.
6. A CDK test asserts: no task role, isolated subnets, no public IP, and SG egress limited to proxy, endpoints and S3.

## C2: Published-app isolation

**Status: verified on dev** (12/12 live checks, incl. real-Chromium cross-app isolation). Staff-takedown invalidation is deployed (code + IAM + synth) but not exercised live (needs a staff MFA login). Evidence: [evidence/c2-verification.md](evidence/c2-verification.md). Not yet on prod. I kept per-app `localStorage` persistence out of scope (phase 2 needs a dedicated apps domain — your decision).

**Design.**
- **Opaque origin per app.** Published apps are served with `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads`. There is no `allow-same-origin`, so every app gets an opaque origin, the same model the editor preview uses. Apps can't read each other's storage, cookies or DOM. The publish runtime already falls back to in-memory storage, and hash routing keeps working. I tested this in Chromium during planning (`ls:SecurityError push:#/about readB:TypeError`).
- **Security headers:** HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options: DENY`.
- **Server-side build and validation.** `POST /publish` ignores any client HTML. It builds from the **saved project version** with the same builder the preview uses, and rejects the publish when:
  - the build fails;
  - the security scan has HIGH findings;
  - the headless browser reports that the app didn't render or threw runtime errors.

  BYOC deploys use the same server-built artifact. The published version is recorded.
- **Takedown.** Staff unpublish now also invalidates the CDN cache.
- **Migration.** The 3 dev test apps are rebuilt server-side. Prod has none.

**Trade-off.** Published apps lose `localStorage` persistence across reloads. You can get that back without weakening isolation, but it needs **your decision**: a dedicated apps domain (≈ $15/yr, plus $0.50/mo for a Route 53 zone), a wildcard certificate, and one subdomain per app. CloudFront's per-distribution quotas (100 distributions per function or policy, 500 per account) rule out the alternative of one distribution per app.

**Acceptance (dev, then prod):**
1. In Chromium, app A can't read app B's response, storage or DOM.
2. A publish request carrying tampered HTML ends up serving the server-built version.
3. A project with a build error, or with a HIGH finding, is refused with a clear error.
4. The published app answers 200 with all the headers listed above.
5. After staff unpublish, the app returns 404 within 2 minutes.

## C3: Alert delivery

**Status: verified on dev except the human email confirmation.** 16/16 alarms deliver to the topic (SQS-sink proof); the `monigrantour@gmail.com` subscription is still `PendingConfirmation`, so a person is not yet paged. Evidence: [evidence/c3-c4-verification.md](evidence/c3-c4-verification.md). Not yet on prod.

**Design.**
- **Email subscription.** I'll subscribe **monigrantour@gmail.com**, the AWS identity that granted this access, as the interim on-call address for both stages. Send me the real on-call list and I'll replace it. Someone has to click AWS's confirmation email; that click is the human step of the end-to-end test.
- **SQS test sink.** A queue subscribed to each alert topic, used only by the automated delivery test (≈ $0).
- **New alarms:**
  - Lambda errors on relay, browser-check, publish, runner API, reaper and sweeper;
  - log metric filters for `agent run crashed`, `generation crashed`, `run start failed` and `GLOBAL DAILY SPEND CAP HIT`;
  - orphaned reservations settled by the sweeper;
  - egress proxy down (missing CPU metric) and a surge in proxy denials.

**Acceptance:**
1. A script forces each alarm into `ALARM` (`set-alarm-state`) and receives the SNS message on the SQS sink within 60 s.
2. Each email subscription shows `Confirmed`, and the recipient confirms the test email arrived.
3. A real error injected in dev (an invalid relay invocation) fires its alarm.

## C4: Task timeout and cost accounting

**Status: verified on dev** (primary graceful-deadline path, 7/7 live checks); the abnormal-kill backstop is verified by deployed config + unit test, not a live kill (see note). Evidence: [evidence/c3-c4-verification.md](evidence/c3-c4-verification.md). Not yet on prod.

**Design.** Deploy `1825452` (900 s worker, deadlines of 4/8/10.5 min, metering after each model call). On top of that:
- the worker reads its **remaining Lambda time** and stops starting tools or turns when too little is left;
- `run_command` and `start_server` timeouts are clamped to the time remaining;
- the sweeper sends the user an error message over their open connections when it settles an orphaned task.

**Acceptance:**
1. A unit test asserts that, for every complexity, the deadline plus the worst-case model call plus verification fits inside the worker timeout.
2. **Forced-timeout test in dev.** Lower the worker timeout to 120 s for the test only, start a heavy build and let Lambda kill it. Then confirm all of these:
   - the reservation is settled at the **metered amount, which is greater than $0**;
   - the day stats include its raw cost;
   - the user's connection receives an error;
   - no workspace is left running.

   Afterwards, restore the timeout and verify it.
3. A normal heavy build completes within the limit.

## Effort and calendar

Steps 0–5 take about 10 engineer-days, and steps 6–10 about 4.5. I'm not giving calendar dates.

The plan needs two inputs from you:
- **the on-call recipients for C3** (I'm using the interim address until then);
- **whether you want a dedicated apps domain for C2 phase 2.** It isn't needed to close the blocker.

Codaq stays closed to untrusted users until all of C1–C4 meet their acceptance criteria on prod.
