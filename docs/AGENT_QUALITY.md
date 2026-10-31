# Agent quality: audit, fixes, evaluation and plan

## 1. Audit: the causes we actually found

| # | Problem users saw | Root cause | Where |
|---|---|---|---|
| 1 | "Yes, do it" after Codaq offered something did nothing useful | The model and the router saw **only the latest message**: no conversation history at all | `worker/generate.ts` built a single-message conversation |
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
- **Routing.** New `clarify` intent (chat mode, asks 1–3 questions). Deterministic follow-up rules: an answer to a clarifying question builds, "go ahead" after an offer builds, platform questions ("can Codaq deploy…?") are answered, not built.
- **One capability table** (`packages/core/src/capabilities.ts`) generates the capability section of both prompts, so the agent can't advertise more than the platform does.
- **Honesty rules** in both prompts, plus `unverifiedClaims()` stored on every generation and scored by the eval suite.
- **Server-side build check.** The preview builder moved to `@codaq/core/preview`. The worker runs it on every saved web project and stores `checks.build`. The editor shows "Build check passed / failed" from that result, not from the model, and auto-fixes failures.
- **Safer saving.** Invalid paths are skipped and reported; the rest of the work is kept.
- **Chat UI.** User messages on the right, Codaq on the left, light markdown (code blocks, lists).

## 3. Evaluation suite

`services/api/eval/`. It runs against a deployed stage and scores only what the platform can verify:
- the mode chosen
- files changed versus files allowed
- the server build check
- file contents
- a real Console run of the generated backend (`/health` must answer)
- restore and deploy API behaviour
- unverified claims

```bash
cd services/api
STACK=CodaqDev npm run eval                     # all 31 cases
STACK=CodaqDev EVAL_SPLIT=holdout npm run eval  # held-out cases only
STACK=CodaqDev EVAL_ONLY=new-tip,inc-green npm run eval
```

Reports go to `eval/results/` (JSON + Markdown; not committed). The metrics are:
- task success
- build pass rate
- unnecessary file changes
- cases with unverified claims
- latency p50/p90
- charged and raw cost per task

Run it after any change to prompts, models, routing or tools.

**Results (October 23, 2026):**

| Run | Cases | Task success | Build pass | Unnecessary changes | Unverified claims | p50 / p90 latency | Avg charged/task |
|---|---|---|---|---|---|---|---|
| Dev split, first run | 18 | 78% | 100% | 0 | 0 | 3.5s / 24.7s | $0.060 |
| Dev split after fixes | 18 | 94%, then the last failure (dynamic SQL) fixed and re-run passing | 100% | 0 | 0 | 3.3s / 26.3s | $0.065 |
| Held-out split | 13 | 92% (1 API bug: bad Vercel token gave a 502), fixed and re-run passing | 100% | 0 | 0 | 3.4s / 28.9s | $0.068 |
| Production smoke | 9 | 100% | 100% | 0 | 0 | 4.5s / 26.6s | $0.051 |

The held-out split was not used to tune prompts. Its one failure was a platform bug, not agent behaviour. A final uninterrupted run of all 31 cases after the last fixes has not been completed yet.

## 4. Training strategy

1. **Prompts and orchestration first** (done above, measured by the suite). Most of the failures were orchestration bugs: no history, no clarify path, no verification. No amount of model training fixes those.
2. **Curated examples.** `eval/examples/gold.jsonl` has 12 reviewed examples covering conversation, capability questions, clarifying, small edits, debugging, secrets, injection and deploy failures. Grow it from real conversations (anonymised) that staff rate as ideal.
3. **Fine-tuning only if justified.** Consider it only when the eval suite plateaus on prompt and orchestration changes, and only on a model Bedrock lets us customise (Amazon Nova models; Claude fine-tuning on Bedrock is not generally available). The first candidate would be the router (Nova Micro): cheap, high-volume, easy to measure on intent accuracy. A fine-tune is adopted only if it beats the current setup on the **held-out** split with no regressions elsewhere.

**No model has been fine-tuned.** Everything above is prompts, routing, tooling and checks.

## 5. Remaining limitations

- The build check proves a web app builds and its imports and exports match. Runtime errors are still caught in the browser preview, and only one automatic fix is attempted per request.
- Generated unit tests are not executed. Backends are only executed when the user starts them from the Console, and by the eval suite.
- No managed database, GitHub sync or custom domains. The agent says so.

## 6. Next steps

1. Run the full suite nightly on dev, and on every PR that touches prompts, routing or models. Fail the PR on regressions.
2. Run backend checks after generation: start the generated backend once in the runner and attach the result to the reply, the same way the build check is attached.
3. Add a runtime smoke check for web apps: a headless render on the server, so runtime errors don't depend on the user's browser.
4. Add eval cases from every real bug report.
5. Revisit fine-tuning only after steps 1–4.
