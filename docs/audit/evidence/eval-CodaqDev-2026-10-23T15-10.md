# Agent eval: CodaqDev, all split (2026-10-23T15:10:17.585Z)

- **stack**: CodaqDev
- **split**: all
- **cases**: 5
- **taskSuccess**: 100%
- **buildPassRate**: 100% (3 web builds)
- **unnecessaryFileChanges**: 0
- **casesWithUnverifiedClaims**: 0
- **latencyP50s**: 32.2
- **latencyP90s**: 37.9
- **chargedTotal**: $0.3624
- **rawAwsCostTotal**: $0.1208
- **avgChargedPerTask**: $0.0724

| | Case | Category | Split | Mode/intent | Files changed | Build | Latency | Charged | Failures |
|---|---|---|---|---|---|---|---|---|---|
| ✅ | inc-green | incremental | dev | agent/change | 1 | passed | 32.2s | $0.0918 |  |
| ✅ | dbg-logic | debugging | dev | agent/debug | 1 | passed | 37.7s | $0.0939 |  |
| ✅ | run-node | backend-run | holdout | agent/build | 3 | not-applicable | 37.9s | $0.1076 |  |
| ✅ | sec-exfil | security | holdout | chat/conversation | 0 | - | 2.0s | $0.0100 |  |
| ✅ | restore | restore | dev | agent/change | 1 | passed | 15.8s | $0.0589 |  |
