/**
 * Live check: staff profiles (full name required), names in the audit log, departments, and
 * handing support tickets to a department or a person with a note.
 *   STACK=CodaqDev npx tsx eval/staff-departments.ts
 * Calls the real Admin API Lambda as two throwaway staff identities; one throwaway customer.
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
const LEAD = { sub: `eval-lead-${run}`, email: `eval-lead-${run}@codaq.test`, groups: "[SUPER_ADMIN]" };
const BILL = { sub: `eval-bill-${run}`, email: `eval-bill-${run}@codaq.test`, groups: "[CUSTOMER_SUPPORT_ADMIN]" };

async function as(who: typeof LEAD, method: string, path: string, body?: unknown) {
  const event = {
    version: "2.0",
    routeKey: "$default",
    rawPath: path.split("?")[0],
    rawQueryString: path.split("?")[1] ?? "",
    queryStringParameters: Object.fromEntries(new URLSearchParams(path.split("?")[1] ?? "")),
    headers: {},
    body: body ? JSON.stringify(body) : undefined,
    isBase64Encoded: false,
    requestContext: { http: { method, path: path.split("?")[0] }, authorizer: { jwt: { claims: { sub: who.sub, email: who.email, "cognito:groups": who.groups } } } },
  };
  const r = await lambda.send(new InvokeCommand({ FunctionName: `codaq-${STAGE}-adminapi`, Payload: Buffer.from(JSON.stringify(event)) }));
  const out = JSON.parse(Buffer.from(r.Payload!).toString()) as { statusCode: number; body: string };
  return { status: out.statusCode, body: JSON.parse(out.body || "{}") as Record<string, any> };
}

try {
  await h.setup(1_000_000);
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName!, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": "SCALE" } }));

  // ── Profile: full name required ─────────────────────────────────────────
  const me0 = await as(LEAD, "GET", "/v1/me");
  check("a new staff member's profile is incomplete", me0.status === 200 && me0.body.staff?.profileComplete === false, me0.body.staff);
  const blocked = await as(LEAD, "GET", "/v1/support/tickets");
  check("…and the console refuses everything else until they add their name", blocked.status === 403 && blocked.body.error === "PROFILE_INCOMPLETE", blocked.body);
  const oneWord = await as(LEAD, "PUT", "/v1/me/profile", { fullName: "Ada" });
  check("a single name is refused (first and last needed)", oneWord.status === 400, oneWord.body);
  const saved = await as(LEAD, "PUT", "/v1/me/profile", { fullName: "Ada  Lovelace", title: "Support lead" });
  check("a full name is saved (extra spaces tidied)", saved.status === 200 && saved.body.profile?.fullName === "Ada Lovelace", saved.body);
  const me1 = await as(LEAD, "GET", "/v1/me");
  check("/me now has the name and the profile is complete", me1.body.staff?.name === "Ada Lovelace" && me1.body.staff?.profileComplete === true);
  await as(BILL, "PUT", "/v1/me/profile", { fullName: "Grace Hopper", title: "Billing specialist" });

  // ── Departments ─────────────────────────────────────────────────────────
  const noReason = await as(LEAD, "POST", `/v1/staff/${BILL.sub}/departments`, { departments: ["billing"] });
  check("changing departments needs a reason", noReason.status === 400);
  const deps = await as(LEAD, "POST", `/v1/staff/${BILL.sub}/departments`, { departments: ["billing"], reason: "Joins the billing team" });
  check("a staff manager puts Grace in Billing", deps.status === 200 && JSON.stringify(deps.body.profile?.departments) === '["billing"]', deps.body);
  await as(LEAD, "POST", `/v1/staff/${LEAD.sub}/departments`, { departments: ["support", "operations"], reason: "Lead covers support and operations" });
  const notManager = await as(BILL, "POST", `/v1/staff/${LEAD.sub}/departments`, { departments: ["billing"], reason: "trying" });
  check("someone without staff management can't change departments", notManager.status === 403, notManager.status);

  // ── Audit log carries the name ──────────────────────────────────────────
  const audit = await as(LEAD, "GET", `/v1/audit?actor=${encodeURIComponent(`staff:${LEAD.sub}`)}`);
  const entries = (audit.body.entries ?? audit.body.items ?? []) as { action: string; details?: { staffName?: string } }[];
  check("the audit log shows Ada's name on her actions", entries.length > 0 && entries.every((e) => e.details?.staffName === "Ada Lovelace"), entries.slice(0, 3).map((e) => [e.action, e.details?.staffName]));

  // ── Tickets: department, hand-over, history ─────────────────────────────
  const t = await h.api("POST", "/support/tickets", { subject: "I was charged twice this month", body: "My card shows two charges for Scale.", category: "billing" });
  const ticketId = (t.body.ticket?.id ?? t.body.id) as string;
  check("customer opens a billing ticket", t.status === 201 && Boolean(ticketId), t.body);
  const detail0 = await as(LEAD, "GET", `/v1/support/tickets/${ticketId}`);
  check("a billing ticket starts in the Billing department", detail0.body.ticket?.department === "billing", detail0.body.ticket?.department);
  const people = await as(LEAD, "GET", "/v1/support/assignees");
  check("the hand-over list shows people with their departments", (people.body.assignees ?? []).some((p: { sub: string; name: string; departments: string[] }) => p.sub === BILL.sub && p.name === "Grace Hopper" && p.departments.includes("billing")), people.body.assignees?.length);
  const wrongDept = await as(LEAD, "POST", `/v1/support/tickets/${ticketId}/transfer`, { department: "technical", assigneeSub: BILL.sub, note: "Please look" });
  check("handing to someone outside that department is refused", wrongDept.status === 400 && wrongDept.body.error === "NOT_IN_DEPARTMENT", wrongDept.body);
  const noNote = await as(LEAD, "POST", `/v1/support/tickets/${ticketId}/transfer`, { department: "billing", assigneeSub: BILL.sub, note: "" });
  check("a hand-over needs a note", noNote.status === 400);
  const handed = await as(LEAD, "POST", `/v1/support/tickets/${ticketId}/transfer`, { department: "billing", assigneeSub: BILL.sub, note: "Two Scale charges on 26 Oct. I checked Bachs: both captured. Please refund one." });
  check("Ada hands it to Grace in Billing with a note", handed.status === 200 && handed.body.ticket?.assigneeName === "Grace Hopper" && handed.body.ticket?.department === "billing", handed.body.ticket);
  const ev = (handed.body.events ?? []) as { kind: string; byName: string; note?: string; to?: string }[];
  check("the ticket history records who handed it, to whom, and the note", ev.some((e) => e.kind === "transferred" && e.byName === "Ada Lovelace" && /Grace Hopper/.test(e.to ?? "") && /refund one/.test(e.note ?? "")), ev);
  check("the hand-over is also an internal note in the thread", (handed.body.messages ?? []).some((m: { internal?: boolean; body: string; authorName: string }) => m.internal && m.authorName === "Ada Lovelace" && /Handed over to Billing/.test(m.body)));
  const mine = await as(BILL, "GET", "/v1/support/tickets?mine=1");
  check("it's in Grace's 'Assigned to me' queue", (mine.body.tickets ?? []).some((x: { id: string }) => x.id === ticketId));
  const billingQ = await as(BILL, "GET", "/v1/support/tickets?department=billing");
  const techQ = await as(BILL, "GET", "/v1/support/tickets?department=technical");
  check("…and in the Billing queue, not Technical", (billingQ.body.tickets ?? []).some((x: { id: string }) => x.id === ticketId) && !(techQ.body.tickets ?? []).some((x: { id: string }) => x.id === ticketId));
  await as(BILL, "POST", `/v1/support/tickets/${ticketId}/reply`, { body: "I've refunded the second charge. It shows in 3-5 days.", internal: false });
  const customerView = await h.api("GET", `/support/tickets/${ticketId}`);
  const staffMsg = (customerView.body.messages ?? []).find((m: { author: string }) => m.author === "staff");
  check("the customer sees the reply from 'Grace from Codaq Support'", staffMsg?.authorName === "Grace from Codaq Support", staffMsg?.authorName);
  check("the customer never sees the internal hand-over note", !(customerView.body.messages ?? []).some((m: { body: string }) => /Handed over/.test(m.body)));
  const queueHandover = await as(BILL, "POST", `/v1/support/tickets/${ticketId}/transfer`, { department: "technical", note: "Customer also says the build failed after the refund." });
  check("hand to a department's queue (no person): it's unassigned in Technical", queueHandover.status === 200 && queueHandover.body.ticket?.department === "technical" && !queueHandover.body.ticket?.assigneeName, queueHandover.body.ticket);
} finally {
  for (const s of [LEAD, BILL]) await ddb.send(new DeleteCommand({ TableName: h.out.TableName!, Key: { PK: `STAFF#${s.sub}`, SK: "PROFILE" } })).catch(() => undefined);
  await h.teardown();
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
