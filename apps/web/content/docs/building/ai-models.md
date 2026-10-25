You choose how Codaq works with an **AI mode** in the picker next to the prompt box. Each mode is a set of rules Codaq applies on its servers: which models it uses, how many steps the agent may take, and how carefully it plans and checks its work.

## The three modes

<!-- facts:modes -->

- **Codaq Fast** is the quickest and cheapest. Use it for small edits, questions and simple pages.
- **Codaq Pro** is the default. It balances speed, quality and cost, and suits most apps.
- **Codaq Max** uses the strongest models, plans with deeper reasoning before it starts, and can take more steps. Use it for complex apps, architecture changes, hard bugs and changes across many files. It costs more per task.

If you don't choose, Codaq uses **Codaq Pro**. Codaq never switches to Max on its own.

## Modes by plan

- **Free** builds with Codaq's standard setup (Claude Haiku 4.5 with a smaller step budget). Modes aren't available on Free.
- **Pro and Pay as you go** can use Codaq Fast and Codaq Pro.
- **Scale and Team** can use all three, including Codaq Max.

Modes your plan doesn't include show a lock with the plan that has them. The rule is enforced on Codaq's servers: a request in a mode your plan doesn't include is refused with a message such as "Codaq Max needs the Scale plan or higher."

## How a mode picks its model

1. A small, fast model reads your message and decides whether it's a question or a build, and how big the job is (light, standard or heavy). If that fails, simple rules decide instead.
2. Codaq takes the first model from the mode's list that your plan includes and that is available. Questions and planning use the mode's chat models.
3. If a model is unavailable when the request starts, Codaq continues on another one and tells you.

A new app is always at least "standard". It's "heavy" when it asks for something complex (a dashboard, SaaS, CRM, shop, sign-in, payments, a backend or database) or the project is already large. In Codaq Max, tasks are never treated as light.

The router call itself costs a tiny amount of credit and is added to the request it routed.

## Models by plan

These are the models behind the modes, and which plan includes each one.

<!-- facts:plan-models -->

Some newer models in the table aren't available yet. Modes start using them automatically once they are.

## Which mode costs what

Each model has its own price per token, and Max also takes more steps, so the same request costs more in Max than in Fast. See the rate table in [Credits and how usage is charged](/docs/billing/credits-and-usage#rates-per-model).
