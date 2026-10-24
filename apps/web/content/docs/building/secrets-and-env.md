Apps often need keys for services such as Stripe, an email provider or an AI API. Codaq keeps those out of your code and out of the chat.

> **Important:** Never paste an API key, password or card number into the chat. Codaq strips anything that looks like one from your message before a model sees it, but the safest key is one that was never typed there.

## When the agent needs a key

The agent asks with a secure box showing the variable name (for example `STRIPE_SECRET_KEY`), what it's for and, often, where to get it. Paste the value and save. The value:

- is stored encrypted with the project's environment variables;
- is never sent to the AI model, and is shown as `[REDACTED]` if it appears in command output;
- is loaded into the workspace so the agent can test with it.

You can skip the box; the agent then carries on without it. In autonomous mode the box isn't shown and you'll need to add the key yourself.

## Environment variables

In a project, open **Publish**, then the **Your cloud** tab, to reach **Environment variables**. There you can add, change or remove variables.

- Names must be `UPPER_SNAKE_CASE`, for example `RESEND_API_KEY`.
- Up to 100 variables per project, each up to 8,000 characters.
- Values are encrypted with AWS KMS and tied to your account and project, and are never shown in full again (only a masked hint).
- Only the project owner can see or change them.

Variables are passed to Console runs, to agent workspaces and to deploys on Vercel, Netlify and Railway. A deploy stops with "Set these variables before deploying: …" if the app needs variables you haven't set.

Apps published on Codaq hosting are static front-ends: environment variables aren't available to them, and anything a browser app contains is visible to its visitors. Keep secret keys in a backend.

## Never commit a .env file

The agent won't write a real `.env` file, and Codaq's security check flags any `.env` file with values as a serious problem. If one gets into your project, delete it and change the keys in it.
