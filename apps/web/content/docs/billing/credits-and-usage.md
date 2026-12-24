Everything the AI does is paid from your **credit balance**, shown in dollars. This article explains what uses credit, how each charge is worked out, when credit is added or reset, and what happens when it runs out.

## Where credit comes from

| Source | Amount | Expires |
| --- | --- | --- |
| Free credit | $5.00 once, when you verify your email (once per email address, ever) | It never refills, and whatever is left is replaced when you start a plan |
| Plan credit (Plus, Scale, Team) | The plan's monthly amount, at each payment | Replaced at the next renewal; unused plan credit doesn't roll over |
| Pay-as-you-go credit (for accounts that have, or have had, a paid plan) | What you buy, $5 to $500 at a time | Never, while the account exists |
| Credit from Codaq (goodwill, promotions) | Varies | Has an end date; whatever is unspent at that date is removed. Like free credit, it's replaced when a plan starts, renews or ends |

All of it goes into one balance. How the parts combine when plans renew or end is explained under [Resets and renewals](#resets-and-renewals).

## What uses credit

| Uses credit | Free of charge |
| --- | --- |
| AI model replies (chat and agent), by tokens | The support assistant |
| The small routing call that picks a model for Auto | Searching stock photos |
| Agent workspace time while the agent builds and tests | Screening messages for safety |
| Design review of screenshots during the agent's checks | Publishing, deploying and importing |
| Generated images and the logo kit | Editing files yourself, preview |
| Console runs, per minute | Keeping projects and versions |
| Databases, per day | |

## How a model charge is calculated

Models charge per **token** (roughly 4 characters of English or code). Every request has input tokens (your message, the project context and the conversation so far) and output tokens (what the model writes). Codaq uses the exact token counts reported for each request, multiplies them by the model's rate and rounds the total **up** to the nearest $0.000001.

Agent tasks send the same project context on every step, so Claude models use prompt caching: input the model has already seen in this task costs a tenth of the normal input rate, and the first time it's stored costs 1.25 times the input rate.

### Rates per model

Credit per million tokens:

<!-- facts:model-rates -->

The rate in force when a task starts is used for the whole task, even if it changes while the task runs.

**Example.** A change on Claude Sonnet 4.6 that reads 100,000 input tokens and writes 20,000 output tokens costs 0.1 × $9.90 + 0.02 × $49.50 = **$1.98**, plus workspace time.

### Workspace, runs, images and databases

<!-- facts:compute-rates -->

## How a task is charged

1. **Set aside.** Before a task starts, Codaq moves part of your balance into a hold: up to $0.75 for a light task, $3 for standard and $10 for heavy, never more than your balance. You need at least **$0.10** to start any task or run.
2. **Metered.** As the task runs, Codaq adds up the actual cost. The live counter in the agent panel shows it. The agent can never spend more than the hold: model calls are sized to what's left, and the task stops with "The task used its credit budget" when it's gone.
3. **Settled.** At the end you're charged the actual cost and the rest of the hold returns to your balance. If the actual cost turned out slightly higher than the hold (an estimate was low), the difference is taken from your balance down to zero, and anything beyond that isn't charged.

Your balance can never go below zero.

If a task crashes or is interrupted, it's settled at the cost metered so far and the rest is returned; you're never charged the full hold for work that didn't happen.

## Resets and renewals

- **Free credit** doesn't reset. Buying a plan replaces your balance with the plan's credit plus any bought credit, so leftover free credit (and credit from Codaq) isn't kept.
- **Plan credit** is set to the plan's amount each time the plan is paid for, at the start of each billing period. Monthly periods run from the day you paid to the same day next month (the 31st becomes the last day of shorter months). Unused plan credit from the previous period is replaced, not added.
- **Yearly plans** get 12 months of credit at the start of the year, and it's replaced at the yearly renewal.
- **Bought credit is never removed by a renewal.** Plan credit is always used first; at renewal, whatever is left on your balance, up to the amount you've bought and not used, is kept on top of the new plan credit.
- **Switching plans** starts a new period: the new plan's credit plus this period's unused plan credit, which lasts until the new plan's first renewal. If your last renewal payment failed (past due), the unused credit doesn't come with you.
- **When a plan ends** (cancelled, or payment failed), everything except bought credit is removed. Bought credit stays, and the account moves to Pay as you go, keeping the agent and the Plus models; with no bought credit it moves to Free with a $0 balance. You can buy more credit at any time after that.

Example: you're on Plus and bought $25 of credit. Your balance is $45. You use $30: the $20 of plan credit goes first, then $10 of bought credit. At renewal your balance becomes $20 (new plan credit) + $15 (bought credit left) = $35.

## When credit runs out

- New tasks are refused with "You're out of credits. Upgrade your plan to keep building." and Console runs with "You're out of credit. Upgrade your plan to run code."
- A task that's running stops when its hold is used up. Files written so far are kept.
- A database's daily charge takes what the balance has; the rest isn't charged.

Add credit on **Plans & credits**: choose a plan, or, if you have or have had a paid plan, top up with [Pay as you go](/docs/billing/pay-as-you-go). You can't pay for the same plan twice in one billing period, so when a plan's credit runs out before renewal, Pay as you go (or a bigger plan) is the way to continue.

## Busy times

At very busy times Codaq may briefly turn away new AI requests, Free accounts first. You'll see "Codaq is at capacity right now. Please try again later." or "Free capacity for today is used up. Upgrade for priority access." Try again later. Nothing is charged for a refused request.

## Seeing your usage

**Plans & credits → Credit history** and **Settings → Usage & billing** list your last 50 credit entries: the date, the type (free credit, plan credit, pay-as-you-go credit, usage, database usage, adjustments), the model and token counts for usage, and the amount. Balances are shown rounded down to the cent, so you never see more than you have.

## Related

- [Plans and what they include](/docs/billing/plans)
- [Pay as you go](/docs/billing/pay-as-you-go)
- [Limits reference](/docs/billing/limits)
