/**
 * Live check: a case someone is handling can't be taken from them (only released or handed over
 * by them, or reassigned by a supervisor with a recorded reason); and a resolved request is
 * finished for the customer (no reply, no reopen).
 *   STACK=CodaqDev npx tsx eval/case-locks.ts
 */
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const STAGE = STACK.replace(/^Codaq/, "").toLowerCase();
const fail: string[] = [];
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 220)}`}`);
  if (!ok) fail.push(n);
};
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const lambda = new LambdaClient({});
const h = new Harness(STACK);
const run = Date.now().toString(36);
const ADA = { sub: `eval-ada-${run}`, email: `ada-${run}@codaq.test`, groups: "[CUSTOMER_SUPPORT_ADMIN]", name: "Ada Lovelace" };
const BEN = { sub: `eval-ben-${run}`, email: `ben-${run}@codaq.test`, groups: "[CUSTOMER_SUPPORT_ADMIN]", name: "Ben Carson" };
const SUP = { sub: `eval-sup-${run}`, email: `sup-${run}@codaq.test`, groups: "[SUPER_ADMIN]", name: "Sam Supervisor" };

async function as(who: typeof ADA, method: string, path: string, body?: unknown) {
  const [p, qs = ""] = path.split("?");
  const event = { version: "2.0", routeKey: "$default", rawPath: p, rawQueryString: qs, queryStringParameters: Object.fromEntries(new URLSearchParams(qs)), headers: {}, body: body ? JSON.stringify(body) : undefined, isBase64Encoded: false, requestContext: { http: { method, path: p }, authorizer: { jwt: { claims: { sub: who.sub, email: who.email, "cognito:groups": who.groups } } } } };
  const r = await lambda.send(new InvokeCommand({ FunctionName: `codaq-${STAGE}-adminapi`, Payload: Buffer.from(JSON.stringify(event)) }));
  const out = JSON.parse(Buffer.from(r.Payload!).toString()) as { statusCode: number; body: string };
  return { status: out.statusCode, body: JSON.parse(out.body || "{}") as Record<string, any> };
}

try {
  await h.setup(1_000_000);
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName!, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": "PRO" } }));
  for (const s of [ADA, BEN, SUP]) await as(s, "PUT", "/v1/me/profile", { fullName: s.name });

  const t = await h.api("POST", "/support/tickets", { subject: "My published app shows an old version", body: "I published twice but the live link still shows yesterday's page.", category: "build" });
  const id = t.body.ticket?.id as string;
  check("customer opens a request", t.status === 201 && Boolean(id));

  // ── One owner per case ──────────────────────────────────────────────────
  const take = await as(ADA, "POST", `/v1/support/tickets/${id}/update`, { assignToMe: true });
  check("Ada takes the case", take.status === 200 && take.body.ticket?.assigneeName === "Ada Lovelace");
  const steal = await as(BEN, "POST", `/v1/support/tickets/${id}/update`, { assignToMe: true });
  check("Ben can't take it while Ada is handling it", steal.status === 409 && steal.body.error === "CASE_HELD", steal.body);
  const release = await as(BEN, "POST", `/v1/support/tickets/${id}/update`, { unassign: true });
  check("Ben can't release Ada's case", release.status === 409, release.body.error);
  const hand = await as(BEN, "POST", `/v1/support/tickets/${id}/transfer`, { department: "support", assigneeSub: BEN.sub, note: "I'll take this one" });
  check("Ben can't hand Ada's case to himself", hand.status === 409, hand.body.error);
  const benReply = await as(BEN, "POST", `/v1/support/tickets/${id}/reply`, { body: "Hello", internal: false });
  check("Ben can't message the customer", benReply.status === 403 && benReply.body.error === "TAKE_CASE_FIRST", benReply.body.error);
  const benNote = await as(BEN, "POST", `/v1/support/tickets/${id}/reply`, { body: "FYI: a CDN refresh fixes this.", internal: true });
  check("Ben can still leave Ada an internal note", benNote.status === 200);
  const supNoReason = await as(SUP, "POST", `/v1/support/tickets/${id}/update`, { assignToMe: true });
  check("a supervisor needs a reason to reassign", supNoReason.status === 400 && supNoReason.body.error === "REASON_REQUIRED", supNoReason.body.error);
  const sup = await as(SUP, "POST", `/v1/support/tickets/${id}/update`, { assignToMe: true, overrideReason: "Ada is off sick today" });
  const ev = (sup.body.events ?? []) as { kind: string; note?: string }[];
  check("a supervisor reassigns it with a reason, recorded in the history", sup.status === 200 && sup.body.ticket?.assigneeName === "Sam Supervisor" && ev.some((e) => /Supervisor reassigned it from Ada Lovelace: Ada is off sick/.test(e.note ?? "")), ev.at(-1));
  const supRelease = await as(SUP, "POST", `/v1/support/tickets/${id}/update`, { unassign: true });
  check("the holder releases the case (makes it available)", supRelease.status === 200 && !supRelease.body.ticket?.assigneeName);
  const benTakes = await as(BEN, "POST", `/v1/support/tickets/${id}/update`, { assignToMe: true });
  check("once released, Ben can take it", benTakes.status === 200 && benTakes.body.ticket?.assigneeName === "Ben Carson");
  await as(BEN, "POST", `/v1/support/tickets/${id}/reply`, { body: "Publish again and refresh: it's fixed now.", internal: false });

  // ── Resolved is final for the customer ──────────────────────────────────
  const resolved = await as(BEN, "POST", `/v1/support/tickets/${id}/update`, { status: "resolved" });
  check("Ben resolves it", resolved.status === 200 && resolved.body.ticket?.status === "resolved");
  const staffAfter = await as(BEN, "POST", `/v1/support/tickets/${id}/reply`, { body: "One more thing…", internal: false });
  check("staff can't reply to the customer on a resolved case", staffAfter.status === 409 && staffAfter.body.error === "TICKET_FINISHED", staffAfter.body);
  const noteAfter = await as(BEN, "POST", `/v1/support/tickets/${id}/reply`, { body: "Closed after the customer confirmed.", internal: true });
  check("…internal notes are still allowed for the record", noteAfter.status === 200);
  const reply = await h.api("POST", `/support/tickets/${id}/messages`, { body: "Actually one more thing" });
  check("the customer can't reply to a resolved request", reply.status === 409 && reply.body.error === "TICKET_CLOSED", reply.body);
  const reopen = await h.api("POST", `/support/tickets/${id}/status`, { status: "open" });
  check("…and can't reopen it", reopen.status >= 400, reopen.status);
  const view = await h.api("GET", `/support/tickets/${id}`);
  check("it stays resolved", view.body.ticket?.status === "resolved", view.body.ticket?.status);
  const fresh = await h.api("POST", "/support/tickets", { subject: "A new question about domains", body: "How long does DNS take to work for my custom domain?", category: "other" });
  check("they can start a new request instead", fresh.status === 201);
  const staffReopen = await as(BEN, "POST", `/v1/support/tickets/${id}/update`, { status: "open" });
  check("staff can still reopen it if needed", staffReopen.status === 200 && staffReopen.body.ticket?.status === "open");
} finally {
  for (const s of [ADA, BEN, SUP]) await ddb.send(new DeleteCommand({ TableName: h.out.TableName!, Key: { PK: `STAFF#${s.sub}`, SK: "PROFILE" } })).catch(() => undefined);
  await h.teardown();
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
