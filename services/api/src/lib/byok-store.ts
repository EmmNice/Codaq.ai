/**
 * Stored BYOK keys: USER#<sub> / BYOK#<provider>. Only the sealed (AES-256-GCM, KMS envelope) key
 * is stored, never the plaintext. Reads for the app return metadata only.
 */
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { BYOK_INFO, byokAllowed, maskKey, type ByokModel, type ByokProvider } from "@codaq/core";
import { openKey, sealKey, type SealedKey } from "./byok-crypto.js";
import { ddb, nowIso } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";
import { getProfile } from "./ledger.js";

const key = (sub: string, provider: ByokProvider) => ({ PK: `USER#${sub}`, SK: `BYOK#${provider}` });

export interface ByokSummary {
  provider: ByokProvider;
  label: string;
  hint: string;
  model: string;
  /** The models this key can use (from the provider), with names. */
  models: ByokModel[];
  modelsCheckedAt?: string;
  enabled: boolean;
  validatedAt: string;
  lastUsedAt?: string;
  /** The last problem the provider reported when Codaq used the key (cleared after a good call or a re-save). */
  problem?: { code: string; message: string; at: string };
}

const summary = (i: Record<string, unknown>): ByokSummary => ({
  provider: i.provider as ByokProvider,
  label: BYOK_INFO[i.provider as ByokProvider].label,
  hint: String(i.hint),
  model: String(i.model),
  // Older items stored plain ids.
  models: ((i.models as (string | ByokModel)[] | undefined) ?? []).map((m) => (typeof m === "string" ? { id: m, name: m } : m)),
  modelsCheckedAt: (i.modelsCheckedAt as string | undefined) ?? (i.validatedAt as string | undefined),
  enabled: i.enabled !== false,
  validatedAt: String(i.validatedAt),
  lastUsedAt: i.lastUsedAt as string | undefined,
  problem: i.problem as ByokSummary["problem"],
});

/** Remembers that the provider refused the key (no credit, revoked…), so Settings can say so. */
export async function markKeyProblem(sub: string, provider: ByokProvider, code: string, message: string): Promise<void> {
  await ddb
    .send(new UpdateCommand({ TableName: env.tableName, Key: key(sub, provider), UpdateExpression: "SET problem = :p", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":p": { code, message: message.slice(0, 300), at: nowIso() } } }))
    .catch(() => undefined);
}

export async function clearKeyProblem(sub: string, provider: ByokProvider): Promise<void> {
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: key(sub, provider), UpdateExpression: "REMOVE problem", ConditionExpression: "attribute_exists(problem)" })).catch(() => undefined);
}

/** Paid plans only. Checked on every BYOK route and again whenever a key is used. */
export async function requireByokPlan(sub: string): Promise<void> {
  const p = await getProfile(sub);
  if (!p || !byokAllowed(p.plan)) throw new HttpError(403, "PLAN_REQUIRED", "Using your own API keys is available on paid plans. Upgrade to add one.");
}

export async function listKeys(sub: string): Promise<ByokSummary[]> {
  const r = await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :b)", ExpressionAttributeValues: { ":p": `USER#${sub}`, ":b": "BYOK#" } }));
  return (r.Items ?? []).map(summary);
}

export async function saveKey(sub: string, provider: ByokProvider, plaintext: string, model: string, models: ByokModel[]): Promise<ByokSummary> {
  const sealed = await sealKey(plaintext, sub, provider);
  const now = nowIso();
  const item = { ...key(sub, provider), type: "BYOK", provider, sealed, hint: maskKey(plaintext), model, models: models.slice(0, 500), modelsCheckedAt: now, enabled: true, validatedAt: now, createdAt: now };
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: item }));
  return summary(item);
}

export async function updateKey(sub: string, provider: ByokProvider, patch: { enabled?: boolean; model?: string }): Promise<ByokSummary> {
  const sets: string[] = [];
  const values: Record<string, unknown> = {};
  if (patch.enabled !== undefined) (sets.push("enabled = :e"), (values[":e"] = patch.enabled));
  if (patch.model !== undefined) (sets.push("model = :m"), (values[":m"] = patch.model));
  const r = await ddb
    .send(new UpdateCommand({ TableName: env.tableName, Key: key(sub, provider), UpdateExpression: `SET ${sets.join(", ")}`, ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: values, ReturnValues: "ALL_NEW" }))
    .catch((e) => {
      if ((e as { name?: string }).name === "ConditionalCheckFailedException") throw new HttpError(404, "KEY_NOT_FOUND", "No key saved for this provider.");
      throw e;
    });
  return summary(r.Attributes!);
}

/** Replaces the stored model list (after a refresh). */
export async function saveModelList(sub: string, provider: ByokProvider, models: ByokModel[]): Promise<void> {
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: key(sub, provider), UpdateExpression: "SET models = :m, modelsCheckedAt = :t", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":m": models.slice(0, 500), ":t": nowIso() } }));
}

/** The plaintext key for a settings action (refresh models, test a model), decrypted in memory. */
export async function storedKey(sub: string, provider: ByokProvider): Promise<string> {
  const item = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: key(sub, provider) }))).Item;
  if (!item) throw new HttpError(404, "KEY_NOT_FOUND", "No key saved for this provider.");
  return openKey(item.sealed as SealedKey, sub, provider);
}

export async function deleteKey(sub: string, provider: ByokProvider): Promise<void> {
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: key(sub, provider) }));
}

/**
 * The plaintext key for a task, decrypted in memory, or an error a customer can act on. Checks the
 * plan again (a downgraded account can't keep using BYOK) and that the key is enabled.
 */
export async function keyForTask(sub: string, provider: ByokProvider): Promise<{ apiKey: string; model: string }> {
  await requireByokPlan(sub);
  const item = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: key(sub, provider) }))).Item;
  if (!item) throw new HttpError(400, "BYOK_NOT_SET", `You haven't added your ${BYOK_INFO[provider].label} key yet. Add it in Settings → API integration.`);
  if (item.enabled === false) throw new HttpError(400, "BYOK_DISABLED", `Your ${BYOK_INFO[provider].label} key is turned off. Turn it on in Settings → API integration.`);
  const apiKey = await openKey(item.sealed as SealedKey, sub, provider);
  void ddb.send(new UpdateCommand({ TableName: env.tableName, Key: key(sub, provider), UpdateExpression: "SET lastUsedAt = :t", ExpressionAttributeValues: { ":t": nowIso() } })).catch(() => undefined);
  return { apiKey, model: String(item.model) };
}
