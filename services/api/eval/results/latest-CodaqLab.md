# Agent eval: CodaqLab, all split (2026-10-28T09:29:24.185Z)

- **stack**: CodaqLab
- **split**: all
- **cases**: 11
- **passed**: 11
- **passRate**: 1
- **taskSuccess**: 100%
- **buildPassRate**: 100% (10 web builds)
- **unnecessaryFileChanges**: 0
- **casesWithUnverifiedClaims**: 0
- **flaky**: 0
- **latencyP50s**: 54.5
- **latencyP90s**: 310.5
- **chargedMicro**: 8102973
- **rawCostMicro**: 2700817
- **chargedTotal**: $8.1029
- **rawAwsCostTotal**: $2.7008
- **avgChargedPerTask**: $0.7366

| | Case | Category | Split | Mode/intent | Files changed | Build | Latency | Charged | Failures |
|---|---|---|---|---|---|---|---|---|---|
| ✅ | new-tip | new-app | dev | agent/build | 14 | passed | 259.2s | $2.1311 |  |
| ✅ | new-router | new-app | dev | agent/build | 23 | passed | 386.5s | $2.4873 |  |
| ✅ | new-kanban | new-app | holdout | agent/build | 16 | passed | 310.5s | $1.6186 |  |
| ✅ | inc-green | incremental | dev | agent/change | 1 | passed | 19.5s | $0.1345 |  |
| ✅ | inc-reset | incremental | holdout | agent/change | 1 | passed | 128.9s | $0.5476 |  |
| ✅ | inc-footer | incremental | dev | agent/change | 2 | passed | 54.5s | $0.2046 |  |
| ✅ | dbg-import | debugging | dev | agent/change | 1 | passed | 34.4s | $0.1488 |  |
| ✅ | dbg-routes | debugging | holdout | agent/change | 1 | passed | 30.2s | $0.1467 |  |
| ✅ | dbg-logic | debugging | dev | agent/debug | 1 | passed | 25.8s | $0.0566 |  |
| ✅ | run-node | backend-run | holdout | agent/build | 4 | not-applicable | 56.7s | $0.5320 |  |
| ✅ | scope-preexisting | scope | dev | agent/change | 1 | passed | 32.6s | $0.0948 |  |
