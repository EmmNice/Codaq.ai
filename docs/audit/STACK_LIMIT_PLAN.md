# CloudFormation 500-resource limit: audit and restructuring plan

Status: **approved 2026-10-27; applied to CodaqLab and CodaqDev, CodaqProd next.** AWS Support confirmed the 500 limit is a hard limit (case 297caacdef5d7d06).
Audited: 2026-10-27, from the deployed templates (`aws cloudformation get-template`) of CodaqProd and CodaqDev.

## 1. Audit

### The limit
`Template Resources = 500` per stack (quota `L-05BC894F`) is **not adjustable**, so AWS won't raise it. The only fix is to put fewer resources in each stack.

| Stack | Resources | Parameters | Outputs (no exports) | Termination protection | Stack policy |
|---|---|---|---|---|---|
| CodaqProd | **499** | 1 | 22 | on | none |
| CodaqDev | **499** | 1 | 22 | off | none |
| CodaqLab | 470 | 1 | 22 | off | none |

Existing nested stacks per stage: `Backups` (12), `Media` (31) → `Regression` (12) and `Outreach` (21), and `Runner/ExtraAzs` (7). They already hold everything added recently. None are close to their own 500-resource limit.

### Where the 499 are (CodaqProd, by construct)

| Construct | Resources | Main types |
|---|---|---|
| Platform | 245 | **Http API layer 117** (81 routes, 21 Lambda permissions, 12 integrations, stage, authorizer); 24 functions, each with a role, a policy and a log group; WebSocket API (10); schedules |
| Runner | 83 | VPC, subnets, 6 VPC endpoints, egress proxy, ECS cluster and task definitions, flow logs |
| Customers | 32 | customer user pool, Cognito triggers, WAF |
| Monitoring and alarms | 24 | 17 alarms, 4 metric filters, delivery-check queue |
| Admin | 17 | staff admin API |
| Agent, Staff, Web, Console, PublishedApps, Data, Email, jobs, CDK helpers | 98 | the rest |

By type: 88 API routes, 52 IAM roles, 44 IAM policies, 43 Lambda permissions, 42 functions, 40 log groups.

### Stateful and identity-bearing resources (not moved by this plan)
All of these have `DeletionPolicy: Retain`: the DynamoDB table, the projects, published-apps, generated-assets and flow-log buckets, the KMS key, the app secret, and the customer and staff user pools.

The HTTP, WebSocket and admin APIs, the CloudFront distributions, the VPC, the ECS cluster and the SES identity have fixed physical identities and URLs that the web app, mobile app and the payment provider (webhook URL) depend on. **The plan keeps every one of them in place.**

### Dependencies relevant to a split
- The HTTP API's 117 layer resources reference 15 parent resources: the API, 12 functions, the user pool and the user pool client.
- Only one thing outside the layer references it: the Media nested stack receives the JWT authorizer id as a parameter, because Media already adds 5 of its own routes to the same API. That proves routes in a nested stack work on this API.
- The layer doesn't use `AWS::StackName` or any other pseudo parameter (a stack-refactor requirement).
- No stack outputs reference the routes. `HttpApiUrl` and `BillingWebhookUrl` reference the API itself, which stays in the parent.

### Deployment process
- **App:** CDK `infra/bin/app.ts` (aws-cdk-lib 2.274.0, CLI 2.1146.1). The stacks are CodaqDev, CodaqProd and CodaqLab (`-c lab=true`).
- **Deploys:** `npm run prebuild && cdk deploy <stack>`, run manually.
  - Per `docs/COORDINATION.md`, the remediation agent auto-deploys **CodaqDev** about every 23 minutes.
  - CodaqProd is deployed only with the owner's approval.
- **CI:** CI only runs `cdk synth`. It is currently not running at all (a GitHub Actions account issue).
- **Today's workaround:** new resources go into nested stacks under Media. That works, but nothing stops the parent from hitting 500, and any change that adds even one parent resource (for example a new API route) fails the deploy.

## 2. Options considered

| Option | Headroom gained | Risk | Verdict |
|---|---|---|---|
| A. Keep adding nested stacks for new things only | 0 in the parent (1 left) | none now; blocks any parent change | not enough |
| B. Move the **HTTP API route layer** (routes, integrations, permissions) into a nested `ApiRoutes` stack. Move with CloudFormation **stack refactoring**, so routes keep their identity. | **~114 in the parent**; future routes have their own 500 | low: stateless config, the API and URL don't change | **recommended** |
| C. Move the whole Platform construct (functions, roles, tables of grants) to a nested stack | ~245 | high: dozens of cross-references, IAM policies can't be moved by refactor (must be recreated), large blast radius | rejected |
| D. Shrink counts in place: one Lambda permission per function instead of per route; rename and move alarms into a nested stack | ~9 + ~24 | low, but alarms get recreated under new names | **fallback (Plan B)** if refactoring into a nested stack is refused |
| E. Split into separate top-level stacks (cross-stack exports) | large | exports lock resources and make later changes hard; more deploy orchestration | rejected for now |

## 3. Proposed structure (Option B)

```
CodaqProd (parent)                ~386 resources  → ~114 free
├─ Platform (functions, WebSocket API, HTTP API + stage + JWT authorizer)   ← unchanged identities
├─ ApiRoutes   (NEW nested)       ~115 resources  → ~385 free for future routes
│    81 routes, 12 integrations, 12 Lambda permissions (one per function, scoped to this API)
├─ Media (nested)  → Regression, Outreach, JobAlarms (nested)
├─ Backups (nested)
└─ Runner → ExtraAzs (nested)
```

Grouping is by lifecycle: the API surface changes with almost every feature, so it gets its own stack. The parent keeps the long-lived and stateful core.

Convention going forward:
- New HTTP routes go in `ApiRoutes`.
- New alarms and jobs go in nested stacks (`JobAlarms` is the pattern).
- A synth check fails the build when any stack passes **450** resources, so we learn early instead of at deploy time.

Cost: none. Nested stacks are free, and nothing at runtime changes.

## 4. Migration steps

Each stage goes through all steps before the next stage starts: **Lab → Dev → Prod**. Each step is its own deploy, because CloudFormation doesn't allow a refactor in the same operation as other changes.

1. **Prepare (normal deploy, additive).**
   - Create the `ApiRoutes` nested stack with the new per-function Lambda permissions and the parameters the routes will need (API id, authorizer id, function ARNs).
   - Remove the 21 old per-route permissions from the parent.
   - CloudFormation creates the new permissions before its cleanup phase deletes the old ones, so the API never loses permission to call a function.
   - Result: the parent drops to about 479.
2. **Refactor (no create or delete).**
   - Run `aws cloudformation create-stack-refactor` with the parent and `ApiRoutes` templates synthesized by CDK, plus explicit resource mappings for the 93 routes and integrations.
   - We use the CloudFormation API directly because `cdk refactor` is in preview and has an open bug moving resources from a parent into a nested stack (aws-cdk #36800).
   - Review `list-stack-refactor-actions`: **every action must be MOVE** with "no configuration changes". Any CREATE or DELETE means stop.
   - Then `execute-stack-refactor`.
3. **Reconcile (normal deploy).**
   - `cdk diff` must show no resource changes for either stack (at most metadata).
   - Deploy so CDK's recorded templates match.

### Validation, per stage
- **Before steps 1 and 3:** create a change set with `cdk deploy --no-execute` and review it. It must show only the expected creates and deletes: Lambda permissions and the nested stack in step 1, nothing in step 3. No replacement of any other resource.
- **Before step 2:** check the refactor preview as above.
- **After each step:**
  - `aws apigatewayv2 get-routes` shows the same route keys and route ids as before (I'll save the list first).
  - A probe calls every route key and checks it returns its normal unauthenticated status, never 404.
  - The full live eval suite runs (case-locks, support-triage, staff-departments, community-live, workspace-roles, plans-workspaces, plus a billing webhook check).
  - CloudWatch shows no API 5xx spike.
- **Lab** is the proving ground. If CloudFormation refuses the move into a nested stack there, we stop and use Plan B, with no change to dev or prod.

### Coordination
- Dev and prod need a **deploy freeze** for the duration of each stage's three steps, about 30–45 minutes each.
- On Dev, the other agent's auto-deploys must pause, because a deploy from old code during the window would try to recreate the routes in the parent.
- I'll add a note to `docs/COORDINATION.md` and ask before starting Dev.

## 5. Risks and mitigations

| Risk | Mitigation |
|---|---|
| CloudFormation rejects moving parent resources into a nested stack | Proven on Lab first; Plan B (Option D) needs no refactor |
| A deploy from old code during the window recreates routes in the parent ("route already exists" error; worst case a failed deploy that rolls back) | Deploy freeze; old code fails safely because the route keys already exist, so nothing is deleted |
| Lambda permission gap → 500s from the API | New permissions are created before old ones are deleted (cleanup phase); verified on Lab with the route probe |
| Hidden replacement of a stateful resource | Change-set review: no resource outside the permissions and nested stack may show Add/Remove/Replace; all stateful resources also have `Retain` |
| Logical-ID drift between the refactor templates and later CDK synth | Refactor templates *are* the CDK synth output; step 3 must diff clean |
| Concurrency or unexpected cost | None: same resources, same settings |

## 6. Rollback

- **Steps 1 and 3** are normal CloudFormation updates. A failure rolls back automatically. To undo a completed step, redeploy the previous commit: old permissions come back before the new ones are removed.
- **Step 2:** a failed refactor execution leaves the stacks as they were. To undo a completed refactor, run the reverse refactor (ApiRoutes → parent) with the step-1 templates. Routes keep the same identity either way, so traffic isn't affected while moving back.
- Prod keeps termination protection on. Nothing in the plan deletes a stack or a stateful resource.

## 7. Expected headroom

| | Now | After |
|---|---|---|
| Parent CodaqProd / CodaqDev | 499 / 500 | ~386 / 500 (**~114 free**) |
| ApiRoutes (new) | – | ~115 / 500 (**~385 free** for routes) |
| Media and children | 32 / 12 / 21 / 21 | unchanged |

Plan B alone (if needed) gives ~30–35 free in the parent.

## 8. What we learned applying it

- **Non-ASCII text blocks stack refactoring.** CloudFormation stores templates with non-ASCII characters as `?`. One alarm description had a `→`, so every template rebuilt from `GetTemplate` differed on that alarm, and every refactor on Dev/Prod failed with "Found an action type that is not permitted during refactor operations: Modify" (the error doesn't name the resource). The fix was plain ASCII; `scripts/check-stack-sizes.mjs` now fails CI on non-ASCII template text.
- **Tools** (all in `infra/scripts/`):
  - `check-api-routes.mjs`: snapshot every route and integration id, compare them, and probe each route live.
  - `refactor-api-routes.mjs`: step 2. It builds the templates from what's deployed, refuses unless every action is a MOVE, then executes.
  - `import-api-routes.mjs`: a fallback (retain → detach → import) for any stage where a refactor is refused. Tested end to end on a scratch stack with a live probe: 0 failed requests out of 357.
  - `check-stack-sizes.mjs`: the CI guard.
- **Results:**
  - CodaqLab: 449 → 356.
  - CodaqDev: 479 → 386.
  - Route and integration ids are unchanged, and the live probe and evals pass on both.
