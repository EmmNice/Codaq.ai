All paths are relative to the HTTP API URL. Every endpoint needs `Authorization: Bearer <id token>` unless it says otherwise. See [API overview](/docs/developers/api-overview) for authentication, errors and rate limits.

## Account

| Method and path | Body or query | Returns | Notable errors |
| --- | --- | --- | --- |
| `POST /auth/signup` (no auth) | `email`, `password` (10–128), optional `name`, `replaceDeleted` | `userConfirmed`, `delivery`, `destination` | `DISPOSABLE_EMAIL`, `EMAIL_EXISTS`, `RECENTLY_DELETED`, `TOO_MANY_SIGNUPS`, `WEAK_PASSWORD` |
| `GET /me` | | Profile: `sub`, `customerId`, `email`, `name`, `firstName`, `lastName`, `username`, `plan`, `status`, `balanceMicro`, `periodCreditsMicro`, `purchasedMicro`, `currentPeriodEnd`, `models[]`, `limits` | `PROFILE_NOT_FOUND` |
| `PUT /me` | Any of `name`, `firstName`, `lastName`, `username` | The saved values | `INVALID_USERNAME`, `USERNAME_TAKEN` |
| `GET /me/username?u=` | | `available`, `reason` | |
| `PUT /me/onboarding` | `step` and the welcome answers | `ok`, `step` | `USERNAME_TAKEN` |
| `GET /me/ledger` | | `entries[]`: last 50 credit entries (`kind`, `amountUsd`, `modelId`, tokens, `createdAt`) | |
| `DELETE /me` | `confirmEmail`, optional `cancelRenewal` (default false) | `purgeAfter` | `CONFIRMATION_MISMATCH`, `ACCOUNT_BLOCKED` |

In `GET /me`, each entry in `models` has `id`, `label`, `provider`, `tier`, `available` (your plan includes it) and `minPlan` (the cheapest plan that does).

## Projects

| Method and path | Body or query | Returns | Notable errors |
| --- | --- | --- | --- |
| `GET /projects` | | `projects[]` with your `role` | |
| `POST /projects` | `name`, optional `description`, `workspaceId` | `201` `project` | `PROJECT_LIMIT` |
| `GET /projects/{projectId}` | | `project`, `files` (path → content) | `PROJECT_NOT_FOUND` |
| `PUT /projects/{projectId}/files` | `files` (path → content), optional `baseVersion` | `version` | `VERSION_CONFLICT`, `INVALID_PATH`, `FILE_TOO_LARGE`, `TOO_MANY_FILES`, `PROJECT_TOO_LARGE` |
| `GET /projects/{projectId}/generations` | | `generations[]`: the 30 most recent AI tasks, oldest first (no paging) | |
| `POST /projects/{projectId}/restore/{version}` | | `version` (the new version) | `INVALID_VERSION` |
| `PUT /projects/{projectId}/settings` | `hideBadge`, `rules` or `workspaceId` (owner only) | Saved values, `republishNeeded` | `PLAN_REQUIRED`, `ROLE_FORBIDDEN` |
| `DELETE /projects/{projectId}` | | `ok`, `database` | `OWNER_ONLY` |
| `POST /projects/{projectId}/publish` | | `url`, `slug` | `PUBLISH_LIMIT`, `BUILD_FAILED`, `NO_WEB_ENTRY`, `INSECURE`, `DOES_NOT_RENDER`, `RUNTIME_ERROR` |
| `GET` / `PUT /projects/{projectId}/env` | `PUT`: `vars` (name → value, or `null` to delete) | `GET`: `vars[]` (`key`, `required`, `hint`, `set`, masked `preview`; full values are never returned). `PUT`: `keys` | `INVALID_KEY`, `TOO_MANY_VARS` |

## Console runs

| Method and path | Returns | Notable errors |
| --- | --- | --- |
| `GET /projects/{projectId}/runs` | `run` (the active run, or `null`) and `dailyMinutes` | |
| `POST /projects/{projectId}/runs` | `201` `run` | `RUN_LIMIT`, `NOTHING_TO_RUN`, `INSUFFICIENT_BALANCE`, `TOO_MANY_CONCURRENT`, `RUN_START_FAILED` |
| `GET /projects/{projectId}/runs/{runId}` | `run` (with its status and, while running, `previewUrl`) and its output | `RUN_NOT_FOUND` |
| `POST /projects/{projectId}/runs/{runId}/stop` | `run` (stopping a run that already ended just returns it) | `RUN_NOT_FOUND` |

## Workspaces

| Method and path | Body | Returns | Notable errors |
| --- | --- | --- | --- |
| `GET /workspaces` | | `workspaces[]` | |
| `POST /workspaces` | `name` (1–60) | `201` `workspace` | `PLAN_REQUIRED`, `WORKSPACE_LIMIT` |
| `PUT /workspaces/{workspaceId}` | `name` to rename, or `member` + `role` (`admin`, `developer`, `viewer`) to change someone's role | `ok` (and `role`) | `WORKSPACE_NOT_FOUND`, `ROLE_FORBIDDEN`, `OWN_ROLE`, `MEMBER_LIMIT` |
| `DELETE /workspaces/{workspaceId}` | | `ok` | `WORKSPACE_NOT_FOUND` |
| `GET /workspaces/{workspaceId}/members` | | Your `role`, `members[]` with roles, pending invitations (Owner and Admin only), `limits.seats`, `limits.viewers` | |
| `POST /workspaces/{workspaceId}/invites` | `email`, optional `role`: `admin`, `developer` (default) or `viewer` | `201` `inviteId`, `role`, `expiresAt`, `emailed`, `link` if not emailed | `PLAN_REQUIRED`, `SELF_INVITE`, `ALREADY_MEMBER`, `MEMBER_LIMIT`, `VIEWER_LIMIT`, `ROLE_FORBIDDEN` |
| `DELETE /workspaces/{workspaceId}/invites/{inviteId}` | | `ok` | |
| `DELETE /workspaces/{workspaceId}/members/{memberSub}` | | `ok` | `OWNER` |
| `POST /invites/preview` | `token` | The workspace, inviter and `role` | `INVITE_NOT_FOUND` |
| `POST /invites/accept` | `token` | `workspace` | `INVITE_EMAIL_MISMATCH`, `OWN_WORKSPACE`, `INVITE_UNAVAILABLE` |

## Integrations, deploys and import

| Method and path | Body | Returns | Notable errors |
| --- | --- | --- | --- |
| `GET /integrations` | | Connected providers (never the token) | |
| `PUT /integrations/{provider}` | `token` | `provider`, `account`, `tokenHint` | `UNKNOWN_PROVIDER`, `TOKEN_REJECTED` |
| `DELETE /integrations/{provider}` | | `ok` | |
| `POST /projects/{projectId}/deploy/{provider}` | | `url`, `dashboardUrl`, `mode` (`source`, `static` or `setup-only`) | `NOT_CONNECTED`, `MISSING_ENV`, `TOKEN_REJECTED`, `PROVIDER_ERROR` |
| `GET /import/git/{provider}/repos` | | `repos[]` | `NOT_CONNECTED` |
| `POST /import/git` | `provider` (`github` or `gitlab`), `repo`, optional `ref`, `name` | `201` `project`, `imported`, `skippedCount`, `skippedSummary`, `source` | `INVALID_REPO`, `REPO_NOT_FOUND`, `TOKEN_REJECTED`, `REPO_TOO_LARGE`, `NOTHING_TO_IMPORT`, `BAD_ARCHIVE`, `GIT_HOST_ERROR` |

`provider` for deploys is `vercel`, `netlify` or `railway`; for integrations it can also be `github` or `gitlab`.

## Billing

| Method and path | Body or query | Returns | Notable errors |
| --- | --- | --- | --- |
| `GET /billing` | | `paymentsEnabled`, `subscription` (plan, interval, status, amount, `currentPeriodEnd`, `cancelAtPeriodEnd`, card brand and last 4), `payg` (`available`, `minUsd`, `maxUsd`, `presetsUsd`, `purchasedMicro`, `currency`) | |
| `GET /billing/quote?plan=&interval=` | `plan`: `PRO`, `SCALE`, `TEAM`; `interval`: `month`, `year` | `currency`, `amountMinor`, `usdRate` | |
| `POST /billing/checkout` | `plan`, `interval` | `url` (secure checkout page), `reference` | `ALREADY_SUBSCRIBED`, `PAYMENTS_NOT_CONFIGURED`, `ACCOUNT_BLOCKED` |
| `POST /billing/topup` | `amountUsd` (5–500, whole cents) | `url`, `reference` | `INVALID_AMOUNT`, `PAYG_NOT_AVAILABLE`, `PAYMENTS_NOT_CONFIGURED` |
| `POST /billing/verify` | `reference` | `status` and the billing view | `NOT_FOUND` |
| `POST /billing/cancel` | | The billing view | `NO_SUBSCRIPTION` |
| `POST /billing/resume` | | The billing view | `NO_SUBSCRIPTION`, `NO_CARD` |
| `POST /billing/card/remove` | | The billing view | `NO_CARD` |
| `POST /billing/webhook` | Payment provider events, signed by the provider | `received` | `INVALID_SIGNATURE` |

`amountMinor` is in the currency's smallest unit (cents, kobo and so on).

`payg.available` is `true` once the account has, or has had, a paid plan. For other accounts `POST /billing/topup` returns `403 PAYG_NOT_AVAILABLE` ("Pay as you go is available once you've had a paid plan.").

`POST /billing/checkout` for the plan you already have, while it's active (even if renewal is cancelled), returns `409 ALREADY_SUBSCRIBED`; use `POST /billing/resume` to keep a cancelled plan. A past-due plan can be bought again, to pay with another card.

## Support

| Method and path | Body | Returns | Notable errors |
| --- | --- | --- | --- |
| `POST /assistant/chat` (auth optional) | `sessionId` (8–64 characters), `turns[]` of `{ role, text }` with role `user` or `assistant` (1–20 turns, 2,000 characters each) | `reply`, `topic`, `needsHuman`, `handoff` (`available`, `reason`) | `RATE_LIMITED` |
| `POST /assistant/handoff` | `sessionId`, `topic`, `turns` | `201` `ticket` (`id`, `ref`) | `SIGN_IN_REQUIRED`, `PLAN_REQUIRED`, `TOO_MANY` |
| `GET /support/tickets` | | Your tickets, categories, priorities | |
| `POST /support/tickets` | `subject` (4–140), `body` (10–8,000), `category`, optional `priority` (`low`, `normal`, `high`), `projectId`, `context` | `201` `ticket` | `TOO_MANY_TICKETS` |
| `GET /support/tickets/{ticketId}` | | The ticket and messages | `TICKET_NOT_FOUND` |
| `POST /support/tickets/{ticketId}/messages` | `body` | The ticket | `TICKET_CLOSED` (resolved or closed), `TICKET_FULL` |
| `POST /support/tickets/{ticketId}/status` | `status`: `closed` (close an open request; resolved and closed requests can't be reopened, start a new one) | The ticket | `INVALID_STATUS` |

## Your app's database

`POST /db/token` (no sign-in) with `projectId`, `secret` (your app's `CODAQ_DB_SECRET`) and optional `host` returns a database password valid for 15 minutes. Limited to 60 requests a minute per IP and 120 per project. A wrong secret returns `401 INVALID_CREDENTIALS`. The helper the agent writes (`server/db.js`) calls this for you.
