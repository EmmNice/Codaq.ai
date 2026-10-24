/**
 * Talking to a running agent task.
 *
 *   steer       the user sends a message while the task runs; the agent applies it at its next step
 *   permission  the agent asks before a sensitive step; the user allows or declines
 *   answer      the agent asks a question (ask_user); the user's next message is the answer
 *
 * The WebSocket handler writes the user's side; the worker polls. Every record carries the
 * user's id and the worker only accepts records from the task's owner, so naming somebody
 * else's task id does nothing.
 */
import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";

const steerPk = (generationId: string) => `STEER#${generationId}`;
const permKey = (generationId: string, requestId: string) => ({ PK: `PERM#${generationId}`, SK: requestId });

export async function putSteer(sub: string, generationId: string, clientId: string, text: string) {
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: { PK: steerPk(generationId), SK: `${nowIso()}#${clientId}`, sub, clientId, text, ttl: ttlIn(6 * 3600) },
    }),
  );
}

/** Returns a poller that yields each of the owner's new messages exactly once, oldest first. */
export function steerPoller(sub: string, generationId: string) {
  let after = "";
  return async (): Promise<{ id: string; text: string }[]> => {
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
    return items.filter((i) => i.sub === sub).map((i) => ({ id: String(i.clientId), text: String(i.text) }));
  };
}

export type PermissionDecision = "approved" | "denied";

export async function putDecision(sub: string, generationId: string, requestId: string, decision: PermissionDecision) {
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...permKey(generationId, requestId), sub, decision, decidedAt: nowIso(), ttl: ttlIn(6 * 3600) } }));
}

export async function getDecision(sub: string, generationId: string, requestId: string): Promise<PermissionDecision | null> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: permKey(generationId, requestId), ConsistentRead: true }));
  return r.Item && r.Item.sub === sub ? (r.Item.decision as PermissionDecision) : null;
}
