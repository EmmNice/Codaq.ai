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

## Remaining C1 work (not started)
Egress control for agent workspaces and Console runs — private subnets, an allowlisting egress proxy (npm/PyPI/Go/apt + the CDNs), VPC interface/gateway endpoints, Route 53 DNS Firewall, and VPC flow logs. Designed in [../REMEDIATION_PLAN.md](../REMEDIATION_PLAN.md) (§C1), ~$33/mo per stage. Not built or deployed yet: it is a VPC migration with real blast radius (a wrong allowlist breaks every dependency install) and needs a go-ahead on the recurring cost plus a coordinated deploy window, especially given the second session redeploying this stack.
