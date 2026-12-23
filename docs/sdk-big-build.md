# Claude Agent SDK "big build" mode: analysis and design note

Status: the engine is written (`services/api/src/agent/sdk/`) and unit-tested for eligibility,
disk sync, file permissions and instructions. It is **not wired in**, has **never run against the
real SDK**, and `sdkBigBuild` is off everywhere. This note was approved before it was written, so
please read it and say what should change.

## Step 1: analysis, with corrections to the proposed grouping

There are 39 tools in `agent/tools.ts`.

**Group A is partly wrong.** These look generic but carry Codaq rules, so they stay:

| Item | Why it isn't a plain built-in |
| --- | --- |
| run_command, start_server, http_request, server_logs | Run in the isolated Codaq sandbox with the project's secrets. An SDK shell would run beside the API key |
| delete_file, rename_file | Permission rules (deleting user files, renaming migrations) |
| write_file, edit_file | Read-before-edit, read-only requests, placeholder checks, permission rules. The SDK's Write/Edit replace them, so these checks must move to hooks. Permission and read-only rules have; placeholder and read-before-edit checks have **not** |
| update_plan | Feeds the Build Board |
| ask_user, request_secret | Talk to the editor. Secrets never reach the model |
| web_search, fetch_url | Billed per search; fetch has SSRF protection |
| git_status | The diff review that counts as verification evidence |
| loop.ts | Not just a loop: budget, metering, deadline, Stop, steering messages, repair and security rounds, keep-best restore, model fallback, repeated-failure stop |

Only list_files, read_file, read_files and search_files are clean replacements. repo_map is kept
because it saves tokens.

**Group B** is right, except that the backend health check and visual defect detection are checks
the platform runs, not tools.

**Missing from B and C:** previews and checkpoints, safe drafts, Build Board events, live steering,
phased builds (SPEC.md), long-task hand-off, visitor feature test, design review, visual healing,
brand kit, business-details question, deployment status, attachments, crash-safe metering and the
sweeper, input screening, secret redaction, dependency vetting, consistency checks, BYOK.

**Depends on the in-memory project map and S3 versions:** every file tool, permission rules
(`startFiles`), the security gate, build and backend checks, feature test, preview checkpoints,
sandbox sync (`syncWorkspace`/`syncBack`), `saveVersion` (with expected-version conflict check),
history and revert.

## Step 2: design

**Files.** At task start the map is written to the container disk. After the agent's edits it is read
back into the same map, so `saveVersion` and every check work unchanged. Agent settings files are
never written from a project. Done in `disk.ts` and `engine.ts`.

**Container.** One Fargate task per build (start with 1 vCPU, 2 GB; Anthropic suggests about 1 GiB).
The worker Lambda reserves credit and starts the task; the task runs the existing agent-run steps
with the SDK in place of `runAgentLoop`. Stop: poll the cancel flag and abort; ECS StopTask as a
backstop. Hard deadline in the task, and the sweeper settles tasks that die. **Not built.**

**Credits.** Reserve first. Give the SDK `maxBudgetUsd` = reserved amount ÷ markup, less the cost of
reviews and workspace time. Settle from the token counts using Codaq's own price table, not the
SDK's cost estimate. Check daily caps before the run and between repair rounds. The engine enforces
`maxBudgetUsd` and reports the SDK's estimate; **settlement and cap checks are not built.**

**Permissions.** Codaq tools are served in-process and call `runTool`, so their rules apply as now.
The SDK keeps only Read, Write, Edit, Glob, Grep, Skill and TodoWrite. A PreToolUse hook confines
them to the project and applies the same approval rules to Write and Edit. Bash is off.

**Verification.** After the agent stops, the platform runs its own checks (`verify`) and sends
failures back, up to three rounds. **The adapter that calls the existing checks is not built.**

**Instructions.** `instructions.ts` takes only Codaq's sections from the current prompt (building
blocks, deployment, security, conventions, permissions, scope, honesty, confidential suppliers) and
loads design guidance as a skill. Nigeria defaults and payment rules should be checked for coverage.

**Plan gating.** `usesSdkBuild`: flag on, Team plan, Codaq Max, Claude model, heavy new build, not
BYOK. Everyone else keeps the current loop. **Not yet called by the worker.**

**Authentication and branding.** API key only, never claude.ai login. Say "Claude" or "Powered by
Claude", never "Claude Code".

**Cost per big build (an estimate from assumptions, not a measurement).** Assume 200 model calls,
16M cached-input tokens, 1.5M cache writes, 0.4M output tokens:

| Model | Raw cost | Charged at 3x |
| --- | --- | --- |
| Fable 5.2 | about $34 | about $103 |
| Opus 5.6 | about $19 | about $56 |
| Sonnet 5.6 | about $9 | about $28 |

Real runs could easily be half or double. The markup covers cost only if settlement uses real token
counts and free repair rounds stay capped. A $103 Fable build is about 40% of Team's $250 monthly credit.

## Still to build before it can run
1. Container job entry point, ECS task definition and IAM.
2. Worker dispatch, `usesSdkBuild`, verification adapter.
3. Settlement, daily-cap checks, cancellation, crash recovery, Build Board events.
4. Placeholder-write and read-before-edit checks as hooks.
5. A real run on the lab stage.

## Step 4: test projects (not run)
1. **Money transfer:** sign-up and PIN, wallets, double-entry ledger, transfers that can't overdraw
   or run twice, history, admin panel with freeze and audit log.
2. **Marketplace:** vendors, listings, cart, checkout with verified payments, payouts, roles.
3. **School system:** admin, teacher, student and parent roles, classes, attendance, grades, fees.

For each, record: task success, build pass, raw cost, time, and what a reviewer still had to fix.
Set a spending limit before the first run. Don't remove anything (Step 5) until you've compared them.
