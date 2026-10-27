The picker next to the prompt box has **Auto** and three **AI modes**.

- **Auto** (the default): Codaq picks the best model for each task. A quick edit gets a fast model and a new app gets a stronger one. Auto never uses the Max models.
- **Codaq Fast, Pro and Max**: you choose how hard Codaq works. Each mode is a set of rules Codaq applies on its servers: which models it uses, how many steps the agent may take, and how carefully it plans and checks its work.

## The three modes

<!-- facts:modes -->

- **Codaq Fast** is the quickest and cheapest. Use it for small edits, questions and simple pages.
- **Codaq Pro** balances speed, quality and cost, and suits most apps.
- **Codaq Max** uses the strongest models, plans with deeper reasoning before it starts, and can take more steps. Use it for complex apps, architecture changes, hard bugs and changes across many files. It costs more per task.

If you don't choose, Codaq uses **Auto**. Codaq never switches to Max on its own.

## Modes by plan

- **Free** uses Auto, which on Free builds with OpenAI GPT-OSS 120B and a smaller step budget. Modes aren't available on Free.
- **Plus and Pay as you go** have Auto and Codaq Fast.
- **Scale** adds Codaq Pro.
- **Team** has all three, including Codaq Max (and the Claude Opus models it uses).

Modes your plan doesn't include show a lock with the plan that has them. The rule is enforced on Codaq's servers: a request in a mode your plan doesn't include is refused with a message such as "Codaq Max needs the Team plan."

## How Auto and the modes pick a model

1. A small, fast model reads your message and decides whether it's a question or a build, and how big the job is (light, standard or heavy). If that fails, simple rules decide instead.
2. In a mode, Codaq takes the first model from that mode's list that your plan includes and that is available. Auto does the same from the balanced lists: light tasks get Haiku 4.5, other builds Sonnet. Questions and planning use the chat models.
3. If a model is unavailable when the request starts, Codaq continues on another one and tells you.

A new app is always at least "standard". It's "heavy" when it asks for something complex (a dashboard, SaaS, CRM, shop, sign-in, payments, a backend or database) or the project is already large. In Codaq Max, tasks are never treated as light.

The router call itself costs a tiny amount of credit and is added to the request it routed.

## Models by plan

These are the models behind the modes, and which plan includes each one.

<!-- facts:plan-models -->

Some newer models in the table aren't available yet. Modes start using them automatically once they are.

## Which mode costs what

Each model has its own price per token, and each mode is priced differently on top: **Codaq Fast** costs less than Auto and Codaq Pro, and **Codaq Max** costs more, because it uses the strongest models, plans with deeper reasoning and takes more steps. Auto and Codaq Pro are priced the same. On Free, every task is priced like Auto. See the rate table in [Credits and how usage is charged](/docs/billing/credits-and-usage#rates-per-model).
