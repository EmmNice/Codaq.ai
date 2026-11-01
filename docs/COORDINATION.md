# Working in parallel

Several people and automated sessions work on this repository and the same AWS account at the
same time. Deploys to a shared stack replace each other's code, and live test suites share one
test account. These rules keep parallel work from colliding. General workflow (branches, checks,
capability flags) is in [CONTRIBUTING.md](../CONTRIBUTING.md).

## Who owns which stack

| Stack | Owner | Rule |
|---|---|---|
| `CodaqLab` | Whoever holds the Lab test lock | Feature work and live tests. Deploy with `npx cdk deploy CodaqLab -c lab=true` from `infra/`, after `npm run prebuild`. |
| `CodaqDev` | The team working on platform remediation and integration | Others don't run `cdk deploy CodaqDev`. |
| `CodaqProd` | The project owner | Nobody deploys without the owner's explicit approval. |

`CodaqLab` is isolated: every resource is named `codaq-lab-*` and nothing is shared with dev or
prod. Without `-c lab=true` the stack isn't synthesized, so a dev or prod deploy can't touch it.

Never change another stage's settings with `-c` overrides.

## Lab rules

- **Merge the release branch first.** Before any `CodaqLab` deploy, merge
  `origin/feat/platform-foundation` into your branch. A deploy from an older branch can undo
  settings that Lab depends on.
- **Check the Bedrock Region.** Lab and Dev call Bedrock from `us-east-2` (`bedrockRegion` in
  `infra/config/stages.ts`). Bedrock's daily token limit is per account and per Region, so this
  keeps test traffic off Production's `us-east-1` quota. After every Lab deploy, confirm that the
  `codaq-lab-worker` Lambda has `BEDROCK_REGION=us-east-2`.
- **One live run at a time.** Take the test lock (`services/api/eval/test-lock.ts`) and hold it for
  the whole run, including work that continues on the server after the test script ends (for
  example phased builds). While someone else holds the lock, don't start runs, deploy
  `CodaqLab`, or change Lab's `CONFIG/PLATFORM` caps.
- **Stop at the daily token limit.** Stop the run at the first "Too many tokens per day" error.
- **Restore what you change.** If you raise Lab's daily cap for a run (with the owner's approval),
  set it back when the run ends.
- **Don't contact AWS Support or request quota increases.** The owner handles the AWS account.

## Shared hot files

These files are touched by most areas of work:

- `services/api/src/worker/agent-run.ts`
- `services/api/src/agent/tools.ts`, `loop.ts`, `browser-check.ts`
- `infra/lib/codaq-stack.ts`
- `infra/lib/constructs/platform-api.ts`
- `package-lock.json`

When you edit them:

- Keep the edit small, additive and local.
- Rebase or merge the release branch just before you commit, and push straight away.
- On a conflict, keep both sides' behaviour. Never drop someone else's change to make yours apply.
- For `package-lock.json`, resolve by running `npm install` at the root, then commit the result.

## Stack size

CloudFormation allows 500 resources per stack, and AWS doesn't raise this limit. CI fails above
450 (`infra/scripts/check-stack-sizes.mjs`).

- Add customer API routes with `routes.route(...)` and `routes.lambda(...)` in the nested stack
  `Platform/ApiRoutes` (`infra/lib/constructs/api-routes.ts`), never with `http.addRoutes`.
- Put other new resources in a nested stack.

## Production rules

- Production is deployed only from `feat/platform-foundation`, with
  `npm run deploy:prod -w @codaq/infra`. `infra/bin/app.ts` refuses the deploy if HEAD isn't on
  `origin/feat/platform-foundation` or the tree has uncommitted changes. Never deploy a feature
  branch to production.
- A capability is turned on for prod only after it is verified on Lab and the owner approves.
- Mobile updates to the `production` channel need the owner's approval (see
  [mobile/README.md](../mobile/README.md#shipping-changes-to-the-phone-app)).

## History rewritten (2026-11-01)

On the owner's request, every branch was rewritten at 10:08 UTC so commits carry the owner's
GitHub identity (`Emmy Nice <141426658+EmmNice@users.noreply.github.com>`). File contents are
identical on every branch; commit ids changed. `feat/kiro-chat` is now `feat/chat-redesign`.

- Before working, re-clone, or fetch and reset each branch to `origin` (`git fetch --prune` then
  `git reset --hard origin/<branch>`). Old local commits share no history with the new ones.
- Never force-push or push a branch made from the old history.
- New commits use the same identity: `git commit --author="Emmy Nice <141426658+EmmNice@users.noreply.github.com>"`.
