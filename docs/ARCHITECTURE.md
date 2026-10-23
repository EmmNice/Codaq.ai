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
7. **Settle**: charge `RawCost × 2.5` from Bedrock's reported usage, refund the rest, append a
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
