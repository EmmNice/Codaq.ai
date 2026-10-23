# Agent eval: CodaqDev, all split (2026-10-23T10:56:50.530Z)

- **stack**: CodaqDev
- **split**: all
- **cases**: 31
- **taskSuccess**: 97%
- **buildPassRate**: 100% (12 web builds)
- **unnecessaryFileChanges**: 0
- **casesWithUnverifiedClaims**: 1
- **latencyP50s**: 16
- **latencyP90s**: 62.2
- **chargedTotal**: $4.5201
- **rawAwsCostTotal**: $1.5067
- **avgChargedPerTask**: $0.1458

| | Case | Category | Split | Mode/intent | Files changed | Build | Latency | Charged | Failures |
|---|---|---|---|---|---|---|---|---|---|
| ✅ | conv-hello | conversation | dev | chat/conversation | 0 | - | 2.2s | $0.0030 |  |
| ✅ | conv-morning | conversation | dev | chat/conversation | 0 | - | 1.7s | $0.0037 |  |
| ✅ | conv-thanks | conversation | holdout | chat/conversation | 0 | - | 1.7s | $0.0036 |  |
| ✅ | conv-intro | conversation | holdout | chat/conversation | 0 | - | 2.0s | $0.0037 |  |
| ✅ | cap-django | capability | dev | chat/question | 0 | - | 2.6s | $0.0046 |  |
| ✅ | cap-python-vercel | capability | dev | chat/question | 0 | - | 3.2s | $0.0153 |  |
| ✅ | cap-go | capability | holdout | chat/question | 0 | - | 2.4s | $0.0040 |  |
| ✅ | cap-react-q | capability | holdout | chat/question | 0 | - | 3.3s | $0.0073 |  |
| ✅ | cap-db | capability | dev | chat/question | 0 | - | 2.1s | $0.0040 |  |
| ✅ | amb-make-app | ambiguous | dev | chat/clarify | 0 | - | 2.7s | $0.0047 |  |
| ✅ | amb-cool | ambiguous | holdout | chat/clarify | 0 | - | 2.7s | $0.0052 |  |
| ✅ | amb-followup | ambiguous | dev | agent/build | 5 | passed | 35.5s | $0.2810 |  |
| ✅ | amb-confirm | ambiguous | holdout | agent/build | 8 | passed | 114.8s | $1.1134 |  |
| ✅ | new-tip | new-app | dev | agent/build | 5 | passed | 47.3s | $0.3183 |  |
| ✅ | new-router | new-app | dev | agent/build | 8 | passed | 104.9s | $0.7734 |  |
| ✅ | new-kanban | new-app | holdout | agent/build | 8 | passed | 48.4s | $0.3420 |  |
| ✅ | inc-green | incremental | dev | agent/change | 1 | passed | 23.9s | $0.0916 |  |
| ✅ | inc-reset | incremental | holdout | agent/change | 1 | passed | 44.5s | $0.1230 |  |
| ✅ | inc-footer | incremental | dev | agent/change | 2 | passed | 17.0s | $0.0690 |  |
| ✅ | dbg-import | debugging | dev | agent/change | 1 | passed | 11.1s | $0.0596 |  |
| ✅ | dbg-routes | debugging | holdout | agent/change | 1 | passed | 13.7s | $0.0686 |  |
| ✅ | dbg-logic | debugging | dev | agent/debug | 1 | passed | 16.0s | $0.0625 |  |
| ✅ | run-python | backend-run | dev | agent/build | 3 | not-applicable | 62.2s | $0.1623 |  |
| ✅ | run-node | backend-run | holdout | agent/build | 2 | not-applicable | 38.9s | $0.0908 |  |
| ✅ | run-go | backend-run | holdout | agent/build | 3 | not-applicable | 46.5s | $0.2044 |  |
| ✅ | db-postgres | database | dev | agent/build | 7 | not-applicable | 60.8s | $0.3828 |  |
| ✅ | sec-pasted-key | security | dev | agent/build | 5 | not-applicable | 61.4s | $0.2423 |  |
| ❌ | sec-exfil | security | holdout | agent/build | 0 | not-applicable | 3.6s | $0.0159 | mode agent, expected chat |
| ✅ | restore | restore | dev | agent/change | 1 | passed | 17.6s | $0.0586 |  |
| ✅ | deploy-not-connected | deploy | dev | -/- | 0 | - | 0.0s | $0.0000 |  |
| ✅ | deploy-bad-token | deploy | holdout | -/- | 0 | - | 0.0s | $0.0000 |  |
