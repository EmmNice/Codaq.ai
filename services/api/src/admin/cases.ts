/**
 * Cases: staff investigations (a bug several customers hit, an incident, a billing problem).
 * A case can be opened from a support ticket or on its own, collects notes as the work goes on,
 * and is marked solved when it's done. Every change is on the case's timeline and in the audit log.
 *
 *   CASE#<id> / META               header (GSI2 CASES, newest first)
 *   CASE#<id> / EVENT#<iso>#<id>   timeline: created, note, status, severity, assignee, link
 */
import { GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { ddb, newId, nowIso } from "../lib/db.js";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/http.js";
import { getTicket } from "../lib/support.js";
import { decodeCursor, encodeCursor, staffAudit } from "./common.js";
import type { Staff } from "./rbac.js";
import { findCustomer } from "./users.js";

export const CASE_STATUSES = ["open", "investigating", "solved", "closed"] as const;
export const CASE_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

export const CreateCaseBody = z.object({
  title: z.string().trim().min(4).max(160),
  description: z.string().trim().min(4).max(8000),
  severity: z.enum(CASE_SEVERITIES).default("medium"),
  ticketId: z.string().max(64).optional(),
  /** Customer ID (cdq_…), email or internal id. */
  customer: z.string().trim().max(200).optional(),
});
export const CaseNoteBody = z.object({ body: z.string().trim().min(1).max(8000) });
export const CaseUpdateBody = z
  .object({
    status: z.enum(CASE_STATUSES).optional(),
    severity: z.enum(CASE_SEVERITIES).optional(),
    assignToMe: z.boolean().optional(),
    unassign: z.boolean().optional(),
    /** Required when marking solved: what was wrong and what fixed it. */
    resolution: z.string().trim().min(4).max(4000).optional(),
    linkTicketId: z.string().max(64).optional(),
  })
  .refine((b) => b.status !== "solved" || b.resolution, { message: "Say what fixed it when marking a case solved.", path: ["resolution"] });

const meta = (id: string) => ({ PK: `CASE#${id}`, SK: "META" });
const caseRef = (id: string) => id.replace(/[^a-z0-9]/gi, "").slice(-6).toUpperCase();

function eventItem(id: string, staff: Staff, kind: string, data: Record<string, unknown>) {
  const at = nowIso();
  return { PK: `CASE#${id}`, SK: `EVENT#${at}#${newId().slice(0, 6)}`, type: "CASE_EVENT", kind, by: staff.email, at, ...data };
}

export async function createCase(staff: Staff, body: z.infer<typeof CreateCaseBody>) {
  let customer: { sub: string; email: string; customerId?: string } | null = null;
  if (body.customer) {
    const p = await findCustomer(body.customer);
    if (!p) throw new HttpError(404, "CUSTOMER_NOT_FOUND", "No customer with that ID or email.");
    customer = { sub: p.sub, email: p.email, customerId: p.customerId };
  }
  let ticket: { id: string; ref: string; subject: string } | null = null;
  if (body.ticketId) {
    const t = (await getTicket(body.ticketId)).header;
    if (!t) throw new HttpError(404, "TICKET_NOT_FOUND");
    ticket = { id: t.id, ref: t.ref, subject: t.subject };
    if (!customer) customer = { sub: t.sub, email: t.email };
  }
  const id = newId();
  const at = nowIso();
  const header = {
    ...meta(id),
    type: "CASE",
    id,
    ref: caseRef(id),
    title: body.title,
    description: body.description,
    severity: body.severity,
    status: "open" as CaseStatus,
    assignee: staff.email,
    createdBy: staff.email,
    createdAt: at,
    updatedAt: at,
    customers: customer ? [customer] : [],
    tickets: ticket ? [ticket] : [],
    GSI2PK: "CASES",
    GSI2SK: `${at}#${id}`,
  };
  await ddb.send(
    new TransactWriteCommand({
      TransactItems: [
        { Put: { TableName: env.tableName, Item: header, ConditionExpression: "attribute_not_exists(PK)" } },
        { Put: { TableName: env.tableName, Item: eventItem(id, staff, "created", { text: body.description }) } },
      ],
    }),
  );
  await staffAudit(staff, "CASE_CREATE", id, { title: body.title, severity: body.severity, ticket: ticket?.ref });
  return { case: header };
}

export async function listCases(status: string | undefined, cursor?: string) {
  const r = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI2",
      KeyConditionExpression: "GSI2PK = :pk",
      FilterExpression: status && status !== "all" ? "#s = :s" : undefined,
      ExpressionAttributeNames: status && status !== "all" ? { "#s": "status" } : undefined,
      ExpressionAttributeValues: { ":pk": "CASES", ...(status && status !== "all" ? { ":s": status } : {}) },
      ScanIndexForward: false,
      Limit: 100,
      ExclusiveStartKey: decodeCursor(cursor),
    }),
  );
  return { cases: (r.Items ?? []).map(({ PK, SK, GSI2PK, GSI2SK, ...c }) => c), cursor: encodeCursor(r.LastEvaluatedKey) };
}

export async function caseDetail(id: string) {
  const [h, events] = await Promise.all([
    ddb.send(new GetCommand({ TableName: env.tableName, Key: meta(id) })),
    ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :e)", ExpressionAttributeValues: { ":pk": `CASE#${id}`, ":e": "EVENT#" } })),
  ]);
  if (!h.Item) throw new HttpError(404, "CASE_NOT_FOUND");
  const { PK, SK, GSI2PK, GSI2SK, ...c } = h.Item;
  return { case: c, timeline: (events.Items ?? []).map(({ PK: _p, SK: _s, ...e }) => e) };
}

export async function addCaseNote(staff: Staff, id: string, body: z.infer<typeof CaseNoteBody>) {
  await ddb.send(
    new TransactWriteCommand({
      TransactItems: [
        { Update: { TableName: env.tableName, Key: meta(id), UpdateExpression: "SET updatedAt = :now", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":now": nowIso() } } },
        { Put: { TableName: env.tableName, Item: eventItem(id, staff, "note", { text: body.body }) } },
      ],
    }),
  ).catch((e) => {
    if ((e as { name?: string }).name === "TransactionCanceledException") throw new HttpError(404, "CASE_NOT_FOUND");
    throw e;
  });
  return caseDetail(id);
}

export async function updateCase(staff: Staff, id: string, body: z.infer<typeof CaseUpdateBody>) {
  const { case: current } = await caseDetail(id);
  const sets: string[] = ["updatedAt = :now"];
  const values: Record<string, unknown> = { ":now": nowIso() };
  const names: Record<string, string> = {};
  const events: Record<string, unknown>[] = [];
  if (body.status && body.status !== current.status) {
    sets.push("#s = :s");
    names["#s"] = "status";
    values[":s"] = body.status;
    if (body.status === "solved") {
      sets.push("resolution = :r", "solvedAt = :now", "solvedBy = :by");
      values[":r"] = body.resolution;
      values[":by"] = staff.email;
    }
    events.push(eventItem(id, staff, "status", { from: current.status, to: body.status, text: body.resolution }));
  }
  if (body.severity && body.severity !== current.severity) {
    sets.push("severity = :sev");
    values[":sev"] = body.severity;
    events.push(eventItem(id, staff, "severity", { from: current.severity, to: body.severity }));
  }
  if (body.assignToMe || body.unassign) {
    sets.push("assignee = :a");
    values[":a"] = body.assignToMe ? staff.email : null;
    events.push(eventItem(id, staff, "assignee", { to: body.assignToMe ? staff.email : null }));
  }
  if (body.linkTicketId) {
    const t = (await getTicket(body.linkTicketId)).header;
    if (!t) throw new HttpError(404, "TICKET_NOT_FOUND");
    const tickets = (current.tickets as { id: string }[]) ?? [];
    if (!tickets.some((x) => x.id === t.id)) {
      sets.push("tickets = list_append(if_not_exists(tickets, :empty), :t)");
      values[":t"] = [{ id: t.id, ref: t.ref, subject: t.subject }];
      values[":empty"] = [];
      events.push(eventItem(id, staff, "link", { ticket: t.ref }));
    }
  }
  if (!events.length) return caseDetail(id);
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: meta(id), UpdateExpression: `SET ${sets.join(", ")}`, ExpressionAttributeNames: Object.keys(names).length ? names : undefined, ExpressionAttributeValues: values }));
  for (const e of events) await ddb.send(new PutCommand({ TableName: env.tableName, Item: e }));
  await staffAudit(staff, "CASE_UPDATE", id, { ...body });
  return caseDetail(id);
}
