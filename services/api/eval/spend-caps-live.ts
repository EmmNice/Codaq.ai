/**
 * Live checks for the daily AI spend caps on a deployed stage:
 *   STACK=CodaqDev npx tsx eval/spend-caps-live.ts            full run (changes caps, then restores them)
 *   STACK=CodaqProd SAFE=1 npx tsx eval/spend-caps-live.ts    read-only + refusals; never changes prod caps
 *
 *  - other roles can lower a cap but not raise it; owners/admins can raise it up to the ceiling
 *  - nothing goes above the ceiling; roles without cap access are refused
 *  - the general settings save can't change the caps
 *  - a cap in force really stops new AI requests (full run only)
 *  - staff are alerted when spend passes 80% of a cap (full run only)
 */
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { DeleteMessageCommand, ReceiveMessageCommand, SQSClient } from "@aws-sdk/client-sqs";
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const SAFE = process.env.SAFE === "1" || STACK === "CodaqProd";
const stage = STACK.replace(/^Codaq/, "").toLowerCase();
const lambda = new LambdaClient({});
const sqs = new SQSClient({});
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 260)}`}`);
  if (!ok) fail.push(name);
};

async function admin(role: string, method: string, path: string, body?: unknown) {
  const event = {
    routeKey: "ANY /v1/{proxy+}",
    rawPath: path,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    requestContext: { http: { method, sourceIp: "127.0.0.1" }, authorizer: { jwt: { claims: { sub: `eval-staff-${role.toLowerCase()}`, email: `eval-${role.toLowerCase()}@codaq.test`, "cognito:groups": `[${role}]` } } } },
  };
  const r = await lambda.send(new InvokeCommand({ FunctionName: `codaq-${stage}-adminapi`, Payload: Buffer.from(JSON.stringify(event)) }));
  const res = JSON.parse(Buffer.from(r.Payload ?? []).toString()) as { statusCode: number; body: string };
  return { status: res.statusCode, body: JSON.parse(res.body || "{}") };
}
const settings = async () => (await admin("SUPER_ADMIN", "GET", "/v1/settings")).body;
const caps = (g: number | null, f: number | null, role = "SUPER_ADMIN") => admin(role, "PUT", "/v1/settings/caps", { globalDailyRawCapUsd: g, freeDailyRawCapUsd: f, reason: "Live check of the spend cap controls" });
const settle = () => new Promise((r) => setTimeout(r, 16_000)); // config cache is 15 s

const start = await settings();
const original = { g: start.config.globalDailyRawCapUsd as number | null, f: start.config.freeDailyRawCapUsd as number | null };
const inForce = { g: start.effectiveCaps.globalDailyRawCapMicro / 1e6, f: start.effectiveCaps.freeDailyRawCapMicro / 1e6 };
const ceiling = { g: start.capCeilings.globalDailyRawCapMicro / 1e6, f: start.capCeilings.freeDailyRawCapMicro / 1e6 };
console.log(`${STACK}: in force ${JSON.stringify(inForce)}, default ${JSON.stringify(start.capDefaults)}, ceiling ${JSON.stringify(ceiling)}, today ${JSON.stringify(start.capsToday)}`);
check("settings report defaults, ceilings, caps in force and today's spend", ceiling.g > inForce.g && ceiling.f > inForce.f && start.capsToday != null);

// Refusals: these never change anything.
const techRaise = await caps(inForce.g + 1, original.f == null ? null : inForce.f, "TECHNICAL_ADMIN");
check("a technical admin can't raise a cap", techRaise.status === 403, techRaise.body);
const tooHigh = await caps(ceiling.g + 1, null);
check("nobody can go above the ceiling, not even the owner", tooHigh.status === 400 && tooHigh.body.error === "CAP_ABOVE_CEILING", tooHigh.body);
const analytics = await caps(1, 1, "ANALYTICS_ADMIN");
check("a role without cap access is refused", analytics.status === 403, analytics.status);
const support = await caps(1, 1, "CUSTOMER_SUPPORT_ADMIN");
check("support staff are refused", support.status === 403, support.status);
const sneak = await admin("SUPER_ADMIN", "PUT", "/v1/settings", { ...start.config, updatedAt: undefined, updatedBy: undefined, planModels: undefined, globalDailyRawCapUsd: 1, freeDailyRawCapUsd: 1, reason: "Live check: settings save must not touch caps" });
const afterSneak = await settings();
check("the general settings save leaves the caps alone", sneak.status === 200 && afterSneak.effectiveCaps.globalDailyRawCapMicro === start.effectiveCaps.globalDailyRawCapMicro, { status: sneak.status, inForce: afterSneak.effectiveCaps });
const same = await caps(original.g, original.f);
check("an owner can save the caps (unchanged values)", same.status === 200, same.body.error);

if (SAFE) {
  console.log("SAFE mode: caps on this stage were not changed.");
} else {
  const h = new Harness(STACK);
  await h.setup(2_000_000);
  try {
    const lower = await caps(inForce.g - 1, original.f, "TECHNICAL_ADMIN");
    check("a technical admin can lower a cap", lower.status === 200 && lower.body.effectiveCaps.globalDailyRawCapMicro === (inForce.g - 1) * 1e6, lower.body);
    const aiOps = await caps(inForce.g - 2, original.f, "AI_OPERATIONS_ADMIN");
    check("an AI operations admin can lower a cap", aiOps.status === 200, aiOps.body.error);
    const raise = await caps(inForce.g + 50, original.f, "SUPER_ADMIN");
    check("the owner can raise the cap above the default", raise.status === 200 && raise.body.effectiveCaps.globalDailyRawCapMicro === (inForce.g + 50) * 1e6, raise.body);
    const legacyAdmin = await caps(inForce.g + 60, original.f, "ADMIN");
    check("an admin can raise the cap", legacyAdmin.status === 200, legacyAdmin.body.error);
    const audit = await admin("SUPER_ADMIN", "GET", "/v1/audit");
    const actions = (audit.body.entries ?? []).map((e: { action: string }) => e.action);
    check("raises and lowers are in the audit log", actions.some((a: string) => a.endsWith("RAISE_SPEND_CAPS")) && actions.some((a: string) => a.endsWith("LOWER_SPEND_CAPS")), actions.slice(0, 6));

    // Enforcement: a cap of $0 stops new AI requests.
    await caps(0, original.f);
    await settle();
    const projectId = await h.createProject("Spend cap check");
    const blocked = await h.generate(projectId, "Add a heading that says Hello.", { timeoutMs: 90_000 });
    check("with the cap reached, a new request is paused", blocked.error?.code === "CAPACITY", blocked.error ?? blocked.done?.type);

    // 80% alert: set the cap so the next request crosses 80%.
    const spent = (await settings()).capsToday.rawCostMicro as number;
    const capUsd = Math.ceil(((spent + 1) / 0.8)) / 1e6;
    await caps(capUsd, original.f);
    await settle();
    const ran = await h.generate(projectId, "Add a heading that says Hello.", { timeoutMs: 240_000 });
    check("under the cap, requests run", Boolean(ran.done), ran.error);
    const queue = (await new CloudFormationClient({}).send(new DescribeStacksCommand({ StackName: STACK }))).Stacks?.[0]?.Outputs?.find((o) => o.OutputKey === "AlertsDeliveryCheckQueueUrl")?.OutputValue;
    let alerted = false;
    for (let i = 0; i < 12 && !alerted && queue; i++) {
      const got = await sqs.send(new ReceiveMessageCommand({ QueueUrl: queue, MaxNumberOfMessages: 10, WaitTimeSeconds: 5 }));
      for (const m of got.Messages ?? []) {
        if (/has used 80% of its/.test(m.Body ?? "")) {
          alerted = true;
          await sqs.send(new DeleteMessageCommand({ QueueUrl: queue, ReceiptHandle: m.ReceiptHandle! }));
        }
      }
    }
    check("staff are alerted at 80% of the cap", alerted);
  } finally {
    const restore = await caps(original.g, original.f);
    const end = await settings();
    check("caps restored to how they were", restore.status === 200 && end.effectiveCaps.globalDailyRawCapMicro === start.effectiveCaps.globalDailyRawCapMicro, end.effectiveCaps);
    await h.teardown();
  }
}

console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);
