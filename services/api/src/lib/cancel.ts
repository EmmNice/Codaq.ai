import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "./db.js";
import { env } from "./env.js";

/** Written by the WebSocket "stop" message; read by the generation worker. */
export const cancelKey = (generationId: string) => ({ PK: `CANCEL#${generationId}`, SK: "CANCEL" });

/**
 * Whether the task's owner asked to stop it. The stop message can name any generation id, so
 * only a cancel record written by the same user counts.
 */
export async function isCancelled(generationId: string, sub: string): Promise<boolean> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: cancelKey(generationId), ConsistentRead: true }));
  return Boolean(r.Item && r.Item.sub === sub);
}
