Codaq uses models from Anthropic, Amazon, Meta and OpenAI, all run through Amazon Bedrock. You can leave the choice to **Auto** or pick a model yourself in the model picker next to the prompt box.

## Models by plan

<!-- facts:plan-models -->

This is the standard setup. Codaq staff can add or remove models on a plan; when they do, every customer gets an email about it. The model picker always shows what your account can use right now.

Models marked "waiting for AWS" are ones Codaq has ready but Amazon hasn't enabled for Codaq yet. They don't appear in the picker until they work; Codaq checks every hour and switches them on automatically.

## Auto

Auto picks a model for each message, so small requests don't pay top rates.

1. A small, fast model (Amazon Nova Micro) reads your message and decides whether it's a question or a build, and how big the job is (light, standard or heavy). If that fails, simple rules decide instead.
2. Codaq takes the first model from the list below that your plan includes and that is available.

| Kind of request | Light | Standard | Heavy |
| --- | --- | --- | --- |
| Questions and planning (chat) | Haiku 4.5, then Nova Pro | Haiku 4.5, then Nova Pro | Sonnet 5.5, Sonnet 4.6, then Nova Pro |
| Builds and changes (agent) | Haiku 4.5, then Sonnet 4.6 | Sonnet 5.5, then Sonnet 4.6 | Opus 5.5, Opus 4.6, Sonnet 5.5, then Sonnet 4.6 |

A new app is always at least "standard". It's "heavy" when it asks for something complex (a dashboard, SaaS, CRM, shop, sign-in, payments, a backend or database) or the project is already large (a backend, more than 15 files or about 60,000 characters). Fixing a bug in an app with a backend is heavy.

If none of those models is on your plan, Auto falls back to the best one you have (Sonnet 4.6, Opus 4.6, Haiku 4.5, Nova Pro, gpt-oss-120b or Llama 4, in that order). On Free that means Nova Pro.

The router call itself costs a tiny amount of credit and is added to the request it routed.

## Choosing a model yourself

Open the picker and choose a model. Your choice is remembered on this device (change the default in **Settings → AI & agent**). Models your plan doesn't include show a lock with the plan that has them; selecting them does nothing. If a saved choice stops being available, the picker goes back to Auto.

If you pin a model that's been switched off or isn't on your plan, the request is refused with a message such as "Claude Opus 4.6 needs the Scale plan or higher. Choose Auto or upgrade to use it."

## Which model costs what

Each model has its own price per token, so the same request costs different amounts on different models. Opus models cost about five times as much as Haiku per token. See the rate table in [Credits and how usage is charged](/docs/billing/credits-and-usage#rates-per-model).

## Stronger planning on big builds

On Scale and Team, the **Boost** agent gives tasks more steps. Auto can also pick stronger models on these plans, because the plans include them. Extended "thinking" on the first planning step exists but is currently switched off.
