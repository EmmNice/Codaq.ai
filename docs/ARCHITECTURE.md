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

One CDK stack per environment (`CodaqDev`, `CodaqProd`) in `infra/`. Each part of the stack is a
construct in `infra/lib/constructs/` with a single responsibility.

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
3. **Route** the request (Nova Micro classifier, heuristic fallback) — `packages/core/src/router.ts`.
4. **Size** the call: output tokens are capped to what the balance can pay for.
5. **Reserve** the worst-case cost in one conditional DynamoDB transaction. The balance can never
   go negative and concurrent requests can't overspend.
6. **Stream** from Bedrock; a live meter stops the stream if the reservation is used up.
7. **Settle**: charge `RawCost × 3` from Bedrock's reported usage, refund the rest, append a
   ledger entry. A request that fails before producing output costs $0. A crashed worker's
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
- Server-side code execution (running Python/Go/etc. backends) is **not built yet**; those stacks
  are generated for download. When added, it must run in single-use containers with no IAM role
  and no access to platform networks or credentials.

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

Spec: `.kiro/specs/visual-sync-engine/`. Each part has its own capability flag in `infra/config/stages.ts`: `visualEditor`, `figmaImport`, `visualHeal` and `componentDocs`. All four are on for lab and off for dev and prod.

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
