/**
 * Newer models AWS hasn't enabled for this account yet (models.ts `access: "pending"`).
 *
 * Bedrock's GetFoundationModelAvailability is not a reliable signal (it reports AVAILABLE for
 * models that still return AccessDeniedException), so the hourly job makes one tiny real call to
 * each pending model and records the result. A model appears for customers (on the plans
 * entitlements.ts gives it) only after a call succeeds, and disappears again if access is lost.
 */
import { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { PENDING_MODELS } from "@codaq/core";
import { audit } from "./audit.js";
import { bedrock } from "./bedrock.js";
import { ddb, nowIso } from "./db.js";
import { env } from "./env.js";

export const MODEL_ACCESS_KEY = { PK: "CONFIG", SK: "MODEL_ACCESS" } as const;
const CACHE_MS = 60_000;

export interface ModelAccessEntry {
  ok: boolean;
  checkedAt: string;
  /** When the model first answered. */
  since?: string;
  error?: string;
}
export type ModelAccess = Record<string, ModelAccessEntry>;

let cached: { at: number; value: ModelAccess } | null = null;

export async function modelAccess(): Promise<ModelAccess> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  try {
    const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: MODEL_ACCESS_KEY }));
    cached = { at: Date.now(), value: (res.Item?.models as ModelAccess | undefined) ?? {} };
  } catch (e) {
    console.warn("model access unavailable, keeping last known", e);
    cached = { at: Date.now(), value: cached?.value ?? {} };
  }
  return cached.value;
}

/** Pending models confirmed callable. Empty if unknown, so nothing unverified is ever offered. */
export async function approvedModels(): Promise<string[]> {
  const a = await modelAccess();
  return PENDING_MODELS.filter((m) => a[m.id]?.ok).map((m) => m.id);
}

/** Errors that mean "not enabled for this account" rather than a passing blip. */
const NO_ACCESS = new Set(["AccessDeniedException", "ValidationException", "ResourceNotFoundException"]);

async function probe(bedrockModelId: string): Promise<{ ok: boolean; error?: string; transient?: boolean }> {
  try {
    await bedrock.send(
      new ConverseCommand({ modelId: bedrockModelId, messages: [{ role: "user", content: [{ text: "Reply with OK." }] }], inferenceConfig: { maxTokens: 16 } }),
      { abortSignal: AbortSignal.timeout(20_000) },
    );
    return { ok: true };
  } catch (e) {
    const name = (e as { name?: string }).name ?? "Error";
    return { ok: false, error: `${name}: ${String((e as Error).message ?? "").slice(0, 160)}`, transient: !NO_ACCESS.has(name) };
  }
}

/** Run by jobs/model-access.ts. Returns the models whose status changed. */
export async function checkModelAccess(): Promise<{ access: ModelAccess; granted: string[]; lost: string[] }> {
  cached = null;
  const before = await modelAccess();
  const now = nowIso();
  const next: ModelAccess = {};
  const granted: string[] = [];
  const lost: string[] = [];
  for (const m of PENDING_MODELS) {
    const prev = before[m.id];
    const r = await probe(m.bedrockModelId);
    // A throttle or timeout says nothing about access: keep the previous verdict.
    if (!r.ok && r.transient && prev) {
      next[m.id] = { ...prev, checkedAt: now, error: r.error };
      continue;
    }
    next[m.id] = { ok: r.ok, checkedAt: now, ...(r.ok ? { since: prev?.ok ? prev.since : now } : { error: r.error }) };
    if (r.ok && !prev?.ok) granted.push(m.id);
    if (!r.ok && prev?.ok) lost.push(m.id);
  }
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...MODEL_ACCESS_KEY, type: "CONFIG", models: next, updatedAt: now } }));
  cached = { at: Date.now(), value: next };
  for (const id of granted) await audit({ actor: "system:model-access", action: "MODEL_ACCESS_GRANTED", target: id, details: {} }).catch(() => undefined);
  for (const id of lost) await audit({ actor: "system:model-access", action: "MODEL_ACCESS_LOST", target: id, details: { error: next[id]?.error } }).catch(() => undefined);
  return { access: next, granted, lost };
}

/** For tests. */
export function resetModelAccessCache() {
  cached = null;
}
