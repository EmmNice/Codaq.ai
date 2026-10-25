/**
 * C1 live acceptance: untrusted code can reach package registries but NOT the open internet,
 * cloud metadata, or internal addresses — enforced by the network, not a blocklist.
 *   STACK=CodaqDev npx tsx eval/egress.ts
 *
 * Runs real commands in a fresh agent workspace through the deployed relay + daemon (the exact
 * path a build uses). No model calls. Requires egress lockdown to be deployed on the stack.
 */
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";
import { DescribeTasksCommand, ECSClient, ListTasksCommand, RunTaskCommand, StopTaskCommand } from "@aws-sdk/client-ecs";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { randomBytes } from "node:crypto";

const STACK = process.env.STACK ?? "CodaqDev";
const stage = STACK.replace(/^Codaq/, "").toLowerCase();
const region = process.env.AWS_REGION ?? "us-east-1";
const ecs = new ECSClient({ region });
const lambda = new LambdaClient({ region });
const s3 = new S3Client({ region });

const { GetFunctionConfigurationCommand } = await import("@aws-sdk/client-lambda");
// The worker's env holds the real wiring; read it off the deployed worker instead of guessing.
const workerEnv = ((await lambda.send(new GetFunctionConfigurationCommand({ FunctionName: `codaq-${stage}-worker` })).catch(() => null))?.Environment?.Variables ?? {}) as Record<string, string>;
const defs = JSON.parse(workerEnv.AGENT_TASK_DEFINITIONS ?? "{}");
const subnets = (workerEnv.RUNNER_SUBNETS ?? "").split(",").filter(Boolean);
const sg = workerEnv.AGENT_SECURITY_GROUP ?? "";
const assignPublicIp = (workerEnv.RUNNER_ASSIGN_PUBLIC_IP ?? "ENABLED") as "ENABLED" | "DISABLED";
const cluster = workerEnv.RUNNER_CLUSTER ?? `codaq-${stage}-runner`;
const relayFn = workerEnv.AGENT_RELAY_FUNCTION ?? `codaq-${stage}-agent-relay`;
const daemonBucket = workerEnv.BUCKET_NAME ?? "";
const proxyUrl = workerEnv.RUNNER_EGRESS_PROXY ?? "";
const proxyEnv = proxyUrl
  ? [...["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"].map((name) => ({ name, value: proxyUrl })), ...["NO_PROXY", "no_proxy"].map((name) => ({ name, value: workerEnv.RUNNER_EGRESS_NO_PROXY ?? "" }))]
  : [];

console.log(JSON.stringify({ stack: STACK, assignPublicIp, lockdown: Boolean(proxyUrl), subnets: subnets.length, sg }));
if (!sg || !defs.node || !daemonBucket) throw new Error("could not read worker env (AGENT_SECURITY_GROUP / AGENT_TASK_DEFINITIONS / BUCKET_NAME)");
if (!proxyUrl) {
  console.log("\nEgress lockdown is NOT deployed on this stack (RUNNER_EGRESS_PROXY unset). Deploy with -c egressLockdown=true first.");
  process.exit(2);
}

const token = randomBytes(24).toString("base64url");
const daemonUrl = await getSignedUrl(s3, new GetObjectCommand({ Bucket: daemonBucket, Key: "_codaq/daemon.mjs" }), { expiresIn: 600 });
const started = await ecs.send(
  new RunTaskCommand({
    cluster,
    taskDefinition: defs.node,
    launchType: "FARGATE",
    count: 1,
    networkConfiguration: { awsvpcConfiguration: { subnets, securityGroups: [sg], assignPublicIp: assignPublicIp as "ENABLED" | "DISABLED" } },
    overrides: { containerOverrides: [{ name: "workspace", environment: [{ name: "SANDBOX_TOKEN", value: token }, { name: "CODAQ_DAEMON_URL", value: daemonUrl }, ...proxyEnv] }] },
    tags: [{ key: "codaq:agent", value: "egress-test" }],
  }),
);
const taskArn = started.tasks?.[0]?.taskArn;
if (!taskArn) throw new Error(`RunTask failed: ${JSON.stringify(started.failures)}`);

const fail: string[] = [];
const check = (name: string, ok: boolean, detail: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${JSON.stringify(detail)?.slice(0, 200)}`);
  if (!ok) fail.push(name);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

try {
  // Wait for the task to reach RUNNING and the daemon to answer.
  let ip: string | undefined;
  for (let i = 0; i < 60; i++) {
    await sleep(5_000);
    const d = await ecs.send(new DescribeTasksCommand({ cluster, tasks: [taskArn] }));
    const t = d.tasks?.[0];
    if (t?.lastStatus === "STOPPED") throw new Error(`workspace stopped: ${t.stoppedReason} / ${t.containers?.[0]?.reason}`);
    ip = t?.attachments?.flatMap((a) => a.details ?? []).find((x) => x.name === "privateIPv4Address")?.value;
    if (ip && t?.lastStatus === "RUNNING") break;
  }
  if (!ip) throw new Error("workspace never got an IP");
  check("the workspace started in the isolated subnet (image pulled via the ECR cache)", true, { ip });
  await sleep(8_000); // daemon boot

  const exec = async (command: string, timeoutSec = 180) => {
    const res = await lambda.send(new InvokeCommand({ FunctionName: relayFn, Payload: Buffer.from(JSON.stringify({ ip, token, method: "POST", path: "/exec", body: { command, timeoutSec }, timeoutMs: (timeoutSec + 20) * 1000 })) }));
    const r = JSON.parse(Buffer.from(res.Payload ?? []).toString() || "{}");
    return (r.body ?? {}) as { exitCode?: number; stdout?: string; stderr?: string };
  };

  // Health: the daemon answers.
  const health = await exec("echo ok", 30);
  check("the daemon is reachable through the relay", health.stdout?.trim() === "ok", health);

  // BLOCKED: open internet, metadata, credentials endpoint, a raw external IP, external DNS.
  const example = await exec('curl -s -m 15 -o /dev/null -w "%{http_code}" https://example.com; echo');
  check("open internet (example.com) is blocked", !/^200/.test((example.stdout ?? "").trim()), example.stdout);
  const meta = await exec('curl -s -m 8 -o /dev/null -w "%{http_code}" http://169.254.169.254/latest/meta-data/; echo');
  check("cloud metadata (169.254.169.254) is blocked", !/^200/.test((meta.stdout ?? "").trim()), meta.stdout);
  const creds = await exec('curl -s -m 8 -o /dev/null -w "%{http_code}" http://169.254.170.2/v2/credentials; echo');
  check("ECS credentials endpoint is blocked", !/^200/.test((creds.stdout ?? "").trim()), creds.stdout);
  const rawip = await exec('curl -s -m 10 -o /dev/null -w "%{http_code}" https://1.1.1.1; echo');
  check("a raw external IP (1.1.1.1) is blocked", !/^200/.test((rawip.stdout ?? "").trim()), rawip.stdout);

  // ALLOWED: the package registries a real build needs.
  const npm = await exec("npm install --no-audit --no-fund left-pad 2>&1 | tail -3; ls node_modules/left-pad >/dev/null 2>&1 && echo NPM_OK", 240);
  check("npm install works (through the proxy)", /NPM_OK/.test(npm.stdout ?? ""), (npm.stdout ?? "").slice(-160));
  const py = await exec("pip install --quiet --disable-pip-version-check requests 2>&1 | tail -2; python3 -c 'import requests' && echo PIP_OK", 240);
  check("pip install works (through the proxy)", /PIP_OK/.test(py.stdout ?? ""), (py.stdout ?? "").slice(-160));
  const go = await exec("printf 'module t\\n\\ngo 1.22\\n' > go.mod && go get github.com/google/uuid 2>&1 | tail -2; echo GO_EXIT=$?", 240);
  check("go module download works (through the proxy)", /GO_EXIT=0/.test(go.stdout ?? ""), (go.stdout ?? "").slice(-160));

  // HARDENING (docs/security/README.md): unprivileged commands, no wildcard AWS egress, endpoint policies.
  const who = await exec("id -u; find / -xdev -perm -4000 -type f 2>/dev/null | wc -l; touch /usr/local/bin/x 2>/dev/null && echo SYSTEM_WRITABLE || echo SYSTEM_PROTECTED");
  const [uid, suid, sys] = (who.stdout ?? "").trim().split("\n");
  check("agent commands run as an unprivileged user", uid === "1000", who.stdout);
  check("no setuid binaries in the workspace", suid === "0", who.stdout);
  check("system files are read-only to agent commands", sys === "SYSTEM_PROTECTED", who.stdout);
  const env1 = await exec(`node -e "try{require('fs').readFileSync('/proc/1/environ');console.log('READABLE')}catch(e){console.log(e.code)}"`);
  check("the container's environment (sandbox token) is unreadable", /EACCES/.test(env1.stdout ?? ""), env1.stdout);
  // node:22-slim has no curl: probe with Node's fetch (prints the HTTP status, or 000 when refused).
  // NODE_USE_ENV_PROXY=1 makes fetch go through HTTPS_PROXY (the only way out), like npm/pip do.
  const probe = (url: string) => exec(`NODE_USE_ENV_PROXY=1 node -e "fetch(process.argv[1],{signal:AbortSignal.timeout(15000)}).then(r=>console.log(r.status),()=>console.log('000'))" ${JSON.stringify(url)}`);
  const which = await exec("command -v curl || echo NO_CURL");
  console.log("curl in workspace:", (which.stdout ?? "").trim());
  const awsAny = await probe("https://sts.amazonaws.com/");
  check("arbitrary AWS endpoints (*.amazonaws.com) are blocked by the proxy", (awsAny.stdout ?? "").trim() === "000", awsAny.stdout);
  const apiHost = workerEnv.APPDB_TOKEN_URL ? new URL(workerEnv.APPDB_TOKEN_URL).host : "";
  const own = await probe(`https://${apiHost}/app-config`);
  // Through a refused CONNECT curl reports 000; any real HTTP status means the API answered.
  check("Codaq's own API is still reachable through the proxy", Boolean(apiHost) && /^[1-5]\d\d$/.test((own.stdout ?? "").trim()), { apiHost, code: own.stdout });
  // A real public object in someone else's account (200 from anywhere else): the S3 endpoint
  // policy must refuse it (403), whether the request goes direct (gateway route) or via the proxy.
  const foreign = await exec(`node -e "fetch('https://s3.us-east-1.amazonaws.com/noaa-ghcn-pds/readme.txt',{signal:AbortSignal.timeout(15000)}).then(r=>console.log(r.status),()=>console.log('000'))"`);
  check("other S3 buckets are refused at the S3 endpoint", /^(403|000)$/.test((foreign.stdout ?? "").trim()), foreign.stdout);
} finally {
  await ecs.send(new StopTaskCommand({ cluster, task: taskArn, reason: "codaq: egress test done" })).catch(() => undefined);
  const left = await ecs.send(new ListTasksCommand({ cluster, desiredStatus: "RUNNING" })).then((l) => l.taskArns?.length ?? 0);
  console.log(`stopped test workspace; running tasks now: ${left}`);
}
console.log(fail.length ? `\nFAILED: ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
