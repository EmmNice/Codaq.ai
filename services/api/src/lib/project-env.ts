/**
 * A project's environment variables: one PROJECT#<id>/ENV item, the values encrypted together
 * with KMS under the owner's context ({ sub, projectId }). `keys` is stored in the clear so
 * callers can tell what is set without decrypting. Used by the deploy panel, managed databases
 * and the agent's request_secret.
 */
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { isValidEnvKey } from "../deploy/env-vars.js";
import { decryptSecret, encryptSecret } from "./crypto.js";
import { ddb, nowIso } from "./db.js";
import { env } from "./env.js";

export const MAX_VARS = 100;
export const MAX_VALUE = 8000;
export const envKey = (projectId: string) => ({ PK: `PROJECT#${projectId}`, SK: "ENV" });

export async function loadProjectEnv(sub: string, projectId: string): Promise<Record<string, string>> {
  const item = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: envKey(projectId) }))).Item;
  if (!item?.data) return {};
  return JSON.parse(await decryptSecret(String(item.data), { sub, projectId })) as Record<string, string>;
}

/** Names of the variables that are set (no decryption). */
export async function projectEnvKeys(projectId: string): Promise<string[]> {
  const item = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: envKey(projectId), ProjectionExpression: "#k", ExpressionAttributeNames: { "#k": "keys" } }))).Item;
  return (item?.keys as string[] | undefined) ?? [];
}

export async function saveProjectEnv(sub: string, projectId: string, vars: Record<string, string>) {
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: { ...envKey(projectId), type: "PROJECT_ENV", sub, data: await encryptSecret(JSON.stringify(vars), { sub, projectId }), keys: Object.keys(vars), updatedAt: nowIso() },
    }),
  );
}

export class ProjectEnvError extends Error {
  constructor(public code: "INVALID_KEY" | "INVALID_VALUE" | "TOO_MANY_VARS", message: string) {
    super(message);
  }
}

/** Sets (or replaces) one variable, keeping the others. */
export async function setProjectVar(sub: string, projectId: string, name: string, value: string) {
  if (!isValidEnvKey(name)) throw new ProjectEnvError("INVALID_KEY", `"${name}" is not a valid variable name (use UPPER_SNAKE_CASE).`);
  if (!value || value.length > MAX_VALUE) throw new ProjectEnvError("INVALID_VALUE", `The value must be 1-${MAX_VALUE} characters.`);
  const current = await loadProjectEnv(sub, projectId);
  current[name] = value;
  if (Object.keys(current).length > MAX_VARS) throw new ProjectEnvError("TOO_MANY_VARS", `A project can have at most ${MAX_VARS} variables.`);
  await saveProjectEnv(sub, projectId, current);
}
