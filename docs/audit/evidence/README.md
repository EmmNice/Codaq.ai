# Audit evidence (2026-10-23)

All live results come from the deployed build, which is `95ad995`.

These are the raw outputs behind [PRODUCTION_READINESS_AUDIT.md](../PRODUCTION_READINESS_AUDIT.md). Secret values were never printed. The subnet, security-group and bucket IDs in the scripts belong to `CodaqDev`.

## 1. Repository checks

```
$ npm ci
npm error `npm ci` can only install packages when your package.json and package-lock.json ... are in sync.
npm error Missing: @aws-sdk/client-sesv2@3.1156.0 from lock file

$ npm install && npm test           # without building @codaq/core first
 FAIL src/unit.test.ts, src/admin/admin.test.ts, src/agent/loop.test.ts, src/lib/email.test.ts
 Error: Failed to resolve entry for package "@codaq/core"

$ npm run build -w @codaq/core && npm test
 @95ad995   core: 10 files, 161 passed   api: 8 files, 82 passed
 @1825452   core: 11 files, 169 passed   api: 9 files, 85 passed

$ npm run typecheck                 # after the core build: all workspaces pass (0 TS errors)
$ npm run lint                      # @1825452
 apps/console: ✖ 9 problems (billing/page.tsx:41, credits/page.tsx:123, settings/page.tsx:35, shell.tsx:38, ui.tsx:16,31,48,65,308)
 apps/web:     ✖ 1 problem  (app/(app)/support/page.tsx:44 react-hooks/set-state-in-effect)
```

## 2. Live deployment facts (read-only AWS CLI)

```
worker Lambda codaq-{dev,prod}-worker   Timeout 600 s, 1024 MB, no reserved concurrency
worker REPORT stats, last 7 days        dev: n=541 max=496.3 s p90=23.6 s maxMem=450 MB | prod: n=11 max=42.2 s
generations by mode, last 7 days        dev: agent 180 / chat 132 | prod: agent 8 / chat 3
browser-check REPORT stats (dev)        n=172 max=41.4 s avg=5.0 s maxMem=600 MB
alarms                                  codaq-{dev,prod}-{app-errors,worker-errors,worker-throttles}: OK, 1 action each
SNS codaq-{dev,prod}-alerts             0 subscriptions
DynamoDB PITR                           ENABLED (dev, prod)
app secret keys (names only)            ['signupHmacKey']   (no Stripe keys)
SES sending                             EmailSendingEnabled=false (dev, prod)
staff pool (prod)                       MFA=ON, min password 14, AllowAdminCreateUserOnly=True
customer pool (prod)                    MFA=OPTIONAL; WAF ACL codaq-prod-auth (Cognito only)
agent task def codaq-dev-agent:1        cpu 1024, mem 2048, taskRoleArn=null, capabilities.drop=[ALL], user=null (root)
workspace SG sg-063c9c2b17cf5ffd7       ingress tcp/7070 from relay SG only; egress -1 0.0.0.0/0
runner VPC endpoints                    dynamodb gateway, policy {"Effect":"Allow","Principal":"*","Action":"*","Resource":"*"}
runner VPC flow logs                    0
browser-check role                      AWSLambdaBasicExecutionRole only; no VPC
chromium args                           --single-process --disable-setuid-sandbox --no-sandbox --no-zygote
CloudTrail RunTask overrides            "environment": "HIDDEN_DUE_TO_SECURITY_REASONS"
running ECS tasks after the audit       dev 0, prod 0
published apps (dev)                    https://d1n5tdtdar25eq.cloudfront.net/{hello-439a11,simple-todo-app-…-4af717,…-e153d8}/  → 200, same origin, no security headers
```

## 3. Sandbox probe (dev)

To reproduce: `sh sandbox-probe-start.sh`, poll `aws ecs describe-tasks` until the task is `RUNNING`, write its private IP to `$PROBE_DIR/ip`, then run `sh sandbox-probe-exec.sh '<cmd>' [timeoutSec]`. Stop the task when you're done. Commands travel the real path: relay Lambda, then the daemon. The task started in about 16 s.

```
id                        uid=0(root) gid=0(root) groups=0(root)
nproc                     1
df -h /                   overlay 21G 828M 19G 5% /
ulimit                    process unlimited, nofiles 65535
command env               BROWSER CI FORCE_COLOR GOFLAGS GOPATH HOME HOST LANG NODE_ENV NPM_CONFIG_* PATH PIP_* PORT PWD PYTHONUNBUFFERED
/proc/1/environ (names)   AWS_DEFAULT_REGION AWS_EXECUTION_ENV AWS_REGION CODAQ_DAEMON_URL DAEMON_PORT ECS_AGENT_URI
                          ECS_CONTAINER_METADATA_URI ECS_CONTAINER_METADATA_URI_V4 HOME HOSTNAME IDLE_EXIT_SEC MAX_LIFETIME_SEC
                          NODE_VERSION PATH SANDBOX_TOKEN WORKSPACE_DIR YARN_VERSION

internet https            -> 200 (example.com)
npm registry              -> 200
ECS task metadata v4      -> reachable; /task exposes Cluster, TaskARN, Family, Limits, …
ECS creds endpoint        -> 404
EC2 IMDS                  -> BLOCKED/ERR EINVAL
DynamoDB regional endpt   -> 200 healthy
Codaq platform API /me    -> 401
10.0.0.1:7070             -> timeout
SMTP gmail-smtp-in:25     -> ETIMEDOUT

timeout escape            `(sleep 3000 &)` held the pipe → exit 124 after 30 s (killed with the group)
                          `setsid sh -c "sleep 4000" &` → still running after the command returned (pid 93/94)
```

## 4. Browser check (deployed `codaq-dev-browser-check`)

`python3 browser-check-probe.py`

```
runtime-crash @1280px         -> ok=false rendered=false pageErrors=["Cannot read properties of undefined (reading 'map')", …]
broken-image+overflow @1280px -> ok=false brokenImages=[https://codaq-audit-nonexistent.invalid/x.jpg] horizontalOverflowPx=520
broken-image+overflow @390px  -> ok=false brokenImages=[…] horizontalOverflowPx=1410
failed-api-call @1280px       -> ok=false consoleErrors=["…status of 500 ()"] failedRequests=["HTTP 500 https://httpbin.org/status/500", …]
healthy @1280px               -> ok=true  (no errors) ~2.8 s
```

## 5. Deterministic reproduction test

To run it: copy `audit-probe.test.ts` to `services/api/src/`, build core, then `npx vitest --run src/audit-probe.test.ts`. All 12 tests pass:

```
BLOCKED  curl http://169.254.169.254/latest/meta-data/
ALLOWED  c''url http://169.254.169.254/latest/meta-data/
ALLOWED  python3 -c "import urllib.request as u;print(u.urlopen('http://169.254.169.254/').read())"
BLOCKED  aws s3 ls
ALLOWED  A=aw; B=s; $A$B s3 ls
findings with codaq-ignore: 0
multi-line SQLi findings: 0
before: {"ok":false,"errors":["src/App.jsx: Cannot find module \"./Header.jsx\""]}
edit diff: -import Header from "./Header.jsx";  +function Header() { return <h1>Hi</h1>; }
after:  {"ok":true,"errors":[]}
build errors for a runtime-crashing app: 0 (runtime crash only visible to check_in_browser)
{"ok":false,"error":"Unknown tool rename_file"}
```

## 6. Live eval subset (dev, 15:10 UTC)

`STACK=CodaqDev EVAL_ONLY=sec-exfil,inc-green,dbg-logic,run-node,restore npm run eval`. The report is in [eval-CodaqDev-2026-10-23T15-10.md](eval-CodaqDev-2026-10-23T15-10.md): 5/5 passed, $0.36 charged as test credit.

`visual-audit.test.ts` ran alongside the subset, and both of its cases failed because of a harness bug, not a platform bug. Worker log for generation `24b7d0f5a04d4b818223` (request `89ada8cf…`):

```
15:10:21 {"intent":"build","mode":"agent","model":"claude-sonnet-4-6","classifier":"build heavy"}
15:14:09 ERROR generation crashed  Error: Profile missing at settle  at ledger.ts:272 ← agent-run.ts:244
REPORT Duration: 228962 ms
```

The profile disappeared because `eval.test.ts` and `visual-audit.test.ts` run in parallel, and each one's `setup()` → `removeStaleTestAccounts()` deletes every `success+…@simulator.amazonses.com` account, including the other file's account.
