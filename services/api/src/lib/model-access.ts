/**
 * Newer models AWS hasn't enabled for this account yet (models.ts `access: "pending"`).
 *
 * Bedrock's GetFoundationModelAvailability is not a reliable signal (it reports AVAILABLE for
 * models that still return AccessDeniedException), so the hourly job makes one tiny real call to
 * each pending model and records the result. A model appears for customers (on the plans
 * entitlements.ts gives it) only after a call succeeds, and disappears again if access is lost.
 */
import { BedrockClient, ListFoundationModelsCommand } from "@aws-sdk/client-bedrock";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { MODELS, PENDING_MODELS } from "@codaq/core";
import { audit } from "./audit.js";
import { bedrock } from "./bedrock.js";
import { ddb, nowIso } from "./db.js";
import { env } from "./env.js";
import { flag } from "../llm/config.js";
import { converse as callModel } from "../llm/converse.js";

export const MODEL_ACCESS_KEY = { PK: "CONFIG", SK: "MODEL_ACCESS" } as const;
const CACHE_MS = 60_000;

export interface ModelAccessEntry {
  ok: boolean;
  checkedAt: string;
  /** When the model first answered. */
  since?: string;
  error?: string;
  /**
   * The id that actually answered, when AWS published the model under a different id than the one
   * in Codaq's catalog (e.g. with a date or version suffix). Calls use it from then on.
   */
  callId?: string;
}
export type ModelAccess = Record<string, ModelAccessEntry>;

let cached: { at: number; value: ModelAccess } | null = null;

/** The catalog's own ids, before any resolved id replaced them in this process. */
/** Newest Claude models: only probed once this stage calls Anthropic directly. */
const DIRECT_ONLY = new Set(["claude-fable-5-2", "claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"]);
const probed = () => PENDING_MODELS.filter((m) => flag("anthropicApi") || !DIRECT_ONLY.has(m.id));
const CATALOG_IDS: Record<string, string> = Object.fromEntries(PENDING_MODELS.map((m) => [m.id, m.bedrockModelId]));

/**
 * Points each approved model at the id that answered (every caller reads MODELS[id].bedrockModelId),
 * and back at the catalog id when there is none.
 */
export function applyResolvedIds(access: ModelAccess): void {
  for (const m of PENDING_MODELS) {
    const e = access[m.id];
    const id = e?.ok && e.callId ? e.callId : CATALOG_IDS[m.id]!;
    if (m.bedrockModelId !== id) (MODELS[m.id] as { bedrockModelId: string }).bedrockModelId = id;
  }
}

export async function modelAccess(): Promise<ModelAccess> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  try {
    const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: MODEL_ACCESS_KEY }));
    cached = { at: Date.now(), value: (res.Item?.models as ModelAccess | undefined) ?? {} };
  } catch (e) {
    console.warn("model access unavailable, keeping last known", e);
    cached = { at: Date.now(), value: cached?.value ?? {} };
  }
  applyResolvedIds(cached.value);
  return cached.value;
}

/** Comparable form of a Bedrock id: no region prefix, dots as dashes ("us.openai.gpt-6.1-sol" → "openai.gpt-6-1-sol"). */
const bare = (id: string) => id.replace(/^(us|global|eu|apac)\./, "").replace(/\./g, "-").toLowerCase();

/**
 * Ids AWS lists that are this catalog model under another name: the same id with a date or
 * version suffix ("anthropic.claude-opus-4-8-20261101-v1:0"), newest first, region profile first
 * when the model needs one. Never a different model ("claude-opus-5" is not "claude-opus-5-5").
 */
export function matchingIds(catalogId: string, listed: readonly { id: string; callId: string }[]): string[] {
  const want = bare(catalogId);
  // Only a date and/or a version: "-20261101", "-20261101-v1:0", "-v1", "-v1:0", "-1:0".
  const suffix = /^(-\d{8})?(-v\d+(:\d+)?|-\d+:\d+)?$/;
  return listed
    .filter((l) => {
      const b = bare(l.id);
      return b === want || (b.startsWith(want) && b.length > want.length && suffix.test(b.slice(want.length)));
    })
    .sort((a, b) => b.id.localeCompare(a.id))
    .map((l) => l.callId);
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
    await callModel(
      { modelId: bedrockModelId, messages: [{ role: "user", content: [{ text: "Reply with OK." }] }], inferenceConfig: { maxTokens: 16 } }, { purpose: "model-access", signal: AbortSignal.timeout(20_000) },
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

async function discover(before: Discovered, now: string, list: Awaited<ReturnType<typeof uncataloguedModels>> | null, claimed: ReadonlySet<string>): Promise<{ discovered: Discovered; newlyCallable: string[] }> {
  if (!list) return { discovered: before, newlyCallable: [] };
  // Ids that turned out to be a catalog model under another name aren't "new models".
  list = list.filter((m) => !claimed.has(m.callId));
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
  const listed = await uncataloguedModels().catch((e) => {
    console.warn("model discovery unavailable", (e as Error).name);
    return null;
  });
  const claimed = new Set<string>();
  for (const m of probed()) {
    const prev = before[m.id];
    const catalogId = CATALOG_IDS[m.id]!;
    // The catalog id first; when AWS refuses it as unknown, the same model under the id AWS lists.
    let r = await probe(catalogId);
    let callId: string | undefined;
    if (!r.ok && !r.transient && listed) {
      for (const alt of matchingIds(catalogId, listed).filter((id) => id !== catalogId).slice(0, 3)) {
        claimed.add(alt);
        const a = await probe(alt);
        if (a.ok) {
          r = a;
          callId = alt;
          break;
        }
      }
    }
    // A throttle or timeout says nothing about access: keep the previous verdict.
    if (!r.ok && r.transient && prev) {
      next[m.id] = { ...prev, checkedAt: now, error: r.error };
      continue;
    }
    next[m.id] = { ok: r.ok, checkedAt: now, ...(callId ? { callId } : {}), ...(r.ok ? { since: prev?.ok ? prev.since : now } : { error: r.error }) };
    if (r.ok && !prev?.ok) granted.push(m.id);
    if (!r.ok && prev?.ok) lost.push(m.id);
  }
  const { discovered, newlyCallable } = await discover(beforeDiscovered, now, listed, claimed);
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...MODEL_ACCESS_KEY, type: "CONFIG", models: next, discovered, updatedAt: now } }));
  cached = { at: Date.now(), value: next };
  applyResolvedIds(next);
  for (const id of granted) await audit({ actor: "system:model-access", action: "MODEL_ACCESS_GRANTED", target: id, details: next[id]?.callId ? { callId: next[id]!.callId } : {} }).catch(() => undefined);
  for (const id of lost) await audit({ actor: "system:model-access", action: "MODEL_ACCESS_LOST", target: id, details: { error: next[id]?.error } }).catch(() => undefined);
  for (const id of newlyCallable) await audit({ actor: "system:model-access", action: "MODEL_DISCOVERED", target: id, details: { name: discovered[id]?.name } }).catch(() => undefined);
  return { access: next, granted, lost, discovered, newlyCallable };
}

/** For tests. */
export function resetModelAccessCache() {
  cached = null;
}
