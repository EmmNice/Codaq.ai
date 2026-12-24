This page describes the protections that exist in Codaq today and how long data is kept. It doesn't replace a formal privacy policy or terms of service.

## Your account

- Passwords are never stored by Codaq, and sign-in uses a secure protocol in which the password itself isn't sent to the server.
- Optional two-factor authentication with an authenticator app. See [Signing in and account security](/docs/account/sign-in-and-security).
- Sessions last up to 30 days. **Sign out of all devices** revokes them all.
- Sign-up is protected against disposable emails, duplicate accounts and bulk sign-ups from one network. Known bad IP addresses are blocked, and each address is limited to 300 sign-in requests per 5 minutes.
- Closed accounts can't sign in or use the API, even with a session that hasn't expired.

## Your code and the workspace

- The agent works in a single-use container that has no access to your Codaq account or to Codaq's cloud infrastructure (it has no cloud credentials, and cloud metadata endpoints are blocked).
- On the live service the workspace has no open internet access: package registries (npm, PyPI, Go modules) are reached through a filtering proxy, and other outbound connections are blocked.
- Commands that try to reach metadata services, open listeners or run cloud and container tools are refused.
- Every file the agent writes is scanned for leaked keys (cloud provider, GitHub, Slack, Stripe, OpenAI and private keys), hard-coded passwords, SQL and shell injection, `eval`, unsafe HTML, insecure cookies, disabled TLS checks, weak password hashing and more. Serious findings make the agent fix them, and block publishing.
- Your files and account data are stored encrypted in our cloud infrastructure, with point-in-time recovery.

## Secrets

- API keys and environment variables are encrypted. The encryption is tied to your account and project, so a value copied elsewhere can't be decrypted.
- Values are never shown again in full, are never sent to AI models, and are masked in command output.
- Hosting and Git tokens you connect are encrypted the same way.

See [API keys and environment variables](/docs/building/secrets-and-env).

## AI safety

- Messages are screened by a safety filter that blocks prompt attacks aimed at Codaq's instructions or your secrets, blocks abusive content, and masks credentials and card numbers. If the screening service is unavailable, messages are allowed through rather than blocking your work.
- Messages that try to override Codaq's instructions are answered in chat and never reach the agent.
- Your prompts and code are sent to the AI model chosen for each request.

## Published apps

Published apps are served from a separate domain and storage from the Codaq platform, so an app can't read your Codaq session. Apps are public to anyone with the link. Don't put secrets in front-end code.

## Payments

Card details are handled by our payment provider and never reach Codaq. Codaq keeps only a reusable token, the card brand, the last 4 digits and the expiry date, and has the card removed when you remove it or your account is permanently deleted.

## How long data is kept

| Data | Kept |
| --- | --- |
| Your account, projects and versions | Until you delete them or close your account |
| A closed account | 14 days, then permanently deleted |
| Support assistant conversations | 30 days |
| Support requests | 2 years |
| Unfinished sign-ups | Up to 7 days |
| The credit ledger (charges and payments) | Kept after account deletion, as a financial record |
| Audit log of account and billing actions | 400 days |

## Access by our team

Only Codaq team members who need it can access account details, using a separate sign-in with two-factor authentication. Every action they take on an account is recorded with the person and their reason.

## Reporting a security problem

Email security@getcodaq.com. Please don't post details publicly until we've had a chance to fix it.
