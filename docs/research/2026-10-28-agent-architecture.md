# Coding-agent architecture: what other agents do, what Codaq adopted (28 Oct 2026)

Repos studied (cloned, read at their default branch): [ntegrals/december](https://github.com/ntegrals/december)
(MIT, dormant since 2025-06), [nexu-io/open-design](https://github.com/nexu-io/open-design) (Apache-2.0,
active), [opencode-ai/opencode](https://github.com/opencode-ai/opencode) (MIT, archived 2025-09), plus the
[MCP specification](https://modelcontextprotocol.io/specification/latest) (current version 2026-07-28).
No code was copied; only techniques.

## 1. Discovered

| Source | Technique | Where |
|---|---|---|
| opencode | Edits refused when the file wasn't read or changed since it was read | `internal/llm/tools/edit.go` |
| opencode | Read-only, stateless sub-agent for searching the code; returns only its answer | `internal/llm/agent/agent-tool.go` |
| opencode | Auto-compaction: a summarizer model rewrites the history at 95% of the context window | `internal/tui/tui.go` |
| opencode | MCP client (stdio, legacy SSE); tools named `<server>_<tool>`; permission per call | `internal/llm/agent/mcp-tools.go` |
| open-design | "Design Jury": scored rubric (critic 0.4, brand/a11y/copy 0.2), threshold 8.0 + zero must-fix, max 3 rounds, server recomputes scores, **ship best** on timeout or no improvement | `apps/daemon/src/critique/` |
| open-design | Per-project file watcher → SSE `file-changed` events to the editor and preview | `apps/daemon/src/project-watchers.ts` |
| open-design | User content (brand docs) wrapped as data with closing tags neutralised (prompt-injection guard) | `critique/prompts/panel.ts` |
| december | One container per project running the real Next.js dev server; preview iframe on its port | `backend/src/services/docker.ts` |
| december | Unsafe patterns to avoid: host docker socket, shell commands built from model-written paths (command injection), no limits, root | `backend/src/services/file.ts` |
| Aider (known technique) | Repo map: files with their symbols, so the model picks what to read | — |

## 2. Implemented in Codaq and measured

Live numbers are from `eval/eval.test.ts` (11 coding cases) and the new live evals, on `CodaqLab`.

| Change | Code | Evidence |
|---|---|---|
| **Project map** at the start of every task: stack and versions, entry points, exports, routes, API endpoints, local imports, "used by" counts | `agent/project-map.ts` | unit tests; prompt now tells the agent to use it instead of listing everything |
| **edit_file**: several edits in one call (all or nothing); a unique match that differs only in indentation is found and re-indented; on a miss, the nearest lines are returned with line numbers | `agent/edit.ts`, `agent/tools.ts` | `edit-map.test.ts` |
| **Stale-read guard**: edits and overwrites refused when the file changed since the agent read it (a formatter, an install, the user's save) | `agent/tools.ts` (`staleSinceRead`) | `edit-map.test.ts` |
| **Ship best** (from open-design): if the last repair round leaves more problems than an earlier state, that state is restored and the reply says so | `agent/loop.ts` | `loop.test.ts` |
| **Flaky baseline recheck**: before a UI failure that the start-of-task check didn't show becomes a repair round, the start is checked once more | `worker/agent-run.ts` | `scope-preexisting`: failed before (2 repair rounds, $2.07, 222 s); passed after ($0.07–0.20, 34–42 s) |
| **No design review for small edits** (< 25 changed lines on an existing app) | `worker/agent-run.ts` | `scope-preexisting` had a footer change turned into a full restyle |
| **Web tools**: `package_info` (registry + OSV vulnerabilities), `fetch_url` (SSRF-guarded), `web_search` (Bedrock web grounding, billed) | `agent/web.ts` | `eval/web-tools-live.ts` all checks pass; search billed at $0.031 raw / $0.093 charged |
| **Vulnerable defaults removed**: Codaq's own version table recommended zod 3 (High CVE-2023-54404), axios 1.7 (High), nanoid 5 (High) | `core/autofix.ts`, `library-notes.ts`, `preview/build.ts` | `new-router` was blocked from publishing by zod 3; passes after |
| **Spec mode** (requirements, design and tasks written before building) and task runs scoped to one task | `agent/spec.ts`, `core/specs.ts` | `eval/spec-live.ts` all checks pass; a task-1 run touched 8 files instead of 14 once reviews stopped judging it as the finished app |

Eval subset (11 cases) before → after: pass 10/11 → 10/11 (different failure, then fixed and re-run: 5/5 and 4/4),
unnecessary file changes 1 → 0, average charge per task $0.89 → $0.82, raw AWS cost $3.46 → $3.00.

## 3. Recommended next (not built yet)

1. **Real dev-server preview** (december's idea, done safely): Vite/Next dev server in the existing Fargate
   workspace, reached through the preview proxy that the Console runner already uses. Biggest gap with Replit.
2. **MCP client for customer integrations**: remote MCP servers over Streamable HTTP only, OAuth tokens
   per project (encrypted like other secrets), tools namespaced `mcp_<server>_<tool>`, Ask-first approval per
   server, tool descriptions treated as untrusted. stdio servers only inside the task's Fargate container.
   MCP is not needed for Codaq's own filesystem and database: the agent already has direct tools for them,
   and wrapping them in MCP would add a hop without adding capability.
3. **Research sub-agent** (opencode's `agent` tool) on Haiku for imported repositories over ~150 files.
4. **History compaction** with a summarizer when a long task's context passes ~70% of the window,
   replacing today's truncation of old tool results.
5. **Rubric design review** with a must-fix count and per-dimension weights (open-design), instead of one
   overall score.
6. Make the eval run nightly against lab; add every regression above as a case.

## 4. Model training and fine-tuning (separate from the agent architecture)

None of the gains above needed training. What this work produces that could feed training later:
- **Labelled tool traces**: every task stores its timeline, tool calls, verification result, repair rounds
  and whether "ship best" fired. Successful, verified traces (build passed, browser check passed, no repair)
  are positive examples of tool use; traces that needed repairs show the error → fix pairs.
- **Edit-failure pairs**: when edit_file misses, the snippet the model sent and the nearest real lines are
  a clean dataset for teaching exact-copy edits.
- **Router labels**: the routing mistakes found here ("look it up, then change the project" answered in
  chat) are cheap, measurable training data for the Nova Micro router, the first candidate for
  fine-tuning (Bedrock supports customising Nova; not Claude).
- **Spec quality**: requirements/design/tasks files that customers then built without changes are examples
  of good specs.
Any fine-tune should be adopted only if it beats the current prompts on the held-out eval split, as
`docs/AGENT_QUALITY.md` already requires. Customer data needs consent and anonymisation before use.
