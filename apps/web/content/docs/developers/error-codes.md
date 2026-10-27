Every error has a stable `error` code and a `message` written for people. This list covers the codes customers can see, grouped by HTTP status.

## 400 Bad request

| Code | Meaning | What to do |
| --- | --- | --- |
| `VALIDATION_ERROR` | The request body or query is missing fields or has wrong values | Check `details` for the fields |
| `INVALID_JSON` | The body isn't valid JSON | Send JSON |
| `WEAK_PASSWORD` | Password doesn't meet the rules | 10+ characters, upper and lower case, a number |
| `DISPOSABLE_EMAIL` | Temporary email domain | Use a permanent address |
| `CONFIRMATION_MISMATCH` | The email typed to close the account doesn't match | Type it exactly |
| `INVALID_USERNAME` | Username doesn't meet the rules | 3–30 lower-case letters, numbers, `-` or `_` |
| `INVALID_PATH`, `FILE_TOO_LARGE`, `TOO_MANY_FILES`, `PROJECT_TOO_LARGE` | A save breaks the [project limits](/docs/billing/limits#projects-and-files) | Remove or shrink files |
| `INVALID_KEY`, `TOO_MANY_VARS` | Environment variable name isn't UPPER_SNAKE_CASE, or more than 100 | Rename, or remove unused ones |
| `MISSING_ENV` | A deploy needs variables you haven't set | Set them under Your cloud → Environment variables |
| `NOT_CONNECTED` | No token for that provider | Connect it on Integrations |
| `TOKEN_REJECTED` | The provider refused the token | Create a new token of the right type |
| `INVALID_REPO`, `NOTHING_TO_IMPORT`, `GIT_HOST_ERROR` | Import problems (`GIT_HOST_ERROR` can also be 502 when GitHub or GitLab fails) | See [Importing](/docs/publishing/import) |
| `BUILD_FAILED`, `NO_WEB_ENTRY`, `INSECURE`, `DOES_NOT_RENDER`, `RUNTIME_ERROR` | Publishing stopped | Fix the build, the security finding or the error shown, then publish again |
| `INVALID_AMOUNT` | Pay-as-you-go amount below $5 or not in whole cents (over $500 returns `VALIDATION_ERROR`) | Choose another amount |
| `NO_SUBSCRIPTION`, `NO_CARD` | Nothing to cancel, resume or remove | |
| `NOTHING_TO_RUN` | The Console found no backend | See [Running backends](/docs/building/running-code) |
| `INVALID_VERSION` | Bad version number | |
| `SELF_INVITE`, `OWNER`, `OWN_WORKSPACE` | Workspace actions that don't apply to you | |

## 401 Unauthorized

| Code | Meaning |
| --- | --- |
| `UNAUTHORIZED` | The token has no user. A missing or expired token is usually refused before it reaches Codaq, with `401 { "message": "Unauthorized" }` and no `error` code. Sign in again or refresh the token. |
| `INVALID_SIGNATURE` | The webhook signature check failed (payment provider only). |
| `SIGN_IN_REQUIRED` | This action needs you to be signed in. |
| `INVALID_CREDENTIALS` | Your app's database secret is wrong. |

## 402 Payment required

| Code | Meaning |
| --- | --- |
| `INSUFFICIENT_BALANCE` | Not enough credit (at least $0.10 is needed to start). Add credit on Plans & credits. |

## 403 Forbidden

| Code | Meaning |
| --- | --- |
| `ACCOUNT_CLOSED` | The account is closed. Support can restore it within 14 days. |
| `ACCOUNT_BLOCKED` | The account is paused or banned. Contact support. |
| `PLAN_REQUIRED` | Your plan doesn't include this; `details.requiredPlan` says which does. |
| `AGENT_NOT_IN_PLAN` | Your plan doesn't include the agent (no plan is like this by default). |
| `PLAN_REQUIRED` | The feature needs a paid plan (for example your own API keys). |
| `BYOK_NOT_SET` / `BYOK_DISABLED` | You chose your own API key, but it isn't added or is turned off. Add or turn it on in Settings → API integration, or choose Auto. |
| `NO_CREDIT` / `INVALID_KEY` | Your own API key is out of credit or was rejected by the provider. Fix it with the provider, or switch to Codaq's models. |
| `PAYG_NOT_AVAILABLE` | Pay as you go is available once you've had a paid plan. Choose a plan first. |
| `MODEL_NOT_IN_PLAN` | The model you chose isn't on your plan. Choose a mode or upgrade. |
| `MODE_NOT_IN_PLAN` | The AI mode you chose isn't on your plan (for example Codaq Max needs Scale). Choose another mode or upgrade. |
| `WORKSPACE_LIMIT`, `MEMBER_LIMIT` (admins and developers), `PROJECT_LIMIT`, `PUBLISH_LIMIT`, `RUN_LIMIT` | A plan limit is reached. |
| `ROLE_FORBIDDEN` | Your workspace role doesn't allow this (for example a Viewer editing, or a Developer publishing). `details.role` and `details.permission` say which. |
| `VIEWER_LIMIT` | The workspace already has 50 viewers. |
| `INVITE_EMAIL_MISMATCH`, `INVITE_UNAVAILABLE` | The invitation is for another email, or the owner's plan no longer allows members. |
| `SIGNUP_BLOCKED` | Sign-ups from your network are blocked for a while. |

## 404 Not found

`PROFILE_NOT_FOUND` (the account is still being set up; refresh in a moment), `PROJECT_NOT_FOUND`, `WORKSPACE_NOT_FOUND`, `INVITE_NOT_FOUND` (expired or withdrawn), `REPO_NOT_FOUND`, `TICKET_NOT_FOUND`, `RUN_NOT_FOUND`, `UNKNOWN_PROVIDER`, `NOT_FOUND`.

## 409 Conflict

| Code | Meaning |
| --- | --- |
| `EMAIL_EXISTS` | That email already has an account, or a sign-up is in progress. |
| `RECENTLY_DELETED` | The email belonged to an account closed in the last 14 days. |
| `USERNAME_TAKEN` | Someone else has that username. |
| `VERSION_CONFLICT` | The project changed since you loaded it. Reload. |
| `ALREADY_SUBSCRIBED` | You're already on that plan and interval, and it's active (even if renewal is cancelled). Use Keep my plan instead. A past-due plan can be bought again. |
| `ALREADY_MEMBER` | That person is already in the workspace. |
| `TOO_MANY_CONCURRENT` | Too many tasks or runs at once for your plan. Wait for one to finish. |
| `TICKET_CLOSED`, `TICKET_FULL`, `INVALID_STATUS` | Support request state. |

## 413, 429, 5xx

| Code | Status | Meaning |
| --- | --- | --- |
| `PAYLOAD_TOO_LARGE` | 413 | The request is too big. |
| `REPO_TOO_LARGE` | 413 | The repository is too big, or has too many files, to import. |
| `RATE_LIMITED` | 429 | Too many requests. Wait and try again. |
| `TOO_MANY_SIGNUPS`, `TOO_MANY_TICKETS`, `TOO_MANY` | 429 | Daily or hourly limits for sign-ups, support requests or hand-offs. |
| `INTERNAL` | 500 | Something went wrong on our side. Try again; contact support if it continues. |
| `PROVIDER_ERROR`, `BAD_ARCHIVE`, `RUN_START_FAILED` | 502 | A provider or container failed. Try again. |
| `FEATURE_DISABLED` | 503 | That part of Codaq is briefly unavailable for maintenance; the message says which. |
| `PAYMENTS_NOT_CONFIGURED` | 503 | Payments aren't available yet on this service. |

## Task errors (WebSocket)

| Code | Message |
| --- | --- |
| `CAPACITY` | Codaq is at capacity right now. Please try again later. |
| `FREE_CAPACITY` | Free capacity for today is used up. |
| `CONTENT_BLOCKED` | The request was blocked by the safety screen. |
| `INVALID_MODEL` | That model isn't available right now. Choose another model or Auto. |
| `ACCOUNT_FLAGGED` | More than 10 messages to the AI in a minute; the account is paused for review. |
| `LOOP_DETECTED` | The same error keeps coming back; Codaq stopped trying to fix it. |
| `AGENT_ERROR` | The build ran into a problem and was stopped. You were only charged for the work completed. |
| `TASK_INTERRUPTED` | The task was stopped before it finished. You were only charged for the work completed. |
