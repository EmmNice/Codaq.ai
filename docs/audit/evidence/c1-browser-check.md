# C1 (part) — browser-check SSRF hardening (CodaqDev, live)

The browser-check Lambda renders untrusted generated code. It previously launched Chromium with `--disable-web-security` and could reach the Lambda runtime API and cloud metadata. Now web security stays on and the request interceptor blocks loopback, link-local, private and metadata destinations and caps request count.

## Automated test
`services/api/src/agent/browser-ssrf.test.ts` (2): `isBlockedDestination` blocks metadata, the runtime API, loopback and private ranges, and non-web schemes; allows public hosts and the preview's `data:` module URLs.

## Live test (deployed `codaq-dev-browser-check`) — `/projects/sandbox/bc-probe.py`
A fixture app that tries to fetch metadata, the credentials endpoint and the Lambda runtime API:
```
visibleText: blocked:http://169.254.169.254/latest/meta-data/ | blocked:http://127.0.0.1:9001/… | blocked:http://169.254.170.2/v2/credentials
failedRequests: ["net::ERR_BLOCKED_BY_CLIENT.Inspector http://169.254.169.254/latest/meta-data/", "net::ERR_BLOCKED_BY_CLIENT.Inspector http://127.0.0.1:9001/…", "net::ERR_BLOCKED_BY_CLIENT.Inspector http://169.254.170.2/v2/credentials"]
no data leaked: True   metadata request blocked: True
healthy app still ok: True
ALL CHECKS PASSED
```

## VPC flow logs — done (deployed)
The runner VPC (hosts agent workspaces and Console runs) had no flow logs (audit finding). Now:
```
$ aws ec2 describe-flow-logs --filter Name=resource-id,Values=<runner-vpc> \
    --query 'FlowLogs[].[FlowLogStatus,TrafficType,LogDestinationType]'
ACTIVE   ALL   s3
```
Destination: a dedicated S3 bucket, 30-day lifecycle on dev (90 on prod).

## Remaining C1 work — egress allowlisting (staged, not deployed)
Private subnets + an allowlisting egress proxy + ECR/logs VPC endpoints + ECR pull-through cache + Route 53 DNS Firewall. This is the enforceable egress control (a DNS-firewall-only approach is bypassable via a direct resolver or raw IP). It is a VPC migration with real blast radius (a wrong allowlist breaks every dependency install) and must ship on a **separate branch in a coordinated window** — this branch is auto-deployed to CodaqDev ~every 23 minutes, so committing a partial migration here would break all builds within the hour. Step-by-step implementation + deploy/rollback runbook: [../REMEDIATION_PLAN.md](../REMEDIATION_PLAN.md) §C1. ~$33/mo per stage.
