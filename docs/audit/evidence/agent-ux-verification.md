# Interactive agent + code-quality work — verification (CodaqDev)

Deployed to `CodaqDev` on `feat/platform-foundation`. Live scripts: `services/api/eval/interaction.ts`
(steering, permissions, autonomy) and the standard eval suite for cost/quality.

## What shipped
| Feature | Behaviour | Code |
|---|---|---|
| Live steering | A message sent while a task runs is applied at the agent's next step (and before it accepts the task as done). The editor shows each message queued → applied; anything the task didn't reach is sent as the next request. | `agent/loop.ts`, `lib/interaction.ts`, `worker/agent-run.ts`, `ws/handlers.ts`, editor `agent-panel.tsx` / `workspace/page.tsx` |
| Permission prompts | The platform detects sensitive steps — deleting the user's files, rewriting most of a large file, adding an uncommon/new/missing dependency (judged by real weekly downloads, <5,000 ⇒ ask), data-destroying SQL, destructive commands — and pauses for Allow / Don't allow (≤2 min, then skip). `request_permission` lets the agent ask about judgement calls. | `agent/permissions.ts`, `agent/tools.ts`, `worker/agent-run.ts` |
| Autonomous mode | A remembered toggle. When on, every permission is auto-approved without waiting and recorded (`permissions[].auto`) for audit. | `lib/agent-prefs.ts`, `agent-panel.tsx`, `worker/generate.ts` |
| New tools | `ask_user` (mid-task question; the next message answers), `rename_file` (moves a file and rewrites its importers), `look_at_page` (the agent sees a real screenshot, capped at 4/task), `request_permission`. | `agent/tools.ts` |
| Code standards | Prompt now specifies repo layout (pages/components/hooks/lib, server/routes/services/db), naming, formatting, file-size limits, backend conventions, and batching independent tool calls per turn. | `agent/tool-prompt.ts` |
| Model choice persists | The picker is stored in localStorage and shared across the editor, landing page and tabs; a refresh no longer snaps back to Auto. A retired model falls back to Auto. | `lib/agent-prefs.ts`, `home/page.tsx`, `prompt-box.tsx`, `agent-panel.tsx` |

## Automated tests (`npm test`)
`agent/interaction.test.ts` (12): sensitive-step detection (delete / rewrite / dependency-by-downloads / destructive SQL & commands), the permission gate (declined step doesn't run, asked once, approved runs, autonomous), `rename_file` import rewriting, live steering (applied mid-task; task won't finish with an unapplied message), `look_at_page` returns an image and is capped at 4. Core router guards: `fraud-router.test.ts` (+2). API suite: 164 passing; typecheck and lint clean.

## Live (CodaqDev) — `eval/interaction.ts`
```
steer: task finished · mid-task message acknowledged applied · original request done (footer) · mid-task change applied (new heading)
deny:  asked before deleting the user's file · task finished · file NOT deleted · decision recorded (denied)
allow: asked first · file deleted after approval
auto:  no prompt in autonomous mode · file deleted without waiting · auto-approval recorded
ALL CHECKS PASSED
```

## Cost / quality regressions fixed (eval suite, CodaqDev)
A simple build had regressed badly; two fixes brought it back in line:
- The classifier alone could label a build "heavy" and route it to Opus with a $10 budget (a tip calculator cost **$2.83 / 255 s**). Builds are now heavy only when the request or project shows it (`router.ts`; tests in `fraud-router.test.ts`).
- `look_at_page` was unbounded; one build took 24 screenshots over 40 turns (**$2.75**). Capped at 4/task, and the prompt tells the agent when to look and to batch independent steps.

Latest measured builds: tip calculator **$0.78 / 89 s**, kanban **$0.67–1.56**, router app **$1.30 / 143 s** (all pass; the higher kanban run included one legitimate repair round after a caught runtime error). Earlier audit baseline for a tip app was ~$0.32.

## Reliability fix found while testing
A build died mid-task with `Runtime.NodeJsExit` (the event loop drained while an await held only unref'd handles). The worker now holds a ref'd keep-alive for the whole task, and logs one line per tool step for tracing (`worker/generate.ts`, `worker/agent-run.ts`). Re-ran four builds with no recurrence.

## Notes / limits
- Permission waits are capped (~2 min) and skip if the editor isn't connected, so a task is never stuck on a closed tab.
- A single long `run_command` isn't interrupted by a mid-task message; it's applied right after.
- The other session's capability tools (image/logo generation, managed Postgres, guardrails) remain OFF on dev/prod and ON only on the isolated `CodaqLab` stage, per `docs/COORDINATION.md`.
