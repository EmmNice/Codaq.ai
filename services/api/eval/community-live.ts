/**
 * Live check: paid live support and the Ambassador program, customer side through the real API and
 * staff side through the real Admin API Lambda.
 *   STACK=CodaqDev npx tsx eval/community-live.ts
 * Throwaway simulator account (shared test lock), no model calls, deleted at the end. Emails go to
 * the SES mailbox simulator.
 */
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const STAGE = STACK.replace(/^Codaq/, "").toLowerCase();
const fail: string[] = [];
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 180)}`}`);
  if (!ok) fail.push(n);
};
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const lambda = new LambdaClient({});
const h = new Harness(STACK);

async function staff(method: string, path: string, body?: unknown) {
  const event = {
    version: "2.0",
    routeKey: "$default",
    rawPath: path.split("?")[0],
    rawQueryString: path.split("?")[1] ?? "",
    queryStringParameters: Object.fromEntries(new URLSearchParams(path.split("?")[1] ?? "")),
    headers: {},
    body: body ? JSON.stringify(body) : undefined,
    isBase64Encoded: false,
    requestContext: { http: { method, path: path.split("?")[0] }, authorizer: { jwt: { claims: { sub: "eval-staff", email: "eval-staff@codaq.test", "cognito:groups": "[SUPER_ADMIN]" } } } },
  };
  const r = await lambda.send(new InvokeCommand({ FunctionName: `codaq-${STAGE}-adminapi`, Payload: Buffer.from(JSON.stringify(event)) }));
  const out = JSON.parse(Buffer.from(r.Payload!).toString()) as { statusCode: number; body: string };
  return { status: out.statusCode, body: JSON.parse(out.body || "{}") as Record<string, any> };
}
const setPlan = (plan: string) =>
  ddb.send(new UpdateCommand({ TableName: h.out.TableName!, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": plan } }));

try {
  await h.setup(1_000_000);
  // Staff need a full name on their profile before the console lets them act.
  await staff("PUT", "/v1/me/profile", { fullName: "Eval Staff", title: "Automated check" });

  // ── Live support ──────────────────────────────────────────────────────────
  await setPlan("FREE");
  const free = await h.api("GET", "/support/live");
  check("Free: live chat is not available", free.status === 200 && free.body.available === false, free.body);
  const freeSend = await h.api("POST", "/support/live", { body: "hello" });
  check("Free: sending is refused with an upgrade message", freeSend.status === 402 && freeSend.body.error === "LIVE_SUPPORT_PAID", freeSend.body);
  await setPlan("PRO");
  const first = await h.api("POST", "/support/live", { body: "Hi, my preview stays blank after a build." });
  check("Paid: first message starts a live chat", first.status === 201 && first.body.messages?.length === 1, first.body.ticket);
  const ticketId = first.body.ticket?.id as string;
  const second = await h.api("POST", "/support/live", { body: "It's the newspaper project." });
  check("Paid: the next message joins the same chat", second.status === 200 && second.body.ticket?.id === ticketId && second.body.messages.length === 2);
  const inbox = await staff("GET", "/v1/support/tickets?channel=live");
  check("Console: the chat is in Live chats", inbox.status === 200 && inbox.body.tickets.some((t: { id: string; channel?: string }) => t.id === ticketId && t.channel === "live"), inbox.status);
  await staff("POST", `/v1/support/tickets/${ticketId}/update`, { assignToMe: true }); // take the case before replying
  const reply = await staff("POST", `/v1/support/tickets/${ticketId}/reply`, { body: "Thanks! Looking at it now.", internal: false });
  check("Console: staff reply is saved", reply.status === 200, reply.status);
  const seen = await h.api("GET", "/support/live");
  check("Paid: the customer sees the staff reply", seen.body.chat?.messages.some((m: { author: string; body: string }) => m.author === "staff" && m.body.includes("Looking at it")), seen.body.chat?.messages?.length);
  const resolved = await staff("POST", `/v1/support/tickets/${ticketId}/update`, { status: "resolved" });
  const after = await h.api("GET", "/support/live");
  check("Resolved chats close; the next message starts a new one", resolved.status === 200 && after.body.chat === null, after.body);
  const oldRoute = await h.api("GET", "/support/tickets");
  check("Existing support tickets still work through the new routes", oldRoute.status === 200 && Array.isArray(oldRoute.body.tickets));
  const unknown = await h.api("GET", "/support/nothing-here");
  check("Unknown support paths are 404", unknown.status === 404, unknown.status);

  // ── Ambassador program ────────────────────────────────────────────────────
  const info = await h.api("GET", "/community/ambassador");
  check("Apply form is prefilled with the account's email", info.status === 200 && typeof info.body.prefill?.email === "string" && info.body.prefill.email.includes("@") && info.body.application === null, info.body.prefill);
  const form = {
    fullName: "Ada Builder",
    country: "Nigeria",
    role: "developer",
    building: "A booking app for barbers in Lagos with payments and reminders.",
    goals: "Launch to 50 barbershops and teach my community to build with AI.",
    howCodaqHelps: "Faster builds and a database without devops.",
    whyAmbassador: "I run a tech meetup and want to bring more builders to Codaq.",
    community: "Lagos dev meetup, 300 members",
    hoursPerWeek: "3-5",
    links: ["https://github.com/example"],
    agree: true,
  };
  const bad = await h.api("POST", "/community/ambassador", { ...form, building: "short" });
  check("Too-short answers are refused", bad.status === 400, bad.status);
  const applied = await h.api("POST", "/community/ambassador", form);
  check("Application is saved as pending", applied.status === 201 && applied.body.application?.status === "pending", applied.body.application?.status);
  const again = await h.api("POST", "/community/ambassador", form);
  check("A second application while pending is refused", again.status === 409, again.status);
  const list = await staff("GET", "/v1/ambassadors?status=pending");
  check("Console: the application is in To review", list.status === 200 && list.body.applications.some((a: { sub: string }) => a.sub === h.sub), list.status);
  const decided = await staff("POST", `/v1/ambassadors/${h.sub}/decision`, { decision: "approved", note: "Welcome!", reason: "eval approval" });
  check("Console: approve", decided.status === 200 && decided.body.application?.status === "approved", decided.body);
  const mine = await h.api("GET", "/community/ambassador");
  check("The applicant sees they're approved", mine.body.application?.status === "approved");
} finally {
  if (h.sub) await ddb.send(new DeleteCommand({ TableName: h.out.TableName!, Key: { PK: `AMBASSADOR#${h.sub}`, SK: "APPLICATION" } })).catch(() => undefined);
  await h.teardown().catch((e) => console.warn("cleanup", e));
}
console.log(fail.length ? `\n${fail.length} FAILED` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);
