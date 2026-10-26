/**
 * Support tickets data layer, shared by the customer API (http/support.ts) and the staff console
 * (admin/support.ts). Authorization is decided by the callers; this module only stores and reads.
 *
 * Layout (single table):
 *   TICKET#<id> / META                   ticket header (status, subject, owner, counters)
 *     GSI1PK USER#<sub>  GSI1SK TICKET#<updatedAt>     → a customer's own tickets
 *     GSI2PK TICKETS     GSI2SK <updatedAt>#<id>       → staff inbox, newest activity first
 *   TICKET#<id> / MSG#<iso>#<msgId>      one message (customer or staff), oldest first
 */
import { GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { keys, statusAfterMessage, SUPPORT_LIMITS, ticketRef, type TicketCategory, type TicketPriority, type TicketStatus } from "@codaq/core";
import { ddb, newId, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";

const TTL_DAYS = 730; // keep support history 2 years

export interface TicketHeader {
  id: string;
  ref: string;
  sub: string;
  email: string;
  subject: string;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  projectId?: string;
  messageCount: number;
  lastAuthor: "customer" | "staff";
  assignee?: string;
  /** "live": a live chat (paid plans), answered in real time from the console's Live tab. */
  channel?: "live";
  createdAt: string;
  updatedAt: string;
}

export interface TicketMessage {
  id: string;
  author: "customer" | "staff";
  authorName: string;
  body: string;
  createdAt: string;
  /** Internal staff notes are never shown to the customer. */
  internal?: boolean;
}

function headerView(i: Record<string, any>): TicketHeader {
  return {
    id: i.id,
    ref: i.ref,
    sub: i.sub,
    email: i.email,
    subject: i.subject,
    category: i.category,
    priority: i.priority,
    status: i.status,
    projectId: i.projectId ?? undefined,
    messageCount: i.messageCount ?? 0,
    lastAuthor: i.lastAuthor,
    assignee: i.assignee ?? undefined,
    channel: i.channel === "live" ? "live" : undefined,
    createdAt: i.createdAt,
    updatedAt: i.updatedAt,
  };
}

export async function createTicket(input: {
  sub: string;
  email: string;
  name?: string;
  subject: string;
  body: string;
  category: TicketCategory;
  priority: TicketPriority;
  projectId?: string;
  context?: string;
  channel?: "live";
}): Promise<TicketHeader> {
  const id = newId();
  const iso = nowIso();
  const header = {
    ...keys.ticket(id),
    type: "TICKET",
    id,
    ref: ticketRef(id),
    sub: input.sub,
    email: input.email,
    subject: input.subject,
    category: input.category,
    priority: input.priority,
    status: "open" as TicketStatus,
    projectId: input.projectId ?? null,
    ...(input.channel ? { channel: input.channel } : {}),
    messageCount: 1,
    lastAuthor: "customer" as const,
    createdAt: iso,
    updatedAt: iso,
    GSI1PK: `USER#${input.sub}`,
    GSI1SK: `TICKET#${iso}`,
    GSI2PK: "TICKETS",
    GSI2SK: `${iso}#${id}`,
    ttl: ttlIn(TTL_DAYS * 86_400),
  };
  const msgId = newId();
  await ddb.send(
    new TransactWriteCommand({
      TransactItems: [
        { Put: { TableName: env.tableName, Item: header, ConditionExpression: "attribute_not_exists(PK)" } },
        {
          Put: {
            TableName: env.tableName,
            Item: {
              ...keys.ticketMessage(id, iso, msgId),
              type: "TICKET_MSG",
              id: msgId,
              author: "customer",
              authorName: input.name || input.email,
              body: input.body,
              // Diagnostic context (page, browser, recent errors) — staff-only, never echoed back.
              context: input.context ? input.context.slice(0, SUPPORT_LIMITS.contextMax) : undefined,
              createdAt: iso,
              ttl: ttlIn(TTL_DAYS * 86_400),
            },
          },
        },
      ],
    }),
  );
  return headerView(header);
}

export async function getTicket(id: string): Promise<{ header: TicketHeader; messages: (TicketMessage & { context?: string })[] }> {
  const [h, msgs] = await Promise.all([
    ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.ticket(id), ConsistentRead: true })),
    ddb.send(
      new QueryCommand({
        TableName: env.tableName,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :m)",
        ExpressionAttributeValues: { ":pk": `TICKET#${id}`, ":m": "MSG#" },
        Limit: SUPPORT_LIMITS.maxMessages,
      }),
    ),
  ]);
  if (!h.Item) throw new HttpError(404, "TICKET_NOT_FOUND", "That support request doesn't exist.");
  return {
    header: headerView(h.Item),
    messages: (msgs.Items ?? []).map((m) => ({
      id: m.id,
      author: m.author,
      authorName: m.authorName,
      body: m.body,
      createdAt: m.createdAt,
      internal: Boolean(m.internal),
      context: m.context,
    })),
  };
}

/** Adds a message and moves the ticket's status/ordering atomically. */
export async function addMessage(input: {
  id: string;
  author: "customer" | "staff";
  authorName: string;
  body: string;
  internal?: boolean;
  /** Customers may only post to their own ticket. */
  requireSub?: string;
}): Promise<TicketHeader> {
  const { header } = await getTicket(input.id);
  if (input.requireSub && header.sub !== input.requireSub) throw new HttpError(404, "TICKET_NOT_FOUND", "That support request doesn't exist.");
  if (header.status === "closed" && input.author === "customer") {
    throw new HttpError(409, "TICKET_CLOSED", "This request is closed. Reopen it or start a new one.");
  }
  if (header.messageCount >= SUPPORT_LIMITS.maxMessages) throw new HttpError(409, "TICKET_FULL", "This request has too many messages. Please open a new one.");

  const iso = nowIso();
  const msgId = newId();
  // Internal notes don't change the customer-visible status.
  const nextStatus = input.internal ? header.status : statusAfterMessage(input.author, header.status);
  await ddb.send(
    new TransactWriteCommand({
      TransactItems: [
        {
          Put: {
            TableName: env.tableName,
            Item: {
              ...keys.ticketMessage(input.id, iso, msgId),
              type: "TICKET_MSG",
              id: msgId,
              author: input.author,
              authorName: input.authorName,
              body: input.body,
              internal: input.internal || undefined,
              createdAt: iso,
              ttl: ttlIn(TTL_DAYS * 86_400),
            },
          },
        },
        {
          Update: {
            TableName: env.tableName,
            Key: keys.ticket(input.id),
            UpdateExpression: input.internal
              ? "SET updatedAt = :now, GSI2SK = :g2 ADD messageCount :one"
              : "SET #s = :st, lastAuthor = :a, updatedAt = :now, GSI1SK = :g1, GSI2SK = :g2 ADD messageCount :one",
            ConditionExpression: "attribute_exists(PK) AND messageCount < :max",
            ExpressionAttributeNames: input.internal ? undefined : { "#s": "status" },
            ExpressionAttributeValues: {
              ":now": iso,
              ":g2": `${iso}#${input.id}`,
              ":one": 1,
              ":max": SUPPORT_LIMITS.maxMessages,
              ...(input.internal ? {} : { ":st": nextStatus, ":a": input.author, ":g1": `TICKET#${iso}` }),
            },
          },
        },
      ],
    }),
  );
  return (await getTicket(input.id)).header;
}

export async function setTicketFields(id: string, fields: { status?: TicketStatus; priority?: TicketPriority; assignee?: string | null }): Promise<TicketHeader> {
  const sets: string[] = ["updatedAt = :now"];
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = { ":now": nowIso() };
  if (fields.status) {
    sets.push("#s = :st");
    names["#s"] = "status";
    values[":st"] = fields.status;
  }
  if (fields.priority) {
    sets.push("priority = :p");
    values[":p"] = fields.priority;
  }
  if (fields.assignee !== undefined) {
    sets.push("assignee = :as");
    values[":as"] = fields.assignee;
  }
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.ticket(id),
      UpdateExpression: `SET ${sets.join(", ")}`,
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeNames: Object.keys(names).length ? names : undefined,
      ExpressionAttributeValues: values,
    }),
  );
  return (await getTicket(id)).header;
}

export async function listCustomerTickets(sub: string): Promise<TicketHeader[]> {
  const res = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :t)",
      ExpressionAttributeValues: { ":pk": `USER#${sub}`, ":t": "TICKET#" },
      ScanIndexForward: false,
      Limit: 50,
    }),
  );
  return (res.Items ?? []).map(headerView);
}

export async function listInbox(status: string | undefined, cursor?: string, channel?: string) {
  const valid = status && ["open", "pending_customer", "resolved", "closed"].includes(status);
  const live = channel === "live";
  const filters = [valid ? "#s = :st" : "", live ? "#c = :live" : ""].filter(Boolean);
  const res = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI2",
      KeyConditionExpression: "GSI2PK = :pk",
      FilterExpression: filters.length ? filters.join(" AND ") : undefined,
      ExpressionAttributeNames: filters.length ? { ...(valid ? { "#s": "status" } : {}), ...(live ? { "#c": "channel" } : {}) } : undefined,
      ExpressionAttributeValues: { ":pk": "TICKETS", ...(valid ? { ":st": status } : {}), ...(live ? { ":live": "live" } : {}) },
      ScanIndexForward: false,
      Limit: 100,
      ExclusiveStartKey: cursor ? JSON.parse(Buffer.from(cursor, "base64url").toString()) : undefined,
    }),
  );
  return {
    tickets: (res.Items ?? []).map(headerView),
    cursor: res.LastEvaluatedKey ? Buffer.from(JSON.stringify(res.LastEvaluatedKey)).toString("base64url") : null,
  };
}

/** Counter of new tickets for the abuse guard. Returns the count after incrementing. */
export async function bumpDailyTicketCount(sub: string): Promise<number> {
  const day = new Date().toISOString().slice(0, 10);
  const res = await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: { PK: `RATE#TICKETS#${sub}`, SK: day },
      UpdateExpression: "ADD n :one SET #t = if_not_exists(#t, :ttl)",
      ExpressionAttributeNames: { "#t": "ttl" },
      ExpressionAttributeValues: { ":one": 1, ":ttl": ttlIn(2 * 86_400) },
      ReturnValues: "UPDATED_NEW",
    }),
  );
  return Number(res.Attributes?.n ?? 1);
}
