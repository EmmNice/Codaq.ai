---
inclusion: always
---
# Two agents work on this repo at once. Read docs/COORDINATION.md before deploying or committing.

- `CodaqDev` is deployed only by the remediation agent (security/audit work in docs/audit). Capability work deploys only to `CodaqLab` (`npx cdk deploy CodaqLab -c lab=true`). Nobody deploys `CodaqProd` without the user's go-ahead.
- Never pass `-c` overrides to another stage's deploy.
- Fetch and rebase onto `origin/feat/platform-foundation` right before every commit, push within minutes, never force-push. In shared hot files (agent-run.ts, tools.ts, loop.ts, browser-check.ts, codaq-stack.ts, platform-api.ts, package-lock.json) make small additive edits and keep the other side's changes when resolving conflicts.
- New capabilities ship off by default and are enabled per stage in `infra/config/stages.ts` (`capabilities`), because this branch auto-deploys to dev.
- Live test suites take the shared test-account lock and never run in parallel.
