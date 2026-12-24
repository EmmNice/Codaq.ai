# E3–E6 — live verification (CodaqDev)

Commits `0f9a573`, `7b62439`, `76dc6cc` on `feat/platform-foundation`, deployed to `CodaqDev`.
Live script: `services/api/eval/essentials.ts` (takes the shared test-account lock; lifts dev's daily
raw-spend cap for the run and restores it).

## What changed
| Item | Change | Code |
|---|---|---|
| E3 backend health | After a task that changed a backend, the platform installs it, starts it exactly as the Console runner would (`detectRunPlan`), and requires a 2xx from `/health`, `/api/health`, `/healthz` or `/`. Failures feed the repair loop. `start_server` no longer treats 5xx as ready. | `agent/backend-check.ts`, `worker/agent-run.ts` (verify), `agent/tools.ts` |
| E4 file persistence | Before the workspace is destroyed, files that commands created or changed are saved — but never over a newer model edit, never a real `.env`, never past project size/count limits. Workspace deletions aren't applied. | `agent/tools.ts` (`syncBack`), `worker/agent-run.ts` |
| E5 lost updates | `saveVersion` takes `expectedVersion` (conditional write). The agent saves onto the version it started from; if the user saved meanwhile, it three-way merges its own changes onto the latest files — the user wins any file both changed, and the conflict is reported in the reply. Editor autosaves send `baseVersion` and get `409 VERSION_CONFLICT` instead of overwriting. | `lib/projects.ts`, `lib/merge.ts`, `http/app.ts`, `apps/web/.../workspace/page.tsx` |
| E6 cancellation | The agent honours Stop: between turns, before each tool, and by aborting the in-flight model call (polled every 2 s). Only a cancel record written by the task's owner counts. A stopped task saves nothing; credit is settled for work done. | `lib/cancel.ts`, `agent/loop.ts`, `worker/agent-run.ts` |

## Automated tests (in `npm test`)
`lib/merge.test.ts` (6), `agent/backend-check.test.ts` (5, incl. "a server that only answers 500 fails"), `agent/sync-back.test.ts` (5, incl. stale-copy protection and owner-checked cancel), `agent/deadline.test.ts` (+2 Stop cases). API suite: 137 passing.

## Live run (final)
```
{"e6":{"type":"done","stopped":"user","latencyMs":20509,"v0":1,"v1":1}}
PASS  E6 the task ended within 45s of Stop (Stop was sent at 15s): 20509
PASS  E6 it reports it was stopped by the user: "user"
PASS  E6 nothing was saved (project version unchanged): {"v0":1,"v1":1}
PASS  E6 no workspace left running
PASS  E5 the user's mid-task save succeeded: 200
PASS  E5 the task finished: "done"
PASS  E5 user's edit to a file the task didn't touch was kept
PASS  E5 user's new file was kept
PASS  E5 a file both changed kept the user's version
PASS  E5 that conflict was reported to the user: ["src/App.jsx"]
PASS  E5 the task's non-conflicting change still applied (Footer.jsx)
PASS  E5 an editor save based on an old version is refused (409 VERSION_CONFLICT)
PASS  E5 …and nothing was overwritten: {"before":3,"after":3}
PASS  E3 the platform itself started the backend: {"ran":true,"ok":true,"plan":{"language":"node","workdir":"server","start":"npm start"},"path":"/health","status":200}
PASS  E3 and got a 2xx health response
PASS  E3 the new endpoint exists in the saved code
PASS  E4 the lockfile created by npm install was saved to the project: [..., "server/package-lock.json"]
PASS  E4 no workspace left running
ALL CHECKS PASSED
```
Before the in-flight abort was added, the first run's Stop took 73.5 s to take effect (a model call in progress ran to completion); with it, 20.5 s.

## Regression (same deploy)
`eval/forced-timeout.ts` (C4) 7/7 and `eval/publish-isolation.ts` (C2) 12/12 still pass.

## Limits
- E3 is verified live on the passing path (Node/Express). The failing paths (5xx-only, crash on start, failed install) are covered by unit tests, not forced live. Python and Go backends use the same code path but weren't run live in this pass.
- A long-running `run_command` (up to 300 s) is not interrupted by Stop; the task stops right after it.
- Merging is per file: if the user and the task both change the same file, the task's change to that file is dropped (reported), not merged line by line.
