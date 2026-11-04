The Codaq web app and mobile app use a JSON HTTP API and a WebSocket API. This reference documents them for developers who want to understand or script against their own account.

> **Important:** There are no personal API keys yet. Requests are authenticated with the same short-lived sign-in token the web app uses, the API can change without notice, and automated use is subject to the [rate limits](#rate-limits) and fair-use checks (for example, more than 10 AI messages a minute pauses the account). There's no public API commitment yet.

## Base URLs

Each Codaq service has its own API addresses. The web app reads them from `/config.json` on the site it's served from:

```
GET https://<codaq site>/config.json
```

The relevant fields are the HTTP API URL (all paths in this reference are relative to it), the WebSocket URL, and the sign-in settings (user pool and client IDs).

## Authentication

Sign in with your email and password using the sign-in settings from `config.json`, the same way the web app does. Use the **ID token** you receive:

```
Authorization: Bearer <id token>
```

ID tokens last one hour. Refresh them with the refresh token (valid 30 days). For the WebSocket, pass the ID token as a query parameter: `wss://…/live?token=<id token>`.

Public endpoints that need no token: `POST /auth/signup`, `POST /assistant/chat`, `POST /billing/webhook` (payment provider only) and `POST /db/token` (your app's database secret).

## Requests and responses

Send JSON bodies with `Content-Type: application/json`. Responses are JSON. Amounts of money are integers in **micro-dollars** (`balanceMicro: 4880000` is $4.88) unless the field ends in `Usd`.

Errors from Codaq look like this (requests the gateway refuses itself, such as a missing token or throttling, return only `{ "message": ... }`):

```json
{ "error": "INSUFFICIENT_BALANCE", "message": "You're out of credit. Upgrade your plan to run code.", "details": {} }
```

`error` is a stable code, `message` is written for people, and `details` is optional. A body that fails validation returns `400 VALIDATION_ERROR` with the field errors in `details`. See [Error codes](/docs/developers/error-codes).

## Rate limits

| Scope | Limit |
| --- | --- |
| Whole API | 100 requests per second, bursts of 200 |
| Per account | 120 requests per minute (60 for integrations and deploys, 30 for import and support, 10 workspace invitations) |
| WebSocket connections | 30 per minute per account |
| Publish, deploy, import | 20 per hour each |
| Assistant | 15 per minute and 200 per day per IP |

Going over usually returns `429 RATE_LIMITED` (sign-ups, support requests and hand-offs use `TOO_MANY_SIGNUPS`, `TOO_MANY_TICKETS` and `TOO_MANY`; gateway throttling and WebSocket connection limits return a plain 429). Wait and retry with backoff.

## Example

```bash
TOKEN="<id token>"
API="https://<http api url>"

# Your account, plan, balance and the models you can use
curl -s "$API/me" -H "Authorization: Bearer $TOKEN"

# Your projects
curl -s "$API/projects" -H "Authorization: Bearer $TOKEN"
```

## Reference

- [HTTP API reference](/docs/developers/http-api)
- [WebSocket API reference](/docs/developers/websocket-api)
- [Error codes](/docs/developers/error-codes)
