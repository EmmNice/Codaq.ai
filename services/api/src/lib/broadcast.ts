/**
 * Emails every customer account (plan changes, service notices). A broadcast is one item
 * (BROADCAST#<id>) that the broadcast job works through page by page, re-invoking itself before
 * its time runs out, so it scales past a single Lambda run. Each customer gets a message at most
 * once per broadcast (email idempotency key), even if a page is retried.
 */
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { PLANS, planModelsChanged, type EmailContent, type PlanId, type PlanModelChange } from "@codaq/core";
import { ddb, newId, nowIso } from "./db.js";
import { env } from "./env.js";
import { emailLinks, sendEmail } from "./email.js";

export type BroadcastKind = "plan-models";

export interface Broadcast {
  id: string;
  kind: BroadcastKind;
  status: "queued" | "sending" | "done" | "failed";
  /** For plan-models: what changed, per plan (plan display names and model labels). */
  changes: PlanModelChange[];
  createdBy: string;
  createdAt: string;
  sent: number;
  skipped: number;
  failed: number;
  finishedAt?: string;
}

const key = (id: string) => ({ PK: `BROADCAST#${id}`, SK: "META" });
const lambda = new LambdaClient({});

export async function startBroadcast(kind: BroadcastKind, changes: PlanModelChange[], createdBy: string): Promise<Broadcast> {
  const b: Broadcast = { id: newId(), kind, status: "queued", changes, createdBy, createdAt: nowIso(), sent: 0, skipped: 0, failed: 0 };
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...key(b.id), type: "BROADCAST", ...b, GSI2PK: "BROADCASTS", GSI2SK: `${b.createdAt}#${b.id}` } }));
  await lambda.send(new InvokeCommand({ FunctionName: env.required("BROADCAST_FUNCTION"), InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ broadcastId: b.id })) }));
  return b;
}

export async function getBroadcast(id: string): Promise<Broadcast | null> {
  return ((await ddb.send(new GetCommand({ TableName: env.tableName, Key: key(id) }))).Item as Broadcast | undefined) ?? null;
}

export async function recentBroadcasts(limit = 10): Promise<Broadcast[]> {
  const r = await ddb.send(new QueryCommand({ TableName: env.tableName, IndexName: "GSI2", KeyConditionExpression: "GSI2PK = :p", ExpressionAttributeValues: { ":p": "BROADCASTS" }, ScanIndexForward: false, Limit: limit }));
  return (r.Items ?? []) as Broadcast[];
}

function contentFor(b: Broadcast, plan: PlanId): EmailContent {
  return planModelsChanged({ changes: b.changes, yourPlanName: PLANS[plan]?.name ?? plan }, emailLinks());
}

/** Accounts that shouldn't get announcements. */
const SKIP_STATUS = new Set(["BANNED", "PENDING_DELETION"]);

/** Sends one page of the broadcast. Returns the cursor for the next page, or null when done. */
export async function sendBroadcastPage(b: Broadcast, cursor: Record<string, unknown> | undefined, pageSize = 50) {
  const page = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI2",
      KeyConditionExpression: "GSI2PK = :pk",
      ExpressionAttributeValues: { ":pk": "USERS" },
      ProjectionExpression: "#s, email, #p, #st",
      ExpressionAttributeNames: { "#s": "sub", "#p": "plan", "#st": "status" },
      ExclusiveStartKey: cursor,
      Limit: pageSize,
    }),
  );
  const counts = { sent: 0, skipped: 0, failed: 0 };
  for (const u of page.Items ?? []) {
    if (!u.email || SKIP_STATUS.has(String(u.status))) {
      counts.skipped++;
      continue;
    }
    const r = await sendEmail({ to: String(u.email), category: "noreply", content: contentFor(b, (u.plan as PlanId) ?? "FREE"), idempotencyKey: `broadcast:${b.id}:${u.sub}` });
    if (r.sent) counts.sent++;
    else if (r.skipped) counts.skipped++;
    else counts.failed++;
  }
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: key(b.id),
      UpdateExpression: "SET #st = :s ADD sent :a, skipped :b, failed :c",
      ExpressionAttributeNames: { "#st": "status" },
      ExpressionAttributeValues: { ":s": "sending", ":a": counts.sent, ":b": counts.skipped, ":c": counts.failed },
    }),
  );
  return { next: page.LastEvaluatedKey ?? null, counts };
}

export async function finishBroadcast(id: string, status: "done" | "failed") {
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: key(id), UpdateExpression: "SET #st = :s, finishedAt = :t", ExpressionAttributeNames: { "#st": "status" }, ExpressionAttributeValues: { ":s": status, ":t": nowIso() } }));
}

/** Hands the rest of the broadcast to a fresh invocation. */
export async function continueBroadcast(broadcastId: string, cursor: Record<string, unknown>) {
  await lambda.send(new InvokeCommand({ FunctionName: env.required("BROADCAST_FUNCTION"), InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ broadcastId, cursor })) }));
}
