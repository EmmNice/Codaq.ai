You can deploy a project to your own Vercel, Netlify or Railway account. Codaq creates the project there, sets your environment variables and starts the deploy. You need the provider's API token.

## 1. Connect a provider

Open **Integrations**, pick the provider and paste a token. Codaq checks the token straight away and stores it encrypted; it's never shown again.

| Provider | Where to create a token | Which token works |
| --- | --- | --- |
| Vercel | vercel.com → Account Settings → Tokens → Create | Any scope: your personal account or a team (Codaq deploys into that team). Pick no expiry or a long one. |
| Netlify | app.netlify.com → User settings → Applications → Personal access tokens → New access token | A personal access token |
| Railway | railway.com → Account Settings → Tokens → Create | An account token (choose "No workspace") or a workspace token. Project tokens don't work. |

If a token is refused you'll see, for example, "Vercel rejected the token. Check that it is valid and has access." or, on Railway, "That's a project token. Create an account or workspace token at railway.com/account/tokens."

## 2. Set environment variables

In the project, open **Publish → Your cloud → Environment variables** and add what the app needs. Codaq won't deploy if variables listed in the project's `.env.example` are missing ("Set these variables before deploying: …"). Variables that are only used in the code are listed but not checked. See [API keys and environment variables](/docs/building/secrets-and-env).

## 3. Deploy

On **Your cloud**, choose the provider and **Deploy**. Only the project owner can deploy.

| Provider | What Codaq does |
| --- | --- |
| Vercel | Uploads the source. If the project has a build script, Vercel builds it ("Vercel is building your app. It's usually live within a minute."); otherwise the ready-built static app is uploaded. Works for React apps, Next.js and Node apps with a build script. |
| Netlify | Uploads the ready-built static web app. |
| Railway | Creates the project and service and sets the variables (**Project set up**). Connect your Git repository to the service once in Railway to deploy the code. |

Deploying again updates the same project at the provider.

## Limits

Up to 20 deploys per hour per account. Before it deploys, the agent can check readiness for you ("check this is ready to deploy"); it builds the project and looks for missing variables and leaked keys, but it never deploys by itself.

## Disconnecting

Remove a provider on **Integrations**. Codaq forgets the token; projects already created at the provider stay there.
