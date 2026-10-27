Codaq is an AI app builder. You describe the app you want in plain words, and Codaq writes the code, runs it, checks it in a real browser and shows it to you live. When you're happy with it you can publish it to a public address, deploy it to your own hosting, or download the source code. The code is yours.

## How it works

Everything happens in a **project**. A project is a set of files (React for web apps, plus an optional Python, Node or Go backend) with a full history of versions.

When you send a message, Codaq first decides what kind of request it is:

- **A question or a plan** ("what stack should I use?", "can you add payments later?") gets a written answer. Nothing in your project changes.
- **A build or a change** ("build a booking site for my salon", "make the header sticky") goes to the **Codaq agent**. The agent plans the work, writes and edits files, runs commands in an isolated workspace, opens the app in a headless browser to check it, and repairs what it finds before it reports back.

Every change the agent makes is saved as a new version, so you can always go back. See [How the agent works](/docs/building/how-the-agent-works).

## What you can build

| Kind of app | Live preview | Run in the Console | Deploy |
| --- | --- | --- | --- |
| React web apps (JavaScript or TypeScript, Tailwind, React Router) | Yes | No (it runs in the preview) | Codaq hosting, Vercel, Netlify |
| Plain HTML, CSS and JavaScript sites | Yes | No | Codaq hosting |
| Python APIs (FastAPI, Flask) | No | Yes | Railway (project setup only) |
| Node.js APIs (Express, Fastify, Koa, Hono) | No | Yes | Vercel (needs a build script), Railway (setup only) |
| Go APIs (net/http, Gin, Echo) | No | Yes | Railway (setup only) |
| Next.js | No | No | Vercel builds it |
| Django, Vue, Java, Kotlin, Rust | No | No | Download only |

Not available yet: building native mobile apps. Custom domains for apps published on Codaq are available on paid plans. Codaq can work on your GitHub and GitLab repositories and open pull requests (see [Working on GitHub and GitLab repositories](/docs/publishing/github-and-gitlab)). A companion mobile app for iOS and Android covers the core build loop (chat, preview and publish) for your existing account.

## What it costs

Every account starts with **$5 of free AI credit**, no card needed. AI work is paid from credit: each request is charged by the tokens it uses, plus workspace time when the agent builds. Paid plans add monthly credit and unlock the agent, stronger models and team features. Subscribers can top up with extra credit if a month's credit runs out. See [Plans and what they include](/docs/billing/plans) and [Credits and how usage is charged](/docs/billing/credits-and-usage).

> **Note:** The agent is included on every plan. On Free it builds with OpenAI GPT-OSS 120B and a smaller step budget per task, paid from your $5 of credit.

## Next steps

- [Build your first app](/docs/getting-started/quickstart)
- [Writing good requests](/docs/getting-started/writing-prompts)
- [AI models and Auto](/docs/building/ai-models)
