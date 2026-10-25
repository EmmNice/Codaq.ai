/**
 * Live checks for this release on a deployed stage:
 *   STACK=CodaqDev npx tsx eval/admin-features-live.ts
 *  - customer IDs (format, shown in /me, findable by staff)
 *  - support assistant: account-aware answers, who may hand off to a person, hand-off ticket
 *  - plan → model routing from the console: customers see it at once; reverted afterwards
 *  - staff roles: permissions enforced on the admin API (catch-all route)
 */
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { isCustomerId } from "@codaq/core";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const stage = STACK.replace(/^Codaq/, "").toLowerCase();
const h = new Harness(STACK);
const lambda = new LambdaClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 260)}`}`);
  if (!ok) fail.push(name);
};

/** Calls the admin API Lambda as a staff member with the given role (as API Gateway would after auth). */
async function admin(role: string, method: string, path: string, body?: unknown) {
  const [rawPath, query] = path.split("?");
  const event = {
    routeKey: "ANY /v1/{proxy+}",
    rawPath,
    queryStringParameters: query ? Object.fromEntries(new URLSearchParams(query)) : undefined,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    requestContext: { http: { method, sourceIp: "127.0.0.1" }, authorizer: { jwt: { claims: { sub: `eval-staff-${role.toLowerCase()}`, email: `eval-${role.toLowerCase()}@codaq.test`, "cognito:groups": `[${role}]` } } } },
  };
  const r = await lambda.send(new InvokeCommand({ FunctionName: `codaq-${stage}-adminapi`, Payload: Buffer.from(JSON.stringify(event)) }));
  const res = JSON.parse(Buffer.from(r.Payload ?? []).toString()) as { statusCode: number; body: string };
  return { status: res.statusCode, body: JSON.parse(res.body || "{}") };
}

const setPlan = (plan: string) =>
  ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": plan } }));

await h.setup(2_000_000);
let originalPlanModels: unknown = null;
try {
  // ── Customer ID ─────────────────────────────────────────────────────────
  const me = (await h.api("GET", "/me")).body;
  check("a new account has a customer ID like cdq_ + 12 characters", isCustomerId(me.customerId), me.customerId);
  const again = (await h.api("GET", "/me")).body;
  check("the customer ID never changes", again.customerId === me.customerId);
  const found = await admin("CUSTOMER_SUPPORT_ADMIN", "GET", `/v1/users?q=${me.customerId}`);
  check("staff find the customer by customer ID", found.status === 200 && found.body.users?.[0]?.sub === h.sub, found.status);

  // ── Username and pay-as-you-go ─────────────────────────────────────────
  const handle = `eval${Date.now().toString(36)}`;
  const profileSave = await h.api("PUT", "/me", { firstName: "Eval", lastName: "Tester", username: handle });
  const after = (await h.api("GET", "/me")).body;
  check("a username can be set after onboarding and shows in /me", profileSave.status === 200 && after.username === handle && after.name === "Eval Tester", { status: profileSave.status, username: after.username, name: after.name });
  check("a bad username is refused", (await h.api("PUT", "/me", { username: "a" })).body.error === "INVALID_USERNAME");
  const billing = (await h.api("GET", "/billing")).body;
  check("a subscriber sees Pay as you go, with no internal pricing details", billing.payg?.available === true && billing.payg?.minUsd === 5 && billing.payg?.maxUsd === 500 && !("costVsPlan" in billing.payg), billing.payg);
  const top = await h.api("POST", "/billing/topup", { amountUsd: 25 });
  check("top-up route is live (no Paystack key on this stage yet)", top.status === 200 || top.body.error === "PAYMENTS_NOT_CONFIGURED", { status: top.status, error: top.body.error });

  // ── Assistant, signed in ────────────────────────────────────────────────
  const ask = (text: string) => h.api("POST", "/assistant/chat", { sessionId: `eval-${Date.now().toString(36)}`, turns: [{ role: "user", text }] });
  const mine = (await ask("What plan am I on and what is my customer ID?")).body;
  check("signed in, the assistant knows the account's plan and customer ID", mine.reply?.includes(me.customerId) && /\bplus\b/i.test(mine.reply), mine.reply);

  const human = "I want to talk to a person about a refund for a charge.";
  await setPlan("FREE");
  const free = (await ask(human)).body;
  check("Free: no hand-off to a person", free.needsHuman === true && free.handoff.available === false && free.handoff.reason === "plan", free.handoff);
  await setPlan("PRO");
  const proBilling = (await ask(human)).body;
  check("Pro: billing questions can go to a person", proBilling.topic === "billing" && proBilling.handoff.available === true, { topic: proBilling.topic, handoff: proBilling.handoff });
  const proOther = (await ask("The agent keeps failing to build my app, I want a human to look at it.")).body;
  check("Pro: other questions stay with the assistant", proOther.needsHuman === true && proOther.handoff.available === false && proOther.handoff.reason === "pro_billing_only", { topic: proOther.topic, handoff: proOther.handoff });
  await setPlan("SCALE");
  const scale = (await ask("The agent keeps failing to build my app, I want a human to look at it.")).body;
  check("Scale: anything can go to a person", scale.handoff.available === true, scale.handoff);
  const handoff = await h.api("POST", "/assistant/handoff", { sessionId: "eval-handoff-001", topic: "building", turns: [{ role: "user", text: "The agent keeps failing to build my app." }, { role: "assistant", text: scale.reply }] });
  check("hand-off opens a support request with the conversation", handoff.status === 201 && Boolean(handoff.body.ticket?.ref), handoff.body);
  await setPlan("FREE");
  const refused = await h.api("POST", "/assistant/handoff", { sessionId: "eval-handoff-002", topic: "building", turns: [{ role: "user", text: "help" }] });
  check("the server refuses a Free hand-off even if the app asks", refused.status === 403, refused.status);
  await setPlan("PRO");

  // ── Plans & models from the console ────────────────────────────────────
  const plans = await admin("SUPER_ADMIN", "GET", "/v1/plans");
  check("console reads plan → model lists", plans.status === 200 && Array.isArray(plans.body.plans), plans.status);
  originalPlanModels = Object.fromEntries((plans.body.plans as { id: string; models: string[] }[]).map((p) => [p.id, p.models]));
  const pm = structuredClone(originalPlanModels) as Record<string, string[]>;
  pm.PRO = pm.PRO!.filter((m) => m !== "claude-haiku-4-5");
  const denied = await admin("ANALYTICS_ADMIN", "PUT", "/v1/plans/models", { planModels: pm, notifyCustomers: false, reason: "eval: should be refused" });
  check("a role without plans:write can't change plans", denied.status === 403, denied.status);
  const saved = await admin("SUPER_ADMIN", "PUT", "/v1/plans/models", { planModels: pm, notifyCustomers: false, reason: "eval: remove Haiku from Pro" });
  check("super admin removes Haiku from Pro", saved.status === 200 && saved.body.changes?.[0]?.removed?.includes("Claude Haiku 4.5"), saved.body);
  await new Promise((r) => setTimeout(r, 16_000)); // platform config cache
  const meAfter = (await h.api("GET", "/me")).body;
  const haiku = meAfter.models.find((m: { id: string }) => m.id === "claude-haiku-4-5");
  check("Pro customers lose Haiku right away, and the lock names the next plan with it", haiku?.available === false && haiku?.minPlan === "SCALE", haiku);
  const pinned = await h.generate((await h.createProject("plan routing check")), "hi", { model: "claude-haiku-4-5", timeoutMs: 60_000 });
  check("and a pinned Haiku request is refused", pinned.error?.code === "MODEL_NOT_IN_PLAN", pinned.error);

  // ── Roles reach only their own features ────────────────────────────────
  check("support can't open billing subscriptions actions", (await admin("CUSTOMER_SUPPORT_ADMIN", "POST", `/v1/subscriptions/${h.sub}/actions`, { action: "RESUME", reason: "eval check" })).status === 403);
  check("analytics can read AI usage", (await admin("ANALYTICS_ADMIN", "GET", "/v1/ai/usage?days=7")).status === 200);
  check("technical admin can't manage staff", (await admin("TECHNICAL_ADMIN", "GET", "/v1/staff")).status === 403);
  check("support can open a case", (await admin("CUSTOMER_SUPPORT_ADMIN", "POST", "/v1/cases", { title: "Eval case", description: "Created by the live check", severity: "low", customer: me.customerId })).status === 200);
  check("billing admin can't edit the knowledge base", (await admin("BILLING_FINANCE_ADMIN", "POST", "/v1/knowledge", { title: "x", body: "should be refused", tags: [] })).status === 403);
} finally {
  if (originalPlanModels) {
    const back = await admin("SUPER_ADMIN", "PUT", "/v1/plans/models", { planModels: originalPlanModels, notifyCustomers: false, reason: "eval: restore plan models" });
    console.log(back.status === 200 || back.body.error === "NO_CHANGES" ? "restored plan models" : `could not restore plan models: ${JSON.stringify(back.body)}`);
  }
  await h.teardown();
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
