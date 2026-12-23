# Deep build (capability `deepBuild`)

Off on every stage. Applies to paid plans, on builds, staged builds and non-small changes.

| What | Off (today) | On |
| --- | --- | --- |
| History kept before trimming (Claude, 200k+ window) | about 60k tokens | about 130k tokens |
| Longest answer per step | 16,000 tokens | 32,000 (16,000 with `anthropicApi`, which isn't streamed) |
| Steps per task | per mode | 1.5 times as many |
| Short requests for large products | built in one go | planned and built in phases (needs `phasedBuild`) |
| Phase plan | 4-8 phases | 5-10, with roles, security and admin |
| Prompt | 3-6 plan steps, light pages | as many steps as needed, richer design |

## Before turning it on
- Cost: builds use more tokens, so users spend more credit per build. The per-task budget still applies.
- Bedrock counts the requested answer length against per-minute and daily token quotas, so longer
  answers can bring throttling sooner on a new account.
- Project limits (200 files, 2 MB) are unchanged.

## Test on lab
    # from infra/, after `npm run prebuild`, holding the Lab test lock
    npx cdk deploy CodaqLab -c lab=true -c capabilities=deepBuild
Build the same three apps (money transfer, marketplace, school system) with the switch off and on,
and compare quality, time and cost.
