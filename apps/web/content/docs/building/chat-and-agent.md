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

## The agent on Free

Free includes the agent, so you can try real builds before you pay. On Free the agent always builds with OpenAI GPT-OSS 120B and has a smaller step budget per task than paid plans, which suits small and medium apps. It uses your $5 sign-up credit like any other task. The model you pick on Free (Amazon Nova, Llama or OpenAI gpt-oss) is used for chat. Paid plans build with stronger models, take on bigger tasks, and get the design review before a task finishes.

## Secrets in chat

If your message contains something that looks like a password, API key or card number, Codaq removes it before any model sees it and tells you. Use the secure key box or environment variables instead; see [API keys and environment variables](/docs/building/secrets-and-env).
