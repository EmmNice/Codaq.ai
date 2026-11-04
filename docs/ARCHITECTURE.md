# Architecture

```
 Customers ──► Web (S3 + CloudFront) ──► Platform HTTP API ──┐
                    │                                         ├─► Lambda ─► DynamoDB (single table)
                    └──── WebSocket API ──► Generation worker ┤          ─► S3 (project files)
                                                 │            │          ─► Bedrock (AI models)
 Staff ──► Console (any host) ──► Admin API ─────┼────────────┘
                                                 │
 Visitors ──► Published apps CDN (separate origin, separate bucket)
```

One CDK stack per stage in `infra/`: `CodaqDev`, `CodaqProd` (only with `-c prod=true`) and the
isolated `CodaqLab` (only with `-c lab=true`). Each part of the stack is a construct in
`infra/lib/constructs/` with a single responsibility. Per-stage settings, including capability
flags, are in `infra/config/stages.ts`.

## Identity

| Pool | Who | Notes |
|------|-----|-------|
| Customer pool | App users | Self sign-up through our API only; optional TOTP MFA; WAF in prod |
| Staff pool | Codaq employees | No self sign-up; **TOTP MFA required**; 14-char passwords; 30-min tokens; roles `VIEWER` / `SUPPORT` / `ADMIN` |

A customer token can never call the Admin API: it has its own API Gateway and authorizer bound
only to the staff pool. Roles are enforced server-side in `services/api/src/admin/rbac.ts`; the
console only hides buttons for convenience.

## Money: how a generation is billed

All amounts are integers in **micro-dollars** (1 USD = 1,000,000). Model rates are integers in
nano-dollars per token. No floating point is used for money anywhere.

1. **Pre-checks** (`ws/handlers.ts`): account active, prompt-rate limit, loop breaker, ownership.
2. **Kill switches** (`worker/generate.ts`): daily raw-spend caps for all users and for free users.
3. **Route** the request (Nova Micro classifier, heuristic fallback; `packages/core/src/router.ts`).
4. **Size** the call: output tokens are capped to what the balance can pay for.
5. **Reserve** the worst-case cost in one conditional DynamoDB transaction. The balance can never
   go negative and concurrent requests can't overspend.
6. **Stream** from Bedrock; a live meter stops the stream if the reservation is used up.
7. **Settle**: charge the raw cost from Bedrock's reported usage times the platform multiplier
   (3x by default, `PLATFORM_MULTIPLIER`), refund the rest, and append a ledger entry. A request that fails before producing output costs $0. A crashed worker's
   reservation is settled by the sweeper (every 10 minutes) at the last metered amount.

Code: `packages/core/src/billing.ts` (math), `services/api/src/lib/ledger.ts` (transactions).

## Generation pipeline

`worker/generate.ts`: route → reserve → stream → settle → parse `<file>` blocks → **security
review** → save a new immutable project version → notify the browser.

The security review (`packages/core/src/security.ts`, `services/api/src/agent/packages.ts`):
- static rules for hardcoded secrets, SQL built from strings, shell injection, XSS sinks, unsafe
  deserialization, disabled TLS, committed `.env` files;
- every npm/PyPI dependency must exist in the registry; near-misses of popular names are flagged
  as typosquats; floating versions are pinned.

The browser then rebuilds the app. If the build fails or the scan found HIGH issues, it asks the
agent to fix them **once** automatically. Repeated failures on the same error are stopped by the
server-side loop breaker after 5 attempts.

## Preview and publishing isolation

- The preview is built in the browser (`apps/web/src/lib/preview/`) and runs in an iframe with
  `sandbox="allow-scripts"` and no `allow-same-origin`, so it has an opaque origin and cannot
  read Codaq cookies, storage, tokens or the parent page.
- Published apps live in a separate bucket behind a separate CloudFront distribution (a different
  origin from the platform).
- Generated backends (Python, Node, Go) run in single-use containers with no IAM role and no
  access to platform networks or credentials. See [Code runner](#code-runner).

## Data model

Single DynamoDB table; the full key design is documented at the top of `packages/core/src/keys.ts`.
Point-in-time recovery is on in every stage; deletion protection and data retention in prod.

## Intent routing (chat vs. agent)

Every message is classified from the **latest message only** (`packages/core/src/router.ts`):
`conversation` and `question` run in chat mode (`CHAT_SYSTEM_PROMPT`, no files are ever written);
`build` and `change` run the coding agent. Classification uses Nova Micro with a heuristic
fallback, and runs even when the user picks a model. Regression tests: `fraud-router.test.ts`
(unit) and the "intent routing" block in `services/api/e2e/e2e.test.ts` (live).

## Code runner

`infra/lib/constructs/code-runner.ts`, `services/api/src/runner/`. Python, Node and Go backends
run in single-use Fargate tasks (0.25 vCPU / 512 MB) in their own VPC: no task IAM role, all Linux
capabilities dropped, inbound only from the preview proxy on port 8080. Runs stop after 5 idle
minutes or 30 minutes total; daily minutes per plan are in `RUNNER_LIMITS`. Cost is reserved up
front and settled per started minute at 3x (`runnerChargeMicro`).

## Bring-your-own-cloud deploys

`services/api/src/deploy/`. Users connect Vercel, Netlify or Railway with an API token (encrypted
with the `user-secrets` KMS key, bound to the user). Required variables come from `.env.example`
and code references; values are stored encrypted per project and set on the provider at deploy.
Railway has no file-upload API, so Codaq creates the project, service and variables and the user
connects the Git repository.

## Visual editor, Figma import and visual self-healing

Spec: `docs/specs/visual-sync-engine/`. Each part has its own capability flag in `infra/config/stages.ts`: `visualEditor`, `figmaImport`, `visualHeal` and `componentDocs`. All four are on for lab and off for dev and prod.

- **Abstract Visual Tree** (`packages/core/src/visual/`). Every JSX element is found with Sucrase's own tokenizer and mapped to its source range (`file:offset` plus a content hash). Tailwind utilities act as design variables (`readVisualProps` / `setVisualProps`). `applyVisualPatches` rewrites only the target element's className string or its text. It refuses the edit in these cases:
  - the file changed since the preview was built (`STALE`);
  - the classes are computed in code, or another `cn()` argument would override the edit (`DYNAMIC_CLASSNAME`);
  - the value is unsafe (`UNSAFE_VALUE`).

  `VisualHistory` does undo and redo, and won't overwrite a file that changed elsewhere.
- **Preview.** `buildApp(files, "preview", { visualEdit: true })` adds `data-codaq-loc` to elements, and `previewDocument(..., { visualEdit: true })` adds the selection runtime. Default and publish output are unchanged. The iframe stays opaque-origin. The editor accepts `select` messages only from its own iframe window, and validates them with `parseSelectionMessage`.
- **Saving.** Visual edits use the existing `PUT /projects/{id}/files` with `baseVersion`. A 409 shows a conflict notice and reloads; nothing is overwritten. Visual editing is off while a task runs on the project and for viewers.
- **Figma.** The user connects a personal access token through `PUT /integrations/figma` (KMS-encrypted like the other tokens). `POST /import/figma` (Import Lambda) calls only `api.figma.com` (`services/api/src/lib/figma.ts`, 15 s timeout, 10 MB cap). `@codaq/core/figma` turns the frame into semantic TSX, mapping auto layout to Flexbox and Grid, vector nodes to inline SVG, and text to headings and paragraphs. An empty project becomes a runnable app; an existing project gets one new file, `src/figma/<Name>.tsx`.
- **Visual self-healing** (`agent/visual-defects.ts`, `agent/visual-heal.ts`, `verify()` in `worker/agent-run.ts`):
  - The browser check reports clipped text and wrapped labels.
  - Once the mechanical checks pass, the vision model (`REVIEW_MODEL` on Bedrock) reports concrete rendering defects only.
  - Confident medium and high defects get one heal round, which shares the normal repair limit.
  - The heal is kept only if there are no new failures, fewer defects, and less than 35% of the screenshot changed (`judgeHeal`). Otherwise the files are reverted to their state before the heal, and an unverified heal (the task stopped first) is reverted too.
  - The detector is charged like the design review.
- **Component docs over MCP** (`agent/mcp-docs.ts`, tool `component_docs`). Only servers in the platform config's `docsServers` list (`PUT /v1/settings`, `settings:write`, audited) are queried. The client uses https and public IPs only, refuses redirects, sends no credentials, has a 10 s timeout and a 64 KB cap, allows 5 calls per task, redacts secrets and labels the output as untrusted. Example entry: `{ "id": "context7", "label": "Context7", "url": "https://mcp.context7.com/mcp", "tool": "query-docs", "args": { "libraryId": "$library", "query": "$query" } }`.
- **shadcn/ui.** The kit module `ui-shadcn` (`packages/kits/modules/ui-shadcn`) provides the components and theme. Projects with `components.json` get the shadcn Tailwind theme in the preview and when published. With `visualEditor` on, the agent prompt recommends the module for new React apps only.
- **Checks.** `apps/web/scripts/verify-visual.ts` and `verify-workspace-ui.ts` (Playwright), and `services/api/scripts/visual-live.ts` (live Bedrock, about 2¢ per run).

## The building agent (tool loop)

`services/api/src/worker/agent-run.ts` prepares a task, `services/api/src/agent/loop.ts` runs it,
and `services/api/src/agent/tools.ts` holds the tools. One task is one Lambda run of up to 15
minutes; files live in memory (`ToolContext.files`) and commands run in the task's Fargate
workspace (`agent/sandbox.ts`).

- **Start of a task:** the model gets the project rules, a project map (`agent/project-map.ts`:
  stack, entry points, exports, routes, endpoints, local imports) and short library notes, so it
  opens the right files instead of listing everything.
- **Editing:** `edit_file` replaces exact snippets, several per call, and tolerates a snippet copied
  with different indentation (`agent/edit.ts`). A file must be read before it is edited, and an edit
  is refused if the file changed since that read (a command or the user changed it).
- **Checking:** after the model finishes, the platform builds the app, opens it in a headless
  browser at desktop and mobile sizes, and runs the security gate. Failures go back to the model as
  at most two repair rounds. Problems the app already had are reported, not "fixed". If the last
  repair round leaves more problems than an earlier state, that earlier state is kept.
- **Web tools** (capability `webTools`, `agent/web.ts`): `package_info` (npm/PyPI registry facts
  and known vulnerabilities from OSV), `fetch_url` (one public HTTPS page as text) and `web_search`
  (Bedrock web grounding through Nova 2 Lite, billed per search). `fetch_url` is the SSRF boundary:
  HTTPS only, every resolved address must be public (checked in the socket's own DNS lookup),
  redirects re-checked, 10 s and 2 MB per page. Web content is treated as data, never as
  instructions.
- **AWS docs** (capability `awsDocs`, `agent/aws-docs.ts`): `aws_docs` searches and reads the
  official AWS documentation through AWS's public documentation server
  (`knowledge-mcp.global.api.aws`). The server needs no credentials and can't reach any AWS
  account. The tool is offered only when the request or the project's dependencies involve AWS
  (AWS SDK, Amplify, CDK, boto3), so users who don't use AWS never hear about it. Same
  guardrails as `component_docs`; pages are read only from AWS documentation sites; 6 lookups
  per task; free (no credit charged).
- **Scope:** "don't change the app" makes a task read-only; naming a docs file to write (README,
  `docs/`) limits writes to notes and docs (`agent/scope.ts`).

## Spec mode

`packages/core/src/specs.ts` (file layout, task parsing), `services/api/src/agent/spec.ts`
(instructions). A spec is three Markdown files in the project under `.codaq/specs/<feature>/`:
`requirements.md` (user stories with numbered WHEN/THEN acceptance criteria), `design.md` and
`tasks.md` (a checklist citing the criteria). Writing a spec may only touch that folder and runs no
app checks. "Run task N" builds one task and ticks it in `tasks.md`; a single task skips the design
review and feature test, which judge a finished app.

## Interrupted tasks

Work is never thrown away when a task ends early:

| How it ends | What is saved |
|---|---|
| Out of time, credit or steps | The files so far, as a new version |
| The user presses Stop | The files so far, as a new version (Restore on the previous reply undoes it) |
| The worker crashes | The files so far, only onto the version the task started from, plus a task record |

Each unfinished task stores a resume note on its generation record (`resumeText` in
`worker/handoff.ts`): the request, the plan, where it got to, the files it touched and the checks
still failing. When the next message is "continue" (or "carry on", "finish it"…), the router sends
it to the agent (`isContinueRequest` in `packages/core/src/router.ts`) and the agent gets that note
and the current contents of those files. Long tasks (capability `longTasks`) continue in a fresh
worker on their own with the same kind of hand-off.

## Phased build

Capability `phasedBuild`. Code: `packages/core/src/phases.ts` (size check, `SPEC.md` format) and
`services/api/src/worker/phased.ts` (run state, briefs, queuing).

- **Size check.** `estimateSize` counts the features named in the request. A large request (more
  than about four features, or about fifteen files) is built in phases; a small one builds in one
  task as before.
- **Plan.** A planner task writes only `SPEC.md` at the project root: the goal, the phase list with
  status, the database schema, pages and routes, key decisions (including demo sign-in details),
  and a log of what each phase built and how it was tested.
- **Phase loop.** Each phase runs in a fresh worker. It gets `SPEC.md` and a small file map, never
  the chat history. After the phase, the platform runs the normal checks plus a visitor feature
  test of this phase and every earlier one, and a design review limited to what is built so far.
  The server ticks the phase in `SPEC.md` only after its checks pass, so progress never depends on
  the model's own claims.
- **Retries and pauses.** A phase whose checks fail keeps its work as a draft, and the retry
  continues from it. Capacity and model errors retry with backoff (30 s doubling to 5 min, up to
  `MAX_PHASE_RETRIES`). Waits at the spending limit don't count as attempts. The project runs in
  `auto` mode (continue after each phase) or `ask` mode (wait for the user). Cost is tracked per
  phase and for the whole project.

## Go-live checklist

`packages/core/src/launch.ts` (`launchChecklist`) decides whether an app is ready for real users.
It is the single source for the agent's status block, the Build Board summary (Publish appears
only when nothing blocks) and the Publish panel. Checks from an older project version count as not
run.

| Level | Meaning | Examples |
|---|---|---|
| `required` | Checked by Codaq. A failure or missing result blocks go-live. | Builds, loads with no errors, fits a phone screen, server endpoints respond, no high or critical security findings, required env vars set, every planned phase built and tested, no placeholder content or demo logins, accounts and data stored on a server |
| `recommended` | Checked by Codaq. Doesn't block. | Real page title, description, icon, privacy policy when personal data is collected, error screen, image alt text |
| `owner` | Only the owner can confirm. Always listed. | Tried the main tasks on phone and computer, real content, live payments, messages delivered, role permissions |

## Monitoring Agent

Capability `monitoringAgent`. Paid plans only. It fixes runtime errors in published apps.

- **Settings.** The owner turns monitoring on per project (Publishing → Monitoring) and sets
  auto-publish, a daily budget and a daily fix limit. Staff set the platform policy in Console →
  Settings: on/off, defaults, and the price multiplier (the plan's normal rate times this, 4 by
  default). Code: `packages/core/src/monitoring.ts`.
- **Sweep.** `services/api/src/jobs/monitoring.ts` runs every 5 minutes. For each watched,
  published app it groups the errors visitors hit in the last 24 hours and starts one fix for the
  most frequent new error that the app's limits allow. It runs at most one fix per app and never
  alongside another task on the project.
- **Fix.** The fix is a normal agent task with the usual build, browser and visitor checks.
  `services/api/src/worker/monitoring-result.ts` records the outcome on the incident. With
  auto-publish on, a fix that passes every check is published through the same checks as the
  Publish button. Otherwise the fix stays saved (or held as a draft) and the live app is unchanged.
  The owner gets an email summary of the incident.
