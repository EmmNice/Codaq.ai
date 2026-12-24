The agent is how Codaq builds and changes apps. It's available on Plus, Scale and Team, and on Pay as you go for accounts that have had a paid plan.

## What happens in a task

1. **Budget and start.** Codaq sets aside credit for the task (see below) and picks a model.
2. **Plan.** The agent reads your project and writes a short plan, shown at the top of the agent panel.
3. **Work.** It writes and edits files and runs commands in an isolated Linux workspace with Node 22, Python 3 and Go. Each step appears in the panel.
4. **Check.** When it thinks it's done, Codaq checks the result: it builds the app, opens it in a headless browser on desktop and phone sizes, reviews the design from screenshots and tests the backend if there is one.
5. **Repair.** If the checks find problems, the agent gets up to two repair rounds ("Repair round 1 of 2").
6. **Save and settle.** The files are saved as a new project version and you're charged for what the task actually used. The rest of the set-aside credit goes back to your balance.

## What the agent can do

The agent works with tools. You'll see them in the step list:

- read, search, write, edit, rename and delete project files;
- run shell commands, start a server and send requests to it, and read its logs;
- build the app and check it in a browser, take screenshots and look at them (up to 4 per task);
- check readiness to deploy (it never deploys by itself: you choose Deploy);
- find stock photos, generate images (up to 6 per task) and design a logo;
- ask you a question with a few options, ask your permission, or ask for an API key;
- create a database for the project.

Some commands are blocked in the workspace: reaching cloud metadata services, opening listeners for incoming connections, crypto miners, cloud CLIs, container tools and destructive system commands. Output that looks like a secret is shown as `[REDACTED]`.

The workspace has no access to your Codaq account or to Codaq's systems, and internet access is limited to package registries through a filtering proxy.

## Budgets and limits per task

| | Light | Standard | Heavy |
| --- | --- | --- | --- |
| Credit set aside (at most your balance) | $0.75 | $3.00 | $10.00 |
| No new step after | 4 min | 8 min | 10.5 min |
| Model calls / tool calls | 40 / 80 (Boost: 60 / 120) | 40 / 80 (Boost: 60 / 120) | 70 / 140 (Boost: 90 / 180) |

A task always stops by about 15 minutes, keeping the last 2.5 minutes for checks and saving. When about a fifth of the steps are left, the agent is told to wrap up. If the same step fails 5 times in a row, the task stops ("The same step failed 5 times").

How a task can end:

| Reason | Message |
| --- | --- |
| Finished | A summary of what changed |
| Budget used | The task used its credit budget. |
| Time | The task ran out of time. |
| Step limit | The task reached the maximum number of steps. |
| Stuck | The same step failed N times: … |
| You stopped it | Stopped |

In each case the files written so far are kept, and you pay only for what was used. Ask it to continue if the work isn't finished.

## Steering and stopping

- **Steer**: type a message while the task runs. The agent reads it before its next step.
- **Stop**: ends the task within a couple of seconds. Work done so far is kept and charged; the rest of the budget is returned.

## How many tasks at once

Pay as you go and Plus run 2 tasks at the same time, Scale 4 and Team 6 (Free: 1 chat at a time). Starting another shows "Another generation is still running. Wait for it to finish."

## If something breaks

If the agent crashes, the task is stopped and you see "The build ran into a problem and was stopped. You were only charged for the work completed; the rest is refunded." If the server running it fails outright, you see "This task was stopped before it finished… Your project wasn't changed." In both cases you're charged only for metered work, never the full budget.

## Fix with AI

When the preview finds errors (or a build or security check fails right after a task), Codaq offers **Fix with AI**, and after a build it tries one automatic fix. The agent gets the error text and is told to fix the root cause without changing unrelated code.

## Related

- [Permissions and autonomous mode](/docs/building/permissions-and-autonomy)
- [Credits and how usage is charged](/docs/billing/credits-and-usage)
