# C1 — Egress lockdown: live verification (CodaqDev)

Verifies that untrusted code running in an agent workspace can reach package
registries but **cannot** reach the open internet, cloud metadata, the ECS
credentials endpoint, or raw external IPs — enforced by the network (isolated
subnet + allowlisting forward proxy + VPC endpoints), not a regex blocklist.

## What is deployed on dev

- `egressLockdown` stage flag = **true** on CodaqDev (prod/lab still `false`).
- Agent workspaces + code-runner tasks run in **PRIVATE_ISOLATED** subnets with
  `assignPublicIp: DISABLED` and **all Linux capabilities dropped**, no task role.
- A zero-dependency forward proxy (`services/egress-proxy/proxy.mjs`) runs as a
  Fargate service, reachable only at the Cloud Map name
  `egress-proxy.codaq-dev.internal:3128`. It allowlists package registries +
  Debian apt and refuses any host that resolves to a private/loopback/link-local
  address (SSRF/rebinding defence). It logs every allow/deny.
- Base images are pulled through an **ECR pull-through cache** of
  `public.ecr.aws` via `ecr.api`/`ecr.dkr`/`logs` interface endpoints (one AZ) +
  an S3 gateway endpoint, so tasks start with no internet route.
- Containers receive `HTTP(S)_PROXY` / `NO_PROXY`; the sandbox daemon forwards
  those into every command it runs.

## Acceptance result — `services/api/eval/egress.ts` (all checks PASS)

Run: `STACK=CodaqDev npx tsx eval/egress.ts` (no model calls; uses the real
relay + daemon path a build uses).

```
{"stack":"CodaqDev","assignPublicIp":"DISABLED","lockdown":true,"subnets":2,"sg":"sg-06a19632f240892ed"}
PASS  the workspace started in the isolated subnet (image pulled via the ECR cache)
PASS  the daemon is reachable through the relay
PASS  open internet (example.com) is blocked
PASS  cloud metadata (169.254.169.254) is blocked
PASS  ECS credentials endpoint is blocked
PASS  a raw external IP (1.1.1.1) is blocked
PASS  npm install works (through the proxy)
PASS  pip install works (through the proxy)
PASS  go module download works (through the proxy)
ALL CHECKS PASSED
```

The proxy log group `/codaq/dev/runner` recorded the corresponding
`{"proxy":"allow","host":"registry.npmjs.org"...}` / `deb.debian.org` /
`pypi.org` / `proxy.golang.org` decisions, and VPC flow logs are active.

## On-demand Python/Go install under full capability-drop

The runner image is `node:22-slim`; Python and Go are installed on demand the
first time a task needs them. Under lockdown the container runs unprivileged
with **every capability dropped**, which broke `apt` two ways; both are fixed in
`services/sandbox/daemon.mjs`:

1. apt's http method drops to the `_apt` user before fetching; without
   `CAP_SETUID` that drop dies (`setgroups … Operation not permitted`).
   Fix: `APT::Sandbox::User=root`.
2. apt's default cache/state dirs are owned by `_apt`; without
   `CAP_DAC_OVERRIDE` even uid 0 can't write them (`open (13: Permission
   denied)` on the downloaded `.deb`).
   Fix: point `Dir::Cache::archives` / `Dir::State::lists` at fresh root-owned
   dirs under `/tmp`.

Also `--no-install-recommends` (skips optional packages like fontconfig/libgd
whose postinst needs capabilities we don't grant, and trims proxied egress), a
trailing `command -v` so the install's success reflects the runtime binary being
present rather than a partial dependency failure, and `PIP_BREAK_SYSTEM_PACKAGES=1`
(ephemeral single-Python sandbox, so `pip install X` need not error on PEP 668).

Verified live in a locked workspace: `python3` 3.11.2 + `pip3`
(`pip install requests` → 2.34.2 through the proxy), and `go` 1.19.8
(`go run` compiles+runs, `go get github.com/google/uuid` through the proxy).

## Rollback

Set `egressLockdown` back to `false` for the stage and deploy: tasks return to
public subnets with `allowAllOutbound`, image pulls and installs recover
immediately. The endpoints/proxy/cache can remain (additive, idle when the flag
is off).

## Prod rollout note (pending user go-ahead)

- Prod still runs on public subnets (`egressLockdown` = `false`); flip to `true`
  and re-run `eval/egress.ts` against `CodaqProd` to verify before relying on it.
- Recommended prod hardening: run the egress proxy at **desiredCount 2** across
  two AZs. At desiredCount 1 there is a brief Cloud Map DNS gap whenever the
  single proxy task is replaced (observed intermittently during testing); two
  tasks remove that single point of failure. (~2× the ~$7/mo proxy task cost.)
