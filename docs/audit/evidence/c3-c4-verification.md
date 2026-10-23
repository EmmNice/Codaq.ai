# C3 and C4 — live verification (CodaqDev)

Stack: `CodaqDev`, account `040949441432`, `us-east-1`. Branch HEAD `9ba227b`, deployed via `cdk deploy CodaqDev`. A reconciler in this environment redeploys CodaqDev from the pushed branch HEAD about every 23 minutes, so the branch was pushed before deploying and both converge on the same template.

## C4 — task timeout and cost accounting

### Automated tests (`npm test`, after `npm run build -w @codaq/core`)
- `services/api/src/agent/deadline.test.ts` (7): the deadline-plus-finish-reserve is shorter than the worker timeout for every complexity; the infra worker timeout is `WORKER_TIMEOUT_SECONDS` from `@codaq/core`; model calls are sized and aborted to fit the hard deadline; tool calls are refused and repair rounds skipped once time is out; `run_command` timeouts are clamped.
- `services/api/src/worker/failure.test.ts` (4): the on-failure handler settles the killed task at its metered amount, tells the user, handles a missing reservation, and `orphanCharge` caps at the reservation.

### Deployed configuration
```
codaq-dev-worker  Timeout=900s
codaq-dev-worker  OnFailure destination -> arn:…:function:codaq-dev-workerfailure
```

### Live forced-timeout run — `services/api/eval/forced-timeout.ts`
The worker timeout was temporarily lowered to 210 s (hard deadline ≈ 60 s) and the daily raw-spend cap env lifted for one run on a throwaway PRO test account, then both were restored. One real heavy build (multi-page admin dashboard) was forced past its deadline.

```
{"generationId":"3a91e0fc98de4d818bbc","type":"done","stopped":"time","chargedMicro":427973,"latencyMs":43346}
PASS  the user received a final message (done/error), not a silent hang: "done"
PASS  the task stopped for time (hit the deadline): "time"
PASS  charged the metered usage, not $0: 427973
PASS  the charge entered the day's raw-cost stat (spend caps can see it): {"before":17701506,"after":17844167,"delta":142661}
PASS  the reservation was settled (not left dangling): false
PASS  no workspace left running for this task: 0
PASS  the generation finished before the lowered Lambda timeout (no kill): {"latencyMs":43346,"timeoutMs":210000}
restored codaq-dev-worker: timeout 900s, GLOBAL_DAILY_RAW_CAP_USD 60
ALL CHECKS PASSED
```

This is the original blocker's exact failure mode (a long task billed $0 with nothing in the day stats), now resolved: the task is charged its metered usage and that cost enters the day stats the spend caps read.

### On-failure backstop — scope note
With the fix, a normal build now stops gracefully at the hard deadline (above), so the worker is no longer killed by its Lambda timeout for ordinary work. The async on-failure destination is a backstop for an abnormal kill (OOM, an unexpected hang). Its delivery wiring is verified by the deployed configuration above, and its behaviour by `failure.test.ts`. Forcing a genuine Lambda kill would require shipping a deliberately broken worker, so it is not exercised live; this is the one part of C4 not proven end-to-end on the deployed stack.

## C3 — alert delivery

### Deployed
- 16 alarms (`codaq-dev-*`): per-Lambda error alarms for worker, worker-failure, relay, browser-check, publish, deploy, runner-api, runner-reaper, sweeper and the customer API, plus worker throttles; `worker-interrupted`; and log-metric alarms `agent-crashes`, `spend-cap-hit`, `run-start-failures`, `orphans-swept`.
- Email subscription: `monigrantour@gmail.com` (interim on-call — replace with the real list).
- An SQS delivery-check queue subscribed to the same topic, for the automated test.

### Live delivery test — `infra/scripts/test-alerts.ts`
Forces each alarm into ALARM and confirms the notification arrives on the SQS sink subscribed to the alert topic, then restores each alarm.
```
{"stack":"CodaqDev","alarms":16,"delivered":16,"failed":[],"emailSubscriptions":[{"endpoint":"monigrantour@gmail.com","confirmed":false}]}
```
All 16 alarms deliver to the topic's subscribers. **Open item (human step):** the email subscription is `PendingConfirmation` — the recipient must click the AWS confirmation link once. Until then no email reaches a person, so C3's acceptance (a human is paged) is not fully met. Send the real on-call recipients and confirm the subscription.
