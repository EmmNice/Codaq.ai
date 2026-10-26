/**
 * Newer models AWS hasn't enabled for this account yet (models.ts `access: "pending"`).
 *
 * Bedrock's GetFoundationModelAvailability is not a reliable signal (it reports AVAILABLE for
 * models that still return AccessDeniedException), so the hourly job makes one tiny real call to
 * each pending model and records the result. A model appears for customers (on the plans
 * entitlements.ts gives it) only after a call succeeds, and disappears again if access is lost.
 */
import { BedrockClient, ListFoundationModelsCommand } from "@aws-sdk/client-bedrock";
import { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { MODELS, PENDING_MODELS } from "@codaq/core";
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

/**
 * Models AWS offers that are NOT in Codaq's catalog (e.g. a new Claude release). They can't be
 * offered automatically, because each needs a label, a verified price and a plan, so the job only
 * tells staff which ones actually answer a call; staff then add the ones worth offering.
 */
export interface DiscoveredModel extends ModelAccessEntry {
  name: string;
  provider: string;
  /** The id that answered (or was tried): the `us.` profile when the model needs one. */
  callId: string;
}
export type Discovered = Record<string, DiscoveredModel>;
/** Bound the hourly cost and run time; refused calls are free, an answer costs a fraction of a cent. */
const MAX_DISCOVERY_PROBES = 80;
const DISCOVERY_PARALLEL = 8;
const control = new BedrockClient({ maxAttempts: 2 });

export async function discoveredModels(): Promise<Discovered> {
  try {
    const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: MODEL_ACCESS_KEY }));
    return (res.Item?.discovered as Discovered | undefined) ?? {};
  } catch {
    return {};
  }
}

/** Text chat models AWS lists as active here, minus the ones Codaq already has. */
export async function uncataloguedModels(): Promise<{ id: string; name: string; provider: string; callId: string }[]> {
  const known = new Set(Object.values(MODELS).map((m) => m.bedrockModelId?.replace(/^(us|global)\./, "")).filter(Boolean));
  const r = await control.send(new ListFoundationModelsCommand({ byOutputModality: "TEXT" }));
  return (r.modelSummaries ?? [])
    .filter((s) => s.modelId && s.modelLifecycle?.status === "ACTIVE" && !known.has(s.modelId) && s.inputModalities?.includes("TEXT"))
    // The SDK's type predates INFERENCE_PROFILE, which Bedrock does return.
    .filter((s) => (s.inferenceTypesSupported as string[] | undefined)?.some((t) => t === "ON_DEMAND" || t === "INFERENCE_PROFILE"))
    .map((s) => ({
      id: s.modelId!,
      name: s.modelName ?? s.modelId!,
      provider: s.providerName ?? "",
      callId: s.inferenceTypesSupported?.includes("ON_DEMAND") ? s.modelId! : `us.${s.modelId}`,
    }));
}

async function discover(before: Discovered, now: string): Promise<{ discovered: Discovered; newlyCallable: string[] }> {
  const list = await uncataloguedModels().catch((e) => {
    console.warn("model discovery unavailable", (e as Error).name);
    return null;
  });
  if (!list) return { discovered: before, newlyCallable: [] };
  const discovered: Discovered = {};
  const newlyCallable: string[] = [];
  // Providers Codaq already offers come first (a new Claude matters more than an unknown vendor),
  // newest-looking ids first within each, so the cap never hides the releases that matter.
  const ours = new Set(Object.values(MODELS).map((m) => m.bedrockModelId?.replace(/^(us|global)\./, "").split(".")[0]).filter(Boolean));
  const rank = (id: string) => (ours.has(id.split(".")[0]!) ? 0 : 1);
  const todo = [...list].sort((a, b) => rank(a.id) - rank(b.id) || b.id.localeCompare(a.id)).slice(0, MAX_DISCOVERY_PROBES);
  for (let i = 0; i < todo.length; i += DISCOVERY_PARALLEL) {
    const batch = todo.slice(i, i + DISCOVERY_PARALLEL);
    const results = await Promise.all(batch.map((m) => probe(m.callId)));
    batch.forEach((m, j) => {
      const r = results[j]!;
      const prev = before[m.id];
      if (!r.ok && r.transient && prev) {
        discovered[m.id] = { ...prev, checkedAt: now, error: r.error };
        return;
      }
      discovered[m.id] = { name: m.name, provider: m.provider, callId: m.callId, ok: r.ok, checkedAt: now, ...(r.ok ? { since: prev?.ok ? prev.since : now } : { error: r.error }) };
      if (r.ok && !prev?.ok) newlyCallable.push(m.id);
    });
  }
  return { discovered, newlyCallable };
}

/** Run by jobs/model-access.ts. Returns the models whose status changed. */
export async function checkModelAccess(): Promise<{ access: ModelAccess; granted: string[]; lost: string[]; discovered: Discovered; newlyCallable: string[] }> {
  cached = null;
  const before = await modelAccess();
  const beforeDiscovered = await discoveredModels();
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
  const { discovered, newlyCallable } = await discover(beforeDiscovered, now);
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...MODEL_ACCESS_KEY, type: "CONFIG", models: next, discovered, updatedAt: now } }));
  cached = { at: Date.now(), value: next };
  for (const id of granted) await audit({ actor: "system:model-access", action: "MODEL_ACCESS_GRANTED", target: id, details: {} }).catch(() => undefined);
  for (const id of lost) await audit({ actor: "system:model-access", action: "MODEL_ACCESS_LOST", target: id, details: { error: next[id]?.error } }).catch(() => undefined);
  for (const id of newlyCallable) await audit({ actor: "system:model-access", action: "MODEL_DISCOVERED", target: id, details: { name: discovered[id]?.name } }).catch(() => undefined);
  return { access: next, granted, lost, discovered, newlyCallable };
}

/** For tests. */
export function resetModelAccessCache() {
  cached = null;
}
