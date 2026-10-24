Codaq answers in one of two ways, and picks between them for each message.

## Chat

Questions, explanations, plans and small talk get a written reply. Nothing in your project changes and no workspace is started, so chat is cheap. Replies are capped at about 1,500 tokens of output.

Examples: "what's the best way to add sign-in?", "explain what this file does", "can you deploy to Vercel?".

## The agent

Requests to build, change, fix, test or deploy go to the agent, which works on your project files in an isolated workspace. See [How the agent works](/docs/building/how-the-agent-works).

Examples: "build a landing page for my bakery", "add a contact form", "the cart total is wrong, fix it".

## How Codaq decides

A small model classifies each message. It looks at your message, your previous message and the end of Codaq's last reply, so follow-ups work: answering a question Codaq asked, or saying "yes, do it" to an offer, starts building. A change request on a project with no files is treated as a new build; a deploy request with no files gets a clarifying question.

Messages that try to override Codaq's instructions are answered in chat and never reach the agent.

## Free is chat only

On the Free plan every message is answered in chat. If you ask for a build, Codaq replies: "Building and changing apps uses the Codaq agent, which is on Pay as you go and every paid plan. On Free you can chat: ask questions and plan your app. Upgrade to have the agent build it." Pay as you go also includes the agent. You can still edit files yourself, preview, publish (up to 3 apps) and import code on Free.

## Secrets in chat

If your message contains something that looks like a password, API key or card number, Codaq removes it before any model sees it and tells you. Use the secure key box or environment variables instead; see [API keys and environment variables](/docs/building/secrets-and-env).
