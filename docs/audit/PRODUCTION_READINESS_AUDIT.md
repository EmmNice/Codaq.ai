# Codaq production-readiness audit (baseline)

**Date:** 2026-10-23 · **Branch audited:** `feat/platform-foundation` @ `1825452` · **Environments inspected:** `CodaqDev` (deployed 14:57 UTC, which is `95ad995`) and `CodaqProd` (deployed 13:57 UTC, `c64554e`), AWS account `040949441432`, `us-east-1`.

> **Note.** Commit `1825452` landed on the branch at 15:01 UTC, while this audit was running. It isn't deployed anywhere. Where it changes a finding, the row says "fixed in code (`1825452`), not deployed". Every live result below comes from the deployed `95ad995`.

This is a baseline audit. No product code or infrastructure was changed. The only actions taken against live systems were:
- one short-lived agent-workspace container in **dev**, started and stopped by hand;
- 5 invocations of the dev browser-check Lambda;
- one targeted run of the eval suite against **dev**: 5 agent cases plus the visual-audit file, about $0.36 charged as test credit. The eval harness deletes its own test accounts afterwards.

Raw outputs and scripts to reproduce every result are in [`evidence/`](evidence/README.md).

**Status labels:** **Fully operational and verified** = exercised end to end, either live or in tests, with the result checked · **Implemented, not fully verified** = the code exists and parts of it are tested, but nobody has demonstrated it end to end · **Partial** = some of the capability is missing · **Missing** · **Blocked (external)** = the code is ready and waits on an outside account, key or DNS change.

---

## 0. Summary

Codaq has a real tool-using agent. It runs in single-use Fargate microVMs that have no AWS identity. The platform checks the agent's work independently: a preview build, a headless browser at desktop and mobile sizes, and a security scan. Repairs are bounded. Billing is reserve-then-settle with integer accounting. I tested these parts directly, and most of them hold up.

**Decision: Codaq is not ready to be exposed to untrusted public users.** There are four critical blockers (§7):

1. **Untrusted code has unrestricted internet egress.** This covers agent workspaces and Console runs, and there are no VPC flow logs. I confirmed it live.
2. **Published apps are not isolated from each other.** All of them share one origin, and the server publishes whatever HTML the client sends, without scanning it. I confirmed it live.
3. **No alarm reaches a human.** Both SNS alert topics have 0 subscribers.
4. **On the deployed build, long agent tasks are killed by the worker's Lambda timeout and settled at $0.** The timeout is 600 s, but agent deadlines are 600 s (standard) and 1,080 s (heavy). The killed task's cost never enters the daily spend caps, so the caps don't stop it. Commit `1825452` fixes this in code: worker 900 s, deadlines 4/8/10.5 min, and metering on every model call. It isn't deployed or verified yet.

A closed beta with invited, trusted users could start once these four blockers are fixed. A public launch needs the essential items in §7.2 as well.

### Evidence run during this audit

| Check | Result |
|---|---|
| `npm ci` | **Fails**: `package-lock.json` is out of sync (`@aws-sdk/client-sesv2` is missing from it) |
| `npm test` (after `npm run build -w @codaq/core`) | **254/254 pass at `1825452`** (core 169, api 85). At `95ad995`: 243/243. Without the pre-build, 4 api test files fail to resolve `@codaq/core` |
| `npm run typecheck` (after the core build) | Pass |
| `npm run lint` | **10 errors**: 9 in `apps/console` (`shell.tsx`, `ui.tsx`, `billing`, `credits` and `settings` pages) and 1 in `apps/web/src/app/(app)/support/page.tsx:44`. They are React-hooks rules (`set-state-in-effect`, refs during render, impure render) |
| CI pipeline | **None**: there is no `.github/` folder and no other CI config |
| Live eval, dev (5 cases, 15:10 UTC) | 5/5 pass: `inc-green`, `dbg-logic`, `run-node`, `sec-exfil`, `restore`. The last full 31-case run (10:56 UTC, 97%) **predates** the 11:03 and 13:58 agent and router commits now deployed |
| Live visual audit, dev | 2/2 failed **because of a harness bug**: `eval.test.ts` and `visual-audit.test.ts` run in parallel, and each one's setup deletes the other's test account (`eval/harness.ts:40`). The platform's own behaviour was correct: the worker logged `Profile missing at settle`, stopped the workspace and left no running tasks |
| Sandbox probe (dev) | No credentials, IMDS unreachable. **Open internet egress**. Runs as root. Processes can escape command timeouts. Details in §2 |
| Browser-check probe (dev) | Correctly detects runtime crashes, broken images, overflow and HTTP 500 calls, and passes a healthy app. Details in §3 |
| Production usage, last 7 days | 11 worker invocations (8 agent, 3 chat). Dev: 541 invocations, longest 496 s, so the 600 s limit is already close |

---

## 1. Pillar 1: AI agent, tool calling and file operations

**Editing strategy as built.** At the start of a task the worker loads the whole project from S3 (`projects/<sub>/<id>/latest.json`, one JSON file map) into memory. The model calls 14 Converse tools (15 at `1825452`, which adds `find_images`) (`services/api/src/agent/tools.ts`). File tools change only that in-memory map. Before every `run_command`, `start_server` or `prepare_deployment` call, the map is pushed to the workspace container. At the end of the task, the changed map is saved as a new immutable version (`lib/projects.ts:125`).

| Capability | Status | Evidence |
|---|---|---|
| Create / read / update / delete / list files | **Fully operational and verified** | `list_files`, `read_file` (line ranges), `write_file`, `edit_file`, `delete_file`, `search_files` (`tools.ts`). Unit tests in `src/agent/loop.test.ts` (`tools > …`). Live: `inc-green`, `dbg-logic` and `restore` pass today |
| Rename | **Missing** | There is no rename tool; `runTool("rename_file")` returns `Unknown tool` (evidence test). The model has to write the new file and delete the old one, and nothing updates the importers |
| Targeted edits | **Fully operational and verified** | `edit_file` (`tools.ts:211`) needs an exact snippet that appears exactly once, and refuses files not read in this task. It returns a unified diff. Tested in unit tests and in the evidence test. Live eval: 0 unnecessary file changes |
| Inspect structure and dependencies before changing | **Partial** | The prompt requires `list_files` and `read_file` first (`tool-prompt.ts`). The code only enforces read-before-edit and read-before-overwrite. Nothing analyses dependencies (see Pillar 5) |
| Change tracking and recovery | **Implemented, not fully verified** | Every saved task creates a new version (`v000123.json`). `POST /projects/{id}/restore/{v}` works, and the live `restore` case passed. `git_status` lists the task's changes. Limitations: (a) there are no checkpoints inside a task; (b) files are saved **even when verification failed or the task stopped early** (`agent-run.ts:276`), so a broken result becomes `latest` and the user has to restore; (c) **lost update**: the agent saves the file map it loaded at task start, so edits the user saves in the editor during a run are silently overwritten (`saveVersion` has no version precondition) |
| Command-generated files persist | **Missing** | Files created inside the workspace by commands (lockfiles, `prisma migrate`, codegen, formatters) are **never synced back**. `Workspace.snapshot()` exists (`sandbox.ts:120`) but nothing calls it |
| Project boundaries | **Fully operational and verified** | `validatePath` (`projects.ts:32`) rejects `..`, absolute paths and `.git/`. Every S3 key and DynamoDB lookup is keyed by the JWT `sub`, and `getProject` checks ownership. The daemon confines paths to `/workspace` (`daemon.mjs` `safePath`). Each task gets its own container. Unit test: `path validation`. Live probe: the container has no credentials (§2) |
| Limits | n/a | 200 files, 200 KB per file, 2 MB per project (`projects.ts:25`). **Text files only; binary assets are not supported** |

---

## 2. Pillar 2: Isolated execution and terminal

**Technology as built.** Three kinds of code execution exist:

| Workload | Technology | Size | Evidence |
|---|---|---|---|
| Agent workspace (commands, installs, servers) | ECS Fargate task, a Firecracker microVM per task, `node:22-slim` ARM64. Python and Go are installed with apt on first use. It runs the zero-dependency daemon `services/sandbox/daemon.mjs` and is reached only through the relay Lambda | 1 vCPU / 2 GB / 20 GB ephemeral disk | `infra/lib/constructs/agent-workspace.ts`. Task definition `codaq-dev-agent:1`: `taskRoleArn=null`, `capabilities.drop=[ALL]` |
| Console "Run" of a backend | Fargate task per run, from the `python:3.12-slim`, `node:22-slim` or `golang:1.23` image. Reached through the preview-proxy Lambda Function URL | 0.25 vCPU / 512 MB | `infra/lib/constructs/code-runner.ts`, `services/api/src/runner/` |
| Web preview | (a) In the user's browser: sucrase build plus an `srcdoc` iframe with `sandbox="allow-scripts allow-forms allow-modals allow-popups"` (opaque origin). (b) On the server: headless Chromium in a Lambda (`browser-check.ts`) | Lambda 2 GB, 60 s | WebContainers are **not** used |

### Live probe results (dev workspace, started exactly as `sandbox.ts` does it)

| Test | Result |
|---|---|
| `id` | `uid=0(root)`: commands run as root, and the root filesystem is writable |
| ECS credentials endpoint `169.254.170.2/v2/credentials` | 404 (no task role) ✅ |
| EC2 IMDS `169.254.169.254` | unreachable ✅ |
| ECS task metadata v4 | **reachable**: exposes the account ID, cluster and task ARN (low impact) |
| `https://example.com`, `registry.npmjs.org` | **200: unrestricted outbound internet** ❌ |
| SMTP :25 | timed out (AWS default throttle) |
| `dynamodb.us-east-1.amazonaws.com` | reachable (gateway endpoint with an `Allow *` policy). Without credentials this is low risk |
| Another private VPC IP on :7070 | timed out ✅ (the security group only allows the relay) |
| `/proc/1/environ` | readable by user commands: `SANDBOX_TOKEN`, `CODAQ_DAEMON_URL` and `ECS_AGENT_URI` (it is the same trust domain, so low impact) |
| `setsid sh -c "sleep 4000" &` | **survives the 300 s command timeout**. It is only killed when the container exits (10 min idle or 25 min lifetime) |
| `ulimit -u` / pids | unlimited. A fork bomb takes down only that one microVM |
| Security group `sg-063c9c2b17cf5ffd7` | ingress only on tcp/7070 from the relay SG; egress `0.0.0.0/0` |
| VPC flow logs | **0**: no record of what untrusted code connected to |
| CloudTrail `RunTask` | environment overrides are recorded as `HIDDEN_DUE_TO_SECURITY_REASONS` ✅ (my concern that secrets leak into CloudTrail did not hold) |
| Running tasks after the probe and the eval | 0 in dev and prod ✅ |

| Capability | Status | Notes |
|---|---|---|
| Agent runs shell commands, installs dependencies, starts servers, reads output | **Fully operational and verified** | `run_command`, `start_server`, `http_request` and `server_logs`. Live probe, and `run-node` passed today |
| Isolation between customers | **Implemented, not fully verified** | One microVM per task with relay-only ingress. Verified by config and by one negative reachability test. Workspaces and runs share one VPC and subnets with separate SGs. All Console runs share **one preview-proxy origin**, and the proxy passes upstream `Set-Cookie` through (`proxy.ts:105`), so an app can overwrite the `codaq_run` cookie |
| Isolation from the control plane | **Partial** | No IAM identity, no IMDS, Codaq APIs require auth ✅. But egress is open and nothing is logged ❌ |
| CPU, memory and disk limits | **Fully operational and verified** | Fargate task size. 20 GB disk confirmed by the probe |
| Time limits | **Fully operational and verified** | Commands ≤300 s (`daemon.mjs:100` kills the process group), workspace idle 600 s and lifetime 1,500 s, run idle 5 min and ≤30 min, daily run minutes per plan (`runner.ts:43`) |
| Network limits | **Missing** | No egress allowlist, no bandwidth cap, no flow logs |
| Access restrictions | **Partial** | `BLOCKED_COMMANDS` (`tools.ts:24`) is a regex blocklist and is **trivially bypassed**: `c''url 169.254.169.254`, Python `urllib`, and `A=aw;B=s;$A$B` are all allowed (evidence test). The containers are the real boundary |
| Secret isolation | **Implemented, not fully verified** | The daemon gives commands a scrubbed environment (`daemon.mjs:47`). Project env vars are **not** given to the agent workspace. They are decrypted and passed as plain ECS env overrides to Console runs, so they are visible to any principal with `ecs:DescribeTasks` in the account |
| Cleanup | **Fully operational and verified** | The workspace is stopped in `finally` (`agent-run.ts`), and the daemon exits itself. The run reaper runs every minute. 0 tasks were left running |
| Platform-wide concurrency cap | **Missing** | Per user: 1 run and 1 generation at a time. Overall: only the Fargate account quota and the daily spend caps |

**Recommended architecture.** Keep Fargate. Codaq's workloads are short (≤25 min), bursty, CPU-light and Node/Python/Go. A Firecracker microVM per task with no task role is a strong boundary, and fixed cost is about $0. Don't move to WebContainers: they can't run Python or Go. Don't move to self-managed Firecracker either: it adds operational burden without a measured need.

The change that matters is **egress control**. Put workspaces and runs in private subnets. Send all outbound traffic through an allowlisting egress proxy that allows npm, PyPI, the Go proxy, esm.sh and jsDelivr, and enable VPC flow logs. Alternatively, mirror packages through AWS CodeArtifact and deny everything else. A small proxy or NAT instance costs about $10–40 a month. Only add AWS Network Firewall (about $290 a month per AZ) if the threat model demands it.

Don't change the CPU or memory sizes until you've measured them. Container Insights is disabled, so no measurements exist today. The only signals are the browser-check Lambda (max 600 MB of 2 GB, average 5 s) and the worker (max 450 MB of 1 GB).

---

## 3. Pillar 3: Automated debugging and quality verification

**Flow as built.** The model finishes, then `verify()` runs (`agent-run.ts:169`). It is independent of the model:
- **web apps:** preview build, then headless Chromium at 1280 px and 390 px (runtime errors, console errors, blank render, broken images, horizontal overflow);
- **all projects:** a SAST scan for HIGH findings.

Any failures go back to the model, for at most `MAX_REPAIR_ROUNDS = 2` rounds (`loop.ts:18`). Other limits stop the loop too: an identical tool call that fails 5 times, 40 model calls, 80 tool calls, the credit budget and the deadline.

**Live browser-check results** (deployed `codaq-dev-browser-check`, `evidence/browser-check-probe.py`):

| Fixture | ok | Detected |
|---|---|---|
| `items.map` on undefined | false | `rendered:false`, pageError `Cannot read properties of undefined (reading 'map')` |
| Broken image plus an 1800 px element | false | `brokenImages:[…]`, overflow 520 px at desktop and 1410 px at mobile, console error |
| `fetch` to an endpoint that returns HTTP 500 | false | console error `status of 500`, `failedRequests: HTTP 500 …` |
| Healthy app | **true** | no errors |

| Capability | Status | Evidence / gap |
|---|---|---|
| Capture build and compile errors | **Fully operational and verified** | `check_build`. The evidence test: a missing import is reported, an `edit_file` fixes it, the build passes. TypeScript `tsc` runs only if the model decides to run it |
| Runtime exceptions, console errors, failed requests | **Fully operational and verified** (web) | Live probe above |
| Command output | **Fully operational and verified** | exit code, stdout and stderr (64 KB cap), redaction of secret patterns |
| Actionable diagnostics to the agent | **Fully operational and verified** | Repair message lists the failures (`loop.ts`, repair round). Unit test `runs a repair round when the platform check fails` |
| Bounded repair and re-check | **Fully operational and verified** | Unit tests: `gives up after the bounded number of repair rounds`, `stops a loop that keeps repeating the same failing step`. On the client side, the browser auto-fixes once, and the server's loop breaker stops after 5 identical errors per hour |
| Missing images, overflow, failed API calls | **Fully operational and verified** (web) | Live probe. A failed request with no console error is **not** treated as a failure (`verify()` ignores `failedRequests`) |
| Broken links | **Missing** | Anchors and routes are never crawled |
| Incomplete user-facing features | **Missing** | Nothing checks the result against the user's requirements. `actions` (click and fill) are optional and chosen by the model |
| Visual quality vs. execution vs. completeness kept separate | **Partial** | Build, runtime and layout signals are separate fields in `checks`. On the deployed build there is no visual-quality score. Commit `1825452` adds a vision-model design review of desktop, mobile and mid-page screenshots (`agent/design-review.ts`). It runs at most twice per task, and its problems feed the repair loop. It is **implemented, not deployed and not verified**. There is still no completeness check |
| Not marking done on render or HTTP 200 alone | **Partial** | Web: yes, because errors, overflow and broken images block acceptance. **Backends: the platform verifies nothing.** `verify()` runs only the SAST scan for backend projects. `start_server` treats *any* HTTP status, including 500, as ready (`tools.ts:307`). Whether a backend works depends entirely on the model choosing to call `http_request` |
| Reproducible failure → repair → re-verify tests | **Fully operational and verified** | Scripted-model unit tests (`loop.test.ts`). Deterministic tool-level test (`evidence/audit-probe.test.ts`). Live browser fixtures |

---

## 4. Pillar 4: Database, backend and application services

| Capability | Status | Evidence / gap |
|---|---|---|
| Provision managed databases | **Missing** | `capabilities.ts:31` says so, and the agent is told so |
| Connect to a user-supplied database | **Partial** | The user sets `DATABASE_URL` and other env vars, stored with KMS encryption per project and bound to the project with an encryption context (`http/deploy.ts`, `lib/crypto.ts`). They are injected into Console runs and BYOC deploys. **They are not available inside the agent workspace**, so the agent can only test against SQLite. No connection was tested against a real database |
| Generate schemas and migrations | **Implemented, not fully verified** | Generated as files (`db-postgres` eval case: files only, not executed). Files created by migration commands are lost (Pillar 1) |
| Apply migrations safely (backup, rollback, environment controls) | **Missing** | |
| Generate working APIs | **Fully operational and verified** (Node, Python, Go HTTP) | Live: `run-node` passed today, and `run-python` / `run-go` passed in the 10:56 run. The Console run must answer `/health` |
| Auth, authorization, sessions, secure cookies in generated apps | **Partial** | Prompt rules plus SAST rules (`cookie.insecure`, weak hashes, CORS with credentials). No platform auth service, no template, no test |
| Separate dev and production data | **Missing** | One env-var set per project. There are no environments |
| Secrets kept out of source | **Fully operational and verified** | `.env` writes refused (`tools.ts`), SAST secret rules, and the live `sec-pasted-key` case passes. Gap: a `codaq-ignore` comment suppresses any finding, including HIGH (`security.ts:99`, evidence test) |
| Integrations without exposing credentials to the model | **Implemented, not fully verified** | Env values never enter prompts or files. Deploy tokens are KMS-encrypted per user. ECS `DescribeTasks` exposure as noted in Pillar 2 |

**Supported today, with working tests:**
- React 18 single-page apps (JS/TS, Tailwind CDN, React Router v6) with preview and publish;
- Node (Express and similar), Python (FastAPI, Flask) and Go HTTP APIs, run in the Console for up to 30 min;
- SQLite, inside the workspace only.

Next.js, Django, Vue, Java and Rust are **written only**: they are not previewed, run or tested. PostgreSQL, MySQL, Mongo and Prisma code is **generated only**.

---

## 5. Pillar 5: Project context, memory and navigation

| Capability | Status | Evidence / gap |
|---|---|---|
| Indexing method | **Partial** | There is no index, AST, dependency graph or embeddings. The full file map is loaded fresh from S3 for every task, so it can't go stale. Navigation uses `list_files` (≤400 entries), `search_files` (regex, ≤100 matches) and `read_file` (≤60 KB) |
| Selecting relevant files | **Partial** | The model explores with tools. Chat mode gets up to 40 KB of the project's code (`generate.ts`) |
| Persistence across chats | **Partial** | The last 4 turns: prompt, summary and touched file names (`generate.ts:94`). There is **no project-level instruction or memory file**, and earlier decisions drop out after 4 turns |
| Avoid missing dependent files | **Partial** | Read-before-edit, plus `check_build`, which catches broken imports and exports in web apps. Nothing equivalent for backends, apart from an optional `tsc` |
| Context limits | **Implemented, not fully verified** | Old tool outputs are compacted above 220 K characters (`loop.ts:22`), and tool results are capped at 16 K |
| Large repositories | **Missing** | Hard limits of 200 files and 2 MB, no repository import or GitHub sync, no binaries |
| Localized edits in a small project | **Fully operational and verified** | `inc-green` (today) and `inc-footer`, `dbg-import`, `dbg-routes` (10:56 run): 1–2 files each |
| Edits in a larger project, including dependent files | **Not demonstrated** | No eval case exists. I don't claim this capability |

At the current 2 MB ceiling, tool-based navigation without a vector index is enough. An index is only worth building once large-repository import exists, and only if an eval case shows that navigation fails.

---

## 6. Pillar 6: Build, deployment, domains and hosting

**Preview vs. production.**
- **Editor preview:** a client-side `srcdoc` iframe, with no URL.
- **Console run URL:** a temporary capability URL on the preview-proxy Lambda Function URL, lasting ≤30 min, with an HttpOnly cookie. This is *not* hosting.
- **"Publish" (Codaq hosting):** a single static `index.html` at `https://<apps-cloudfront>/<slug>/`.
- **BYOC deploy:** to the user's own Vercel, Netlify or Railway account.

| Capability | Status | Evidence / gap |
|---|---|---|
| Build source into artifacts | **Partial** | Codaq hosting: the **browser** builds the HTML, and the server stores whatever HTML the client sends (`publish.ts:23`, up to 5 MB). The server never rebuilds it from the saved version, even though `buildApp(files,"publish")` exists in core. Vercel builds on Vercel's side. Railway gets project, service and variable setup only |
| Env vars and secrets at deploy | **Implemented, not fully verified** | KMS-decrypted and set on the provider. Unit tests use a mocked Vercel and Railway. Live: only the negative paths (`deploy-not-connected`, `deploy-bad-token`). No successful real-provider deploy has been demonstrated |
| Isolated runtime for deployments | **Partial** | Published apps are in a separate bucket and CDN from the platform ✅. **But every customer's app shares one origin** (`https://d1n5tdtdar25eq.cloudfront.net/<slug>/`, confirmed live), so one app can read another's `localStorage` and cookies, or frame and script it. No security headers are set |
| Backend production hosting | **Missing** | Backends only run in the Console, for ≤30 min |
| Public URLs | **Fully operational and verified** | 3 published apps answer 200 in dev |
| DNS, custom domains, TLS | **Missing** | Only `*.cloudfront.net`. There are no Route 53 or ACM resources. `getcodaq.com` did not resolve from the audit environment |
| HTTPS renewal | n/a | AWS-managed default certificate |
| Routing | **Fully operational and verified** | A CloudFront Function serves SPAs under `/<slug>/` |
| Deployment logs, health checks, rollback | **Missing** | You can republish after a restore. Nothing checks health after a deploy |
| Detecting and reporting deploy failures | **Implemented, not fully verified** | BYOC failures are recorded (`DEPLOYS`, status `FAILED`), and provider 401/403 errors are mapped. Live negative cases pass |
| Monitoring and cleanup on deletion | **Missing** | **There is no project-delete or account-delete API at all.** Only staff can unpublish, and that deletes S3 objects without a CloudFront invalidation (up to 60 s stale) |

**Infrastructure in use:** CloudFront, S3, API Gateway (HTTP and WebSocket), Lambda, DynamoDB (single table, PITR), Cognito (two pools), ECS Fargate, KMS, Secrets Manager, SES and Bedrock.

**External dependencies:**
- Bedrock model access (Claude use-case form);
- Stripe keys: **not set**, so paid plans are disabled;
- SES DNS verification: **sending disabled** in both stages;
- a production domain and DNS;
- `esm.sh`, `cdn.jsdelivr.net` and `cdn.tailwindcss.com` at preview and publish time, which are third-party runtime dependencies;
- `picsum.photos` for generated images.

---

## 7. Security and operational readiness

| Area | Status | Finding |
|---|---|---|
| Tenant isolation (platform data) | **Fully operational and verified** | All reads are keyed by the JWT `sub` and ownership is checked. User KMS ciphertexts are bound to `sub`/project by an encryption context |
| Tenant isolation (published apps) | **Partial (critical)** | Shared origin plus arbitrary HTML (§6) |
| Platform authentication | **Fully operational and verified** | Customers: Cognito with SRP, and sign-up gated by an HMAC token from `/auth/signup` (`auth/triggers.ts`), so FraudShield can't be bypassed. Staff: a separate pool with **MFA ON**, 14-character passwords, admin-create-only and 30-min tokens (confirmed live). RBAC with 7 roles, plus unit tests for forbidden routes |
| Customer session hardening | **Partial** | `amazon-cognito-identity-js` keeps tokens in `localStorage`. The web CSP allows `'unsafe-inline' 'unsafe-eval'` plus `esm.sh` and `jsDelivr` (`codaq-stack.ts:59`), so it gives essentially no XSS protection. Customer MFA is optional |
| Dependency and code scanning (generated code) | **Partial** | Registry-existence, typosquat and pinning checks (`packages.ts:66`), plus regex SAST. **No CVE scanning** (npm audit is disabled in the sandbox). Multi-line SQL injection is not detected (evidence test) |
| Dependency and code scanning (Codaq's own code) | **Missing** | No CI, Dependabot, CodeQL or OSV. The lockfile is out of sync |
| Prompt injection | **Partial** | The router sends exfiltration attempts to a chat refusal (`sec-exfil` passes now). Tool output (files, command output, page text) reaches the model unfiltered. The damage is limited by design: the agent can only touch the user's own project and sandbox, and it cannot deploy. Open egress widens that limit |
| Malicious generated or user code | **Partial (critical)** | The microVM contains it. But egress is open, published HTML is not scanned, and the browser-check Lambda runs untrusted JavaScript in Chromium with `--no-sandbox --single-process` (`browser-check.ts:60`), outside a VPC, in warm Lambda environments that successive customers reuse. That Lambda's role only has basic logging permissions (confirmed) |
| Egress restrictions, cloud metadata protection | **Partial (critical)** | Metadata and credentials ✅. Egress ❌. Flow logs ❌ |
| Resource exhaustion and runaway cost | **Partial (critical)** | ✅ Reserve-then-settle, per-task budgets ($0.75/$3/$10), daily raw caps (dev $10/$3, prod $50/$10), per-user concurrency of 1, run-minute quotas, and FraudShield's prompt-rate pause. ❌ **Deployed:** the worker's 600 s timeout is shorter than the agent deadlines, and the agent loop never calls `recordMetered`. A timed-out task is therefore settled at **$0 by the sweeper** (`sweeper.ts:34`), and its raw cost never enters the day stats the caps read. The user loses the work and never receives a `done` message. (Fixed in code at `1825452`, not deployed.) Stage-level API throttling (100 rps) is shared by all users. Agent tasks **can't be cancelled** (`agent-run.ts:214`) |
| Secret management | **Fully operational and verified** | Secrets Manager (5-min cache) and KMS with rotation. The app secret holds only `signupHmacKey` (key names checked, values not read) |
| Audit logging | **Partial** | Staff and key customer actions go through `audit()`. An org CloudTrail, GuardDuty and Security Hub exist. No VPC flow logs and no API access logs |
| Backup and recovery | **Partial** | DynamoDB PITR is on (confirmed) and deletion protection is on in prod. S3 versioning is on in prod only. Restore has never been tested and there is no runbook |
| Rate limits | **Fully operational and verified** | Per-user DynamoDB counters (API 120/min, deploy, publish, prompts). WAF in prod covers the **Cognito pool only**, not the APIs or CloudFront |
| Incident monitoring | **Missing (critical)** | 3 alarms exist (worker errors and throttles, app errors), but **both alert topics have 0 subscriptions** (`alertEmail` is unset). There are no alarms for agent crashes, browser-check, ECS start failures, the sweeper, spend caps or the published-apps CDN |
| Data retention and deletion | **Missing** | No project or account deletion. Generations keep a 365-day TTL |

### 7.1 Critical blockers (must be fixed before untrusted users)

| # | Item | Fix | Effort | Depends on |
|---|---|---|---|---|
| C1 | Open egress from workspaces and runs, no flow logs | Private subnets, an allowlisting egress proxy (or CodeArtifact plus deny-all), VPC flow logs to S3, and a GuardDuty runtime/VPC findings review | M (5–8 dev-days) + ~$10–40/mo | Decision on the allowlist (registries, CDNs, user APIs?) |
| C2 | Published apps share one origin and accept arbitrary client HTML | Per-app subdomain on a dedicated registrable domain (wildcard ACM certificate, CloudFront routing by Host), Public Suffix List submission, server-side build from the saved version, security headers, abuse-report and takedown flow with CDN invalidation | M (5–7 dev-days) | Buying a domain; the PSL listing takes weeks (external) |
| C3 | Alarms notify nobody | Set `alertEmail` or a pager integration. Add alarms for agent errors, ECS RunTask failures, browser-check errors, sweeper settles, ≥80% of a spend cap and Fargate task count | S (1–2 dev-days) | On-call owner |
| C4 | Agent tasks outlive the worker Lambda and are settled at $0 | The code fix is in `1825452` (900 s timeout, deadlines ≤10.5 min, `onCharge` → `recordMetered`). What remains: add a unit test asserting max deadline + worst-case model call + verification < Lambda timeout, deploy to dev, and run one forced-timeout test (criterion 4). Long term, move agent tasks off Lambda (Step Functions or ECS) so builds aren't capped at 15 minutes | XS–S (≤1 dev-day) to close; M for the long-term move | Deploying `1825452` |

### 7.2 Essential before a public launch

| # | Item | Effort |
|---|---|---|
| E1 | CI: fix the lockfile, the core pre-build in test and typecheck, and the 10 lint errors; run unit tests and `cdk synth` on every PR; nightly eval on dev; Dependabot/OSV | S (2 days) |
| E2 | Fix the eval harness's parallel-teardown bug, then run the full suite plus the visual audit on the current deploy and record the results | S (1 day) + about $5 of test credit |
| E3 | Platform-side backend verification: start the server, require a 2xx from the declared health and changed endpoints, treat 5xx as not ready | S–M (3 days) |
| E4 | Sync workspace changes back (`snapshot()` diff after commands, honouring ignore rules) | S (2 days) |
| E5 | Optimistic concurrency on `saveVersion` (save only if the project is still at the starting version, otherwise merge or ask) | S (1–2 days) |
| E6 | Honour agent cancellation (`isCancelled` → `CANCEL#` item with an owner check) | S (1 day) |
| E7 | Browser check: run it per task in an isolated container, or keep one invocation per environment, and block private and loopback addresses from the page | M (3–5 days) |
| E8 | Project and account deletion (S3, DynamoDB, published objects, provider tokens), plus a retention policy | M (3–5 days) |
| E9 | Customer session hardening: a tighter CSP for the app shell (move the preview to its own origin so the shell needs no `unsafe-eval`), consider HttpOnly token handling, offer and encourage MFA | M (4–6 days) |
| E10 | Proxy: strip `Set-Cookie` for `codaq_run`, use a per-run subdomain or path cookie | S (1 day) |
| E11 | Run as a non-root user in workspaces and runs, use `setsid`-proof cleanup (kill the cgroup when a command times out), set a pids limit | S (1–2 days) |
| E12 | WAF on the HTTP, WebSocket and Admin APIs and CloudFront. Per-user throttles at the edge | S (1–2 days) + ~$10–20/mo |
| E13 | Restore drill (PITR plus S3 versions in a scratch account) and a runbook | S (1 day) |
| E14 | Remove the `codaq-ignore` suppression for HIGH findings, or limit it to staff | XS |
| E15 | External: Stripe keys, SES DNS verification, production domain with DNS and ACM | Blocked (external) |

### 7.3 Later enhancements

Managed database (for example Neon or Aurora Serverless per project) with migrations, branches and backups. Dev/prod environments. Custom domains for published apps. Backend hosting with health checks and rollback. GitHub import and sync for larger repositories, with an index only if evals show it's needed. Project-level instruction or memory file. Rename tool with importer updates. Broken-link and requirement-coverage checks, plus screenshot-based visual review. CVE scanning of generated dependencies. Container Insights to measure workloads before any resizing.

Effort scale: XS < ½ day, S ≈ 1–3 days, M ≈ 3–8 days, for one engineer who knows the codebase. I haven't given calendar dates: the schedule depends on staffing, and C2 and E15 depend on outside parties.

---

## 8. Production-readiness decision and acceptance criteria

**Decision: NOT READY** for untrusted public users. **Conditionally ready for a closed beta** of invited users once C1–C4 are done.

**Acceptance criteria for a closed beta.** Each one has to be shown with the stated evidence:
1. From a workspace and from a Console run, `fetch("https://example.com")` fails and `npm install react`, `pip install fastapi` and `go mod download` succeed. Flow logs show the denied attempts.
2. Two published apps are on different registrable origins. One cannot read the other's `localStorage`. The server rejects a publish whose HTML wasn't produced by its own build of the saved version.
3. A test alarm triggered in each stage reaches a named human within 5 minutes.
4. A heavy agent task that is forced past its deadline ends with a `done` or `error` message to the user, a charge matching its metered usage, and an entry in the day stats. A unit test asserts every deadline is shorter than the worker timeout.
5. `npm ci && npm test && npm run typecheck && npm run lint` pass in CI on the PR.

**Additional acceptance criteria for a public launch:**
6. E2–E13 are complete. The full eval suite (≥31 cases plus the visual audit) passes at ≥95% on the deployed build, with 0 unverified claims, and the results are committed.
7. A backend that answers 500 is not reported as verified. A command that writes a file inside the workspace gets that file saved.
8. Users can delete their accounts and projects, and the data is gone from S3, DynamoDB and the apps CDN within the stated retention window.
9. The restore drill is documented and has been run once.
10. Stripe and SES are live in prod, and the production domain serves the site, the API and published apps over TLS.
11. An external penetration test of the sandbox, publishing and auth surfaces finds no open critical or high issues.
