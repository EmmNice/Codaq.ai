/**
 * Live check: the support assistant triages (handles simple issues itself, even when asked for a
 * person; only real problems become team requests, with a summary), and live chat shows the
 * agent's first name to the customer and the customer's details to the agent.
 *   STACK=CodaqDev npx tsx eval/support-triage.ts
 * One throwaway account; a few cheap assistant calls; the Admin API Lambda as a staff identity.
 */
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const STAGE = STACK.replace(/^Codaq/, "").toLowerCase();
const fail: string[] = [];
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 260)}`}`);
  if (!ok) fail.push(n);
};
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const lambda = new LambdaClient({});
const h = new Harness(STACK);
const AGENT = { sub: `eval-agent-${Date.now().toString(36)}`, email: "eval-agent@codaq.test" };

async function staff(method: string, path: string, body?: unknown) {
  const [p, qs = ""] = path.split("?");
  const event = { version: "2.0", routeKey: "$default", rawPath: p, rawQueryString: qs, queryStringParameters: Object.fromEntries(new URLSearchParams(qs)), headers: {}, body: body ? JSON.stringify(body) : undefined, isBase64Encoded: false, requestContext: { http: { method, path: p }, authorizer: { jwt: { claims: { sub: AGENT.sub, email: AGENT.email, "cognito:groups": "[CUSTOMER_SUPPORT_ADMIN]" } } } } };
  const r = await lambda.send(new InvokeCommand({ FunctionName: `codaq-${STAGE}-adminapi`, Payload: Buffer.from(JSON.stringify(event)) }));
  const out = JSON.parse(Buffer.from(r.Payload!).toString()) as { statusCode: number; body: string };
  return { status: out.statusCode, body: JSON.parse(out.body || "{}") as Record<string, any> };
}
const setPlan = (plan: string) => ddb.send(new UpdateCommand({ TableName: h.out.TableName!, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": plan } }));
type Turn = { role: "user" | "assistant"; text: string };
async function chat(sessionId: string, turns: Turn[]) {
  const r = await h.api("POST", "/assistant/chat", { sessionId, turns, page: { path: "/support" } });
  return r.body as { reply: string; needsHuman: boolean; severity: string; summary?: string; topic: string; handoff: { available: boolean; reason?: string } };
}

try {
  await h.setup(1_000_000);
  await setPlan("PRO");
  await staff("PUT", "/v1/me/profile", { fullName: "Grace Hopper", title: "Support" });

  // ── Simple issue + "I want a human": the assistant helps, no ticket ─────────
  const s1 = `eval-simple-${Date.now().toString(36)}`;
  const q1: Turn[] = [{ role: "user", text: "I want to speak to a human. My preview is blank after the last change." }];
  const a1 = await chat(s1, q1);
  check("asking for a person about a blank preview is handled here (simple)", a1.severity === "simple" && a1.needsHuman === false, { severity: a1.severity, reply: a1.reply.slice(0, 160) });
  check("…and it starts fixing it (steps, or a diagnostic question)", /fix with ai|restore|reload|refresh|code tab|error/i.test(a1.reply) && !/ticket|pass(ed)? (this|it) to/i.test(a1.reply), a1.reply.slice(0, 200));
  const h1 = await h.api("POST", "/assistant/handoff", { sessionId: s1, topic: a1.topic, turns: [...q1, { role: "assistant", text: a1.reply }] });
  check("a team request for a simple issue is refused by the server", h1.status === 409 && h1.body.error === "ASSISTANT_CAN_HELP", h1.body);
  const a1b = await chat(`eval-q-${Date.now().toString(36)}`, [{ role: "user", text: "Let me talk to a real person. How do I cancel my plan?" }]);
  check("a how-to question with 'real person' stays with the assistant", a1b.severity === "simple" && /cancel/i.test(a1b.reply), { severity: a1b.severity, reply: a1b.reply.slice(0, 160) });

  // ── Real problem with details: needs the team, summary, ticket ──────────────
  const s2 = `eval-team-${Date.now().toString(36)}`;
  const q2: Turn[] = [
    {
      role: "user",
      text: "I was charged twice for the Plus plan on 26 October 2026, two payments of $20 within a minute, payment references PAY-8812 and PAY-8813. My plan only shows once. I already reloaded Plans & credits and waited an hour. I want the duplicate refunded.",
    },
  ];
  const a2 = await chat(s2, q2);
  check("a duplicate charge with details needs the team", a2.severity === "needs_team" && a2.needsHuman === true && a2.handoff.available === true, { severity: a2.severity, reply: a2.reply.slice(0, 160), handoff: a2.handoff });
  check("…with a factual summary for the team", Boolean(a2.summary && /charg|refund/i.test(a2.summary) && /PAY-881/.test(a2.summary)), a2.summary);
  const h2 = await h.api("POST", "/assistant/handoff", { sessionId: s2, topic: a2.topic, turns: [...q2, { role: "assistant", text: a2.reply }] });
  check("the request is created", h2.status === 201 && Boolean(h2.body.ticket?.ref), h2.body);
  const t2 = h2.body.ticket?.id as string | undefined;
  if (t2) {
    const view = await staff("GET", `/v1/support/tickets/${t2}`);
    const firstMsg = String(view.body.messages?.[0]?.body ?? "");
    check("staff see the AI summary first, then the conversation", /Summary:/.test(firstMsg) && /PAY-881/.test(firstMsg) && /--- Conversation ---/.test(firstMsg), firstMsg.slice(0, 200));
    check("…and the ticket goes to Billing", view.body.ticket?.department === "billing", view.body.ticket?.department);
  }

  // ── Free plan: the assistant still helps, but no team request ──────────────
  await setPlan("FREE");
  const s3 = `eval-free-${Date.now().toString(36)}`;
  const a3 = await chat(s3, q2);
  check("on Free a real problem can't be sent to the team (paid plans only)", a3.handoff.available === false, a3.handoff);
  const h3 = await h.api("POST", "/assistant/handoff", { sessionId: s3, topic: "billing", turns: q2 });
  check("…and the server refuses it", h3.status === 403, h3.body.error);

  // ── Live chat: the agent's first name; the customer's details for the agent ─
  await setPlan("PRO");
  const start = await h.api("POST", "/support/live", { body: "Hi, quick question about my project." });
  const chatId = start.body.ticket?.id as string;
  check("customer starts a live chat; nobody has it yet", start.status === 201 && !start.body.agent, start.body.agent);
  const detail = await staff("GET", `/v1/support/tickets/${chatId}`);
  const c = detail.body.customer;
  check("the agent sees the customer's details (name, email, plan, customer ID, credit, projects)", Boolean(c && c.email && c.plan === "PRO" && "customerId" in c && typeof c.balanceMicro === "number" && "projects" in c), c);
  const early = await staff("POST", `/v1/support/tickets/${chatId}/reply`, { body: "Hi!", internal: false });
  check("an agent can't message the customer before taking the case", early.status === 403 && early.body.error === "TAKE_CASE_FIRST", early.body);
  const note = await staff("POST", `/v1/support/tickets/${chatId}/reply`, { body: "Checking their project first.", internal: true });
  check("…but can leave an internal note", note.status === 200);
  const peek = await h.api("GET", "/support/live");
  check("the customer sees neither the blocked message nor the note", (peek.body.chat?.messages ?? []).every((m: { author: string }) => m.author === "customer"));
  const take = await staff("POST", `/v1/support/tickets/${chatId}/update`, { assignToMe: true });
  check("the agent takes the case", take.status === 200 && take.body.ticket?.assigneeName === "Grace Hopper", take.body.ticket?.assigneeName);
  await staff("POST", `/v1/support/tickets/${chatId}/reply`, { body: "Hi! I'm Grace, happy to help. What's the question?", internal: false });
  const after = await h.api("GET", "/support/live");
  check("the customer now sees who is helping: Grace", after.body.chat?.agent?.firstName === "Grace", after.body.chat?.agent);
  const staffMsg = (after.body.chat?.messages ?? []).find((m: { author: string }) => m.author === "staff");
  check("…the reply shows 'Grace from Codaq Support' (first name only)", staffMsg?.authorName === "Grace from Codaq Support", staffMsg?.authorName);
  check("…and never the agent's email or surname", !JSON.stringify(after.body).includes("Hopper") && !JSON.stringify(after.body).includes(AGENT.email));
  const assigned = await staff("GET", `/v1/support/tickets/${chatId}`);
  check("taking the case is recorded in the history", assigned.body.ticket?.assigneeName === "Grace Hopper" && (assigned.body.events ?? []).some((e: { kind: string }) => e.kind === "assigned"), assigned.body.ticket?.assigneeName);
} finally {
  await ddb.send(new DeleteCommand({ TableName: h.out.TableName!, Key: { PK: `STAFF#${AGENT.sub}`, SK: "PROFILE" } })).catch(() => undefined);
  await h.teardown();
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
