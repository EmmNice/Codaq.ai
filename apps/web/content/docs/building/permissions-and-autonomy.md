By default the agent asks before it does things that are hard to undo or risky. You can let it carry on without asking with **autonomous mode**.

## When the agent asks

| Situation | What you see |
| --- | --- |
| Deleting a file that existed before the task | Delete *path* |
| Rewriting most of a file you had (60% or more of a file with at least 80 lines) | Rewrite most of *path* |
| Adding a rarely used or unknown package (fewer than 5,000 weekly downloads on npm or PyPI) | Add an uncommon package: … |
| Writing code that deletes database data (DROP, TRUNCATE, DELETE FROM) | Write a data-destroying migration in *path* |
| Commands such as resetting a database, force-pushing or `git reset --hard` | Run a command that may … |
| A judgement call the agent wants you to make | The agent's own question |

Uncommon packages are flagged because little-used or misspelled packages are a common way malicious code gets into projects. Well-known packages and families such as `@types/*`, `@radix-ui/*` and `@tanstack/*` don't ask.

Choose **Allow** or **Don't allow**. If you don't answer within about two minutes (less near the end of a task, or straight away if Codaq isn't open to receive the request), the request counts as denied and the agent works around it.

## Questions and API keys

The agent can also ask you a question with 2 to 4 options, or ask for an API key in a secure box (see [API keys and environment variables](/docs/building/secrets-and-env)). An unanswered question lets the agent decide.

## Autonomous mode

Turn it on in the agent panel (**Autonomous** instead of **Ask first**) or in **Settings → AI & agent**. The setting is saved on this device.

In autonomous mode:

- permission requests are approved automatically and shown as "Auto-approved (autonomous mode): …";
- questions are decided by the agent and shown as "Decided without asking (autonomous mode): …";
- requests for API keys are skipped ("Skipped asking for NAME (autonomous mode). Add it under Environment variables.").

Use it when you trust the direction and want to step away. You can always restore an earlier version afterwards.
