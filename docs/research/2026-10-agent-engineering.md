# AI app builders: research, Codaq audit and first improvement (26 Oct 2026)

Scope of this round: what leading builders publicly document, how Codaq compares (from the code
and live runs, not the UI), and one evidence-backed change implemented and measured. Proprietary
internals that aren't published are marked as such; nothing below is inferred as fact.

## 1. What the leaders document (sources)

| Practice | Who documents it | Source | What it establishes |
|---|---|---|---|
| Real-browser self-testing to catch UIs that look done but aren't wired ("Potemkin interfaces") | Replit Agent 3 | [Replit blog: REPL-based verification](https://replit.com/blog/automated-self-testing); [App Testing docs](https://docs.replit.com/features/agent/app-testing) | Verification strength matters more as autonomy grows; browser + code execution combined |
| Planner / generator / evaluator split; evaluators need concrete, task-specific criteria; self-grading skews positive | Anthropic | [Harness design for long-running apps](https://www.anthropic.com/engineering/harness-design-long-running-apps); [Building effective agents](https://www.anthropic.com/research/building-effective-agents) | Separate evaluator, graded against criteria that fit the task; context resets with structured hand-offs for long runs |
| Streaming and post-generation autofixers (deterministic + model) | Vercel v0 | [How we made v0 an effective coding agent](https://vercel.com/blog/how-we-made-v0-an-effective-coding-agent); [Composite model family](https://vercel.com/blog/v0-composite-model-family) | LLM code has errors ~10% of the time; fixing them in-stream gives double-digit success gains (Vercel's figure) |
| Semantic code search alongside grep | Cursor | [Improving agent with semantic search](https://cursor.com/blog/semsearch) | +12.5% answer accuracy on average; largest gains on 1,000+ file repos |
| Plan mode before large changes | Cursor, Kiro | [Cursor plan mode](https://cursor.com/docs/agent/plan-mode); [Kiro specs](https://kiro.dev/docs/specs/) | Plan/spec as an approvable artifact; steering files for persistent rules |
| Tool (agent-computer interface) design drives results | SWE-agent | [arXiv 2405.15793](https://arxiv.org/abs/2405.15793); [SWE-Edit, arXiv 2604.26102](https://arxiv.org/abs/2604.26102) | Purpose-built edit/view tools beat raw shells; delegating viewing/editing cut cost 17.9% |
| In-browser runtime (WebContainers) | Bolt.new | [stackblitz/bolt.new](https://github.com/stackblitz/bolt.new) | Execution in the user's browser; not comparable to Codaq's server-side isolation |
| Sandboxed dev box with shell, editor, browser; plan then iterate | Devin | [Cognition: Introducing Devin](https://www.cognition.ai/blog/introducing-devin) | Public material is product-level; internal orchestration isn't published |

Lovable's internals aren't documented in engineering detail; nothing is claimed about them here.

## 2. Codaq against those practices (verified in code and live runs)

**Already in place:** sandboxed workspaces with egress allow-listing (agent/sandbox.ts, egress
proxy); real-browser checks at desktop and mobile with layout audit and dead-button detection
(agent/browser-check.ts) and a feature tester (agent/feature-test.ts), comparable in intent to
Replit's App Testing; deterministic autofixers (packages/core/src/autofix.ts), comparable to v0's
autofixers; a separate design-review evaluator (agent/design-review.ts); Plan mode with steps and
"Done when" (spec-like); project rules (steering); permission prompts and an autonomous mode;
security gate (Gitleaks, Opengrep, OSV, Trivy, Inspector); metered billing, spending caps and
model routing.

**Gap found and fixed this round (evidence below):** the task scope wasn't enforced. When a
request didn't change the app, the platform still ran the app checks on the untouched project
and pushed repair rounds, so the agent rewrote the app even when told not to. Anthropic's point
that evaluation must be graded against task-appropriate criteria applies directly: the evaluator
was grading the wrong artifact.

**Partial or missing, proposed (not done in this round):**
1. Semantic code search for imported repositories (Cursor's data shows gains mainly at 1,000+
   files; most Codaq projects are small, so this matters for repo imports first).
2. Context resets with a structured hand-off for tasks longer than one 15-minute worker run
   (Anthropic). Codaq tasks end at the worker limit today.
3. Evaluator criteria per deliverable type (app vs video vs data task), extending this round's fix.
4. Regression suite of recorded tasks run on every agent change, with cost and pass-rate tracked
   (the eval/ scripts exist but are run by hand).

## 3. Implemented: scoped tasks

- `services/api/src/agent/scope.ts`: detects "don't change the app/files", "read-only", "no code
  changes", "leave my app as it is". 13 unit tests (including near-misses like "Don't forget to add a footer").
- Read-only tasks: file-writing tools are refused by the server, workspace changes aren't saved.
- App checks are skipped when nothing in the project changed and the task isn't a fix or test.

**Measured on dev, same prompt** ("Make a narrated motion video… voice Gregory… Don't change the app's files"):

| | Before | After |
|---|---|---|
| Customer charge | $1.402 | $0.483 |
| Project files changed | 2 (app rewritten) | 0 |
| Repair rounds | 1 | 0 |
| Agent tool calls | 14 | 1 |

Prod after deploy: $0.481, 0 files changed, 0 repair rounds, voice Gregory (long-form).
Regression on dev: an ordinary change ("change the heading…") still edited 2 files, and the build check passed.
Limit: detection is phrase-based; unusual wording falls back to the previous behaviour.

## 4. Security and cost notes
No new external dependencies. Read-only mode only removes capabilities. The cost reduction comes from
skipping model turns that weren't requested.

## Result: checks matched to the task (fix 2)

Before this change, the final browser check counted every problem on the page, including ones the app already had. A small edit to an app that already had a dead button and a broken image turned into a repair round that rewrote both.

What changed:
- The worker runs one browser check on the files as they were before the task and subtracts those failures from the final check. This is skipped for fix and debug requests, where the old problems are the job.
- The builder gets a short note listing what was already wrong, with a pointer to Check project.
- The agent's own browser tool reports images that were already broken as a note, not as a fix it must make.
- Summaries drop `<thinking>` and `<response>` wrappers some models add.

Measured with `eval/scope-live.ts` (prompt: change the footer text; the app has a dead button and a broken image):

| Run | Repair rounds | Tool calls | Charge | Time | Old button and image |
|---|---|---|---|---|---|
| Before (dev) | 1 | 8 | $0.359 | 90 s | both rewritten |
| After (dev) | 0 | 5 | $0.172 | 66 s | left alone, mentioned |
| After (prod) | 0 | 5 | $0.173 | 83 s | left alone, mentioned |

The charge for this task dropped by about half and the agent stopped changing things nobody asked for.

## Decision: no semantic code search yet (fix 4)

Measured on prod (2026-10-27): 298 projects, median 1 KB, 90th percentile 13 KB, largest 182 KB in 61 files. Imports are capped at 200 files and 2 MB (`packages/core/src/import.ts`). The largest project is about 45,000 tokens, which the agent can list and search with its existing tools (`list_files`, `search_files`) in a few calls, so an embedding index would add cost and a stale-index risk without a measurable gain.

Revisit when the import limit is raised or the largest projects pass about 500 files or 2 MB. Long tasks (fix 1) already give later parts a file map with exports and routes, which covers most of the "where is it" need on bigger projects.
