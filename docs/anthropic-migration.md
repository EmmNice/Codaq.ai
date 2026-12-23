# Calling Claude through Anthropic's API

All text and code model calls go through `services/api/src/llm/`. With every new flag off they
reach Bedrock as before. Video understanding (`lib/attachments.ts`) and web search (Nova grounding,
`agent/web.ts`), image, video, speech and Guardrails stay on AWS.

## Flags (`infra/config/stages.ts`)
| Flag | Effect |
| --- | --- |
| anthropicApi | Claude calls go to Anthropic; Anthropic list prices apply; the newest Claude models are checked and offered |
| claudeSmallJobs | Router and weekly recap use Haiku 5.5 (needs anthropicApi) |
| claudeFreePlan | Free plan runs on Haiku 5.5 once the model check approves it |
| sdkBigBuild | Reserved. The SDK engine is not wired in yet |

## Changes that apply even with flags off
- Opus 5 Bedrock price corrected from $2.75/$13.75 to $5.50/$27.50. Check it against your AWS bill.
- Cache-read prices for Opus 5.5 and Sonnet 5.5 are now their own, lower rate.
- Every model call writes a `MODEL_USAGE` log line.

## Test, then turn on in lab
1. `npm ci && npm run build -w @codaq/core && npm test && npm run typecheck && npm run lint`
2. `npm run synth -w infra` (check the package name in `infra/package.json`) for the infra changes.
3. With flags off, deploy to lab and run your evals. Save scores, cost and time.
4. In the Anthropic Console create a key for lab only. Add `"anthropicApiKey"` to the
   `codaq-lab-app` secret in Secrets Manager, keeping the existing fields. Use another key per stage.
5. In the `lab` stage set `capabilities: { ...ALL, anthropicApi: true }`, deploy, rerun the evals,
   and compare billed usage with the Anthropic Console.
6. Turn on `claudeSmallJobs`, then `claudeFreePlan`, each after comparing cost and quality.
7. Dev, then production only when you approve. Turning the flag off rolls back.

## Before real users
- Update the privacy and AI pages: they say models run in your cloud provider's service.
- Check your Anthropic spend tier against the daily caps.

## Which plan gets which model (with anthropicApi on)
| Plan | Strongest available |
| --- | --- |
| Team | Fable 5.2 for Codaq Max builds; Opus 5.6 for small edits there |
| Plus, Scale, pay as you go | Sonnet 5.6, with Haiku 5.5 for light work |
| Free | Haiku 5.5 (needs claudeFreePlan) |

- Fable 5.2 needs 30-day data retention on your Anthropic organization; zero-retention setups can't use it.
- Design review, logo, support and assistant models are unchanged until evaluated.
