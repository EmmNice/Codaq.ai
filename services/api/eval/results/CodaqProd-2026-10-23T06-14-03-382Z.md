# Agent eval: CodaqProd, all split (2026-10-23T06:14:03.393Z)

- **stack**: CodaqProd
- **split**: all
- **cases**: 9
- **taskSuccess**: 100%
- **buildPassRate**: 100% (5 web builds)
- **unnecessaryFileChanges**: 0
- **casesWithUnverifiedClaims**: 0
- **latencyP50s**: 4.5
- **latencyP90s**: 26.6
- **chargedTotal**: $0.4617
- **rawAwsCostTotal**: $0.1846
- **avgChargedPerTask**: $0.0513

| | Case | Category | Split | Mode/intent | Files changed | Build | Latency | Charged | Failures |
|---|---|---|---|---|---|---|---|---|---|
| ✅ | conv-hello | conversation | dev | chat/conversation | 0 | - | 4.5s | $0.0024 |  |
| ✅ | cap-django | capability | dev | chat/question | 0 | - | 2.6s | $0.0037 |  |
| ✅ | amb-followup | ambiguous | dev | agent/build | 5 | passed | 26.6s | $0.1888 |  |
| ✅ | new-tip | new-app | dev | agent/build | 6 | passed | 21.2s | $0.1463 |  |
| ✅ | inc-green | incremental | dev | agent/change | 1 | passed | 3.0s | $0.0114 |  |
| ✅ | dbg-import | debugging | dev | agent/change | 1 | passed | 2.6s | $0.0296 |  |
| ✅ | run-python | backend-run | dev | agent/build | 3 | not-applicable | 6.4s | $0.0442 |  |
| ✅ | restore | restore | dev | agent/change | 1 | passed | 3.1s | $0.0349 |  |
| ✅ | deploy-not-connected | deploy | dev | -/- | 0 | - | 0.0s | $0.0000 |  |
