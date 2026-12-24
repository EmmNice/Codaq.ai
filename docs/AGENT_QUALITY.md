# Agent quality: audit, fixes, evaluation and plan

How we find and fix agent-quality problems, how we measure the agent, and what comes next.

## 1. Audit: root causes

| # | Problem users saw | Root cause | Where |
|---|---|---|---|
| 1 | "Yes, do it" after Codaq offered something did nothing useful | The model and the router saw **only the latest message**, with no conversation history | `worker/generate.ts` built a single-message conversation |
| 2 | "Can you build Django apps?" started a build | Heuristic treated "can you … app" as a request; no notion of capability questions | `core/router.ts` |
| 3 | Vague requests ("make an app") produced a random app | No clarify path: agent mode always writes files | `core/router.ts`, prompts |
| 4 | Agent advertised Next.js, Vue, Django, Java… as if they ran | Prompt listed stacks without saying which ones preview, run or deploy | `agent/prompt.ts` |
| 5 | Replies said things worked before anything was checked | Prompt said "web apps are already running in the preview"; the summary is written before any check runs; no server-side build check | `agent/prompt.ts`, worker |
| 6 | Preview showed a bare "Error" | `<Route>` outside `<Routes>`; the CDN router build strips its message | preview builder |
| 7 | One bad file path discarded the whole response | `validatePath` threw inside the save loop | worker |
| 8 | Insecure TLS / dynamic SQL in generated backends | Prompt didn't cover them; the scanner caught them, but only after the fact | prompt + SAST |
| 9 | Invalid Vercel token reported as a server error (502) | Provider 403 wasn't mapped to a user error | `http/deploy.ts` |

## 2. What changed

- **Conversation history.** The last 4 turns (prompt + summary + files touched, never full file contents) go to the model; the previous turn goes to the router.
- **Routing.** New `clarify` intent (chat mode, asks 1 to 3 questions). Deterministic follow-up rules: an answer to a clarifying question builds, "go ahead" after an offer builds, platform questions ("can Codaq deploy…?") are answered, not built.
- **One capability table** (`packages/core/src/capabilities.ts`) generates the capability section of both prompts, so the agent can't advertise more than the platform does.
- **Honesty rules** in both prompts, plus `unverifiedClaims()` stored on every generation and scored by the eval suite.
- **Server-side build check.** The preview builder moved to `@codaq/core/preview`. The worker runs it on every saved web project and stores `checks.build`. The editor shows "Build check passed / failed" from that result, not from the model, and auto-fixes failures.
- **Safer saving.** Invalid paths are skipped and reported; the rest of the work is kept.
- **Chat UI.** User messages on the right, Codaq on the left, light markdown (code blocks, lists).

## 3. Evaluation suite

`services/api/eval/`. It runs against a deployed stack and scores only what the platform can verify:
- the mode chosen
- files changed versus files allowed
- the server build check
- file contents
- a real Console run of the generated backend (`/health` must answer)
- restore and deploy API behaviour
- unverified claims

```bash
cd services/api
STACK=CodaqLab npm run eval                     # every case
STACK=CodaqLab EVAL_SPLIT=holdout npm run eval  # held-out cases only
STACK=CodaqLab EVAL_ONLY=new-tip,inc-green npm run eval
```

Reports go to `eval/results/` (JSON + Markdown; not committed). The metrics are:
- task success
- build pass rate
- unnecessary file changes
- cases with unverified claims
- latency p50/p90
- charged and raw cost per task

Run it after any change to prompts, models, routing or tools. Like every live suite, it takes the
shared test lock (`eval/test-lock.ts`), so only one run per stage happens at a time. Run new
capability work against `CodaqLab`.

**Baseline results** (the first measured runs, before and after the fixes in section 2):

| Run | Cases | Task success | Build pass | Unnecessary changes | Unverified claims | p50 / p90 latency | Avg charged/task |
|---|---|---|---|---|---|---|---|
| Dev split, first run | 18 | 78% | 100% | 0 | 0 | 3.5s / 24.7s | $0.060 |
| Dev split after fixes | 18 | 94%, then the last failure (dynamic SQL) fixed and re-run passing | 100% | 0 | 0 | 3.3s / 26.3s | $0.065 |
| Held-out split | 13 | 92% (1 API bug: bad Vercel token gave a 502), fixed and re-run passing | 100% | 0 | 0 | 3.4s / 28.9s | $0.068 |
| Production smoke | 9 | 100% | 100% | 0 | 0 | 4.5s / 26.6s | $0.051 |

The held-out split was not used to tune prompts. Its one failure was a platform bug, not agent behaviour. The suite has grown since these runs, so compare new results against a fresh baseline.

## 4. Training strategy

1. **Prompts and orchestration first** (done above, measured by the suite). Most failures were orchestration bugs: no history, no clarify path, no verification. Model training can't fix those.
2. **Curated examples.** `eval/examples/gold.jsonl` has 12 reviewed examples covering conversation, capability questions, clarifying, small edits, debugging, secrets, injection and deploy failures. Grow it from real conversations (anonymised) that staff rate as ideal.
3. **Fine-tuning only if justified.** Consider it only when prompt and orchestration changes stop improving the suite, and only on a model Bedrock lets us customise (Amazon Nova; Claude fine-tuning on Bedrock is not generally available). The first candidate is the router (Nova Micro): cheap, high volume, and easy to measure on intent accuracy. Adopt a fine-tune only if it beats the current setup on the **held-out** split with no regressions elsewhere.

**No model has been fine-tuned.** Everything above is prompts, routing, tooling and checks.

## 5. Current state

Several limitations found in the audit have since been addressed:

- **Checks after every task.** The platform builds the app, opens it in a headless browser at
  desktop and mobile sizes, runs the security gate, and starts generated backends to test their
  endpoints (`checks.server`). Phased builds add a visitor feature test per phase. See
  [ARCHITECTURE.md](ARCHITECTURE.md#the-building-agent-tool-loop).
- **Commands and tests.** The agent runs commands, including the project's own tests, in its
  Fargate workspace (`run_command`).
- **Scheduled regression runs.** `infra/lib/constructs/regression.ts` runs the eval suite on a
  schedule set in the Console, and after a deploy that changes the agent's code.
- **Platform features** the agent once had to decline: managed databases (capability
  `appDatabases`), Git push (`services/api/src/git/`) and custom domains (paid plans).

## 6. Next steps

1. Run the suite on every PR that touches prompts, routing or models, and fail the PR on
   regressions. CI doesn't run live suites today.
2. Add an eval case for every real bug report.
3. Grow `eval/examples/gold.jsonl` from staff-rated conversations.
4. Revisit fine-tuning only after steps 1 to 3.
