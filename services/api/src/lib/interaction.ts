/**
 * Talking to a running agent task.
 *
 *   steer       the user sends a message while the task runs; the agent applies it at its next step
 *   permission  the agent asks before a sensitive step; the user allows or declines
 *   answer      the agent asks a question (ask_user); the user's next message is the answer
 *   secret      the agent asks for an API key (request_secret); the user saves it or skips
 *   details     before building a business website: name, address, phone… or "keep building"
 *
 * The WebSocket handler writes the user's side; the worker polls. Every record carries the
 * user's id and the worker only accepts records from the task's owner, so naming somebody
 * else's task id does nothing.
 */
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";

const steerPk = (generationId: string) => `STEER#${generationId}`;
const permKey = (generationId: string, requestId: string) => ({ PK: `PERM#${generationId}`, SK: requestId });

/**
 * Build Board steering that isn't a chat message: pause/resume, plan edits, "Revert to here",
 * "Reject this change". It travels on the same per-task queue as messages, so order is kept.
 */
export type BoardControl =
  | { op: "pause" }
  | { op: "resume" }
  | { op: "plan"; steps: { id?: string; title: string }[] }
  | { op: "revert"; checkpointId: string }
  | { op: "reject_edit"; eventId: string };

export async function putSteer(sub: string, generationId: string, clientId: string, text: string, control?: BoardControl) {
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: { PK: steerPk(generationId), SK: `${nowIso()}#${clientId}`, sub, clientId, text, ...(control ? { control } : {}), ttl: ttlIn(6 * 3600) },
    }),
  );
}

/** Returns a poller that yields each of the owner's new messages exactly once, oldest first. */
export function steerPoller(sub: string, generationId: string) {
  let after = "";
  return async (): Promise<{ id: string; text: string; control?: BoardControl }[]> => {
    const r = await ddb.send(
      new QueryCommand({
        TableName: env.tableName,
        KeyConditionExpression: after ? "PK = :pk AND SK > :after" : "PK = :pk",
        ExpressionAttributeValues: { ":pk": steerPk(generationId), ...(after ? { ":after": after } : {}) },
        ConsistentRead: true,
      }),
    );
    const items = r.Items ?? [];
    if (items.length) after = String(items.at(-1)!.SK);
    return items.filter((i) => i.sub === sub).map((i) => ({ id: String(i.clientId), text: String(i.text), ...(i.control ? { control: i.control as BoardControl } : {}) }));
  };
}

export type PermissionDecision = "approved" | "denied";

export async function putDecision(sub: string, generationId: string, requestId: string, decision: PermissionDecision, /** "Modify": what the user wants instead. */ note?: string) {
  // Only the task's own user can answer, and another account can't overwrite their answer.
  await ddb
    .send(
      new PutCommand({
        TableName: env.tableName,
        Item: { ...permKey(generationId, requestId), sub, decision, ...(note ? { note: note.slice(0, 2000) } : {}), decidedAt: nowIso(), ttl: ttlIn(6 * 3600) },
        ConditionExpression: "attribute_not_exists(PK) OR #s = :sub",
        ExpressionAttributeNames: { "#s": "sub" },
        ExpressionAttributeValues: { ":sub": sub },
      }),
    )
    .catch((e) => {
      if ((e as { name?: string }).name !== "ConditionalCheckFailedException") throw e;
    });
}

/**
 * request_secret: the worker writes a pending request (which variable, whose project); the WS
 * handler checks it belongs to the caller, stores the value in the project's environment itself
 * and marks the request saved/skipped. The value never touches this record.
 */
export interface SecretRequest {
  sub: string;
  ownerSub: string;
  projectId: string;
  name: string;
  status: "pending" | SecretOutcome;
}
export type SecretOutcome = "saved" | "skipped";
const secretKey = (generationId: string, requestId: string) => ({ PK: `PERM#${generationId}`, SK: `SECRET#${requestId}` });

export async function putSecretRequest(generationId: string, requestId: string, req: Omit<SecretRequest, "status">) {
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...secretKey(generationId, requestId), ...req, status: "pending", createdAt: nowIso(), ttl: ttlIn(3600) } }));
}

/** The caller's still-pending request, or null (unknown, someone else's, or already answered). */
export async function pendingSecretRequest(sub: string, generationId: string, requestId: string): Promise<SecretRequest | null> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: secretKey(generationId, requestId), ConsistentRead: true }));
  const item = r.Item as SecretRequest | undefined;
  return item && item.sub === sub && item.status === "pending" ? item : null;
}

export async function resolveSecretRequest(sub: string, generationId: string, requestId: string, status: SecretOutcome) {
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: secretKey(generationId, requestId),
      UpdateExpression: "SET #s = :s, decidedAt = :now",
      ConditionExpression: "#s = :pending AND #u = :sub",
      ExpressionAttributeNames: { "#s": "status", "#u": "sub" },
      ExpressionAttributeValues: { ":s": status, ":pending": "pending", ":sub": sub, ":now": nowIso() },
    }),
  );
}

export async function getSecretOutcome(sub: string, generationId: string, requestId: string): Promise<SecretOutcome | null> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: secretKey(generationId, requestId), ConsistentRead: true }));
  const status = r.Item && r.Item.sub === sub ? r.Item.status : null;
  return status === "saved" || status === "skipped" ? status : null;
}

/** The user's answer to a business-details request: values, or skip (keep building with placeholders). */
export interface DetailsAnswer {
  values: Record<string, string>;
  skip: boolean;
}
const detailsKey = (generationId: string, requestId: string) => ({ PK: `PERM#${generationId}`, SK: `DETAILS#${requestId}` });

export async function putDetails(sub: string, generationId: string, requestId: string, answer: DetailsAnswer) {
  // First answer wins, and only the task's own user can answer.
  await ddb
    .send(
      new PutCommand({
        TableName: env.tableName,
        Item: { ...detailsKey(generationId, requestId), sub, values: answer.values, skip: answer.skip, decidedAt: nowIso(), ttl: ttlIn(3600) },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    )
    .catch((e) => {
      if ((e as { name?: string }).name !== "ConditionalCheckFailedException") throw e;
    });
}

/** The user started typing: the worker gives them DETAILS_HOLD_SECONDS more (once). */
export async function holdDetails(sub: string, generationId: string, requestId: string) {
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { PK: `PERM#${generationId}`, SK: `DETAILSHOLD#${requestId}`, sub, at: nowIso(), ttl: ttlIn(3600) } }));
}
export async function detailsHeld(sub: string, generationId: string, requestId: string): Promise<boolean> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `PERM#${generationId}`, SK: `DETAILSHOLD#${requestId}` }, ConsistentRead: true }));
  return Boolean(r.Item && r.Item.sub === sub);
}

export async function getDetails(sub: string, generationId: string, requestId: string): Promise<DetailsAnswer | null> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: detailsKey(generationId, requestId), ConsistentRead: true }));
  if (!r.Item || r.Item.sub !== sub) return null;
  return { values: (r.Item.values as Record<string, string>) ?? {}, skip: Boolean(r.Item.skip) };
}

export async function getDecision(sub: string, generationId: string, requestId: string): Promise<PermissionDecision | null> {
  return (await getDecisionRecord(sub, generationId, requestId))?.decision ?? null;
}

/** The decision and, for "Modify", what the user asked for instead. */
export async function getDecisionRecord(sub: string, generationId: string, requestId: string): Promise<{ decision: PermissionDecision; note?: string } | null> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: permKey(generationId, requestId), ConsistentRead: true }));
  if (!r.Item || r.Item.sub !== sub) return null;
  return { decision: r.Item.decision as PermissionDecision, ...(typeof r.Item.note === "string" ? { note: r.Item.note } : {}) };
}
