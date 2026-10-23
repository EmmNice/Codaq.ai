import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { effectiveCapMicro, FEATURES, normalizeConfig, type Feature, type ModelId, type PlatformConfig } from "@codaq/core";
import { ddb, nowIso } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";

/** Settings changed in the console take effect within this long on every Lambda. */
const CACHE_MS = 15_000;
export const CONFIG_KEY = { PK: "CONFIG", SK: "PLATFORM" } as const;

let cached: { at: number; value: PlatformConfig } | null = null;

/**
 * Current platform settings. If DynamoDB can't be read, the last known value (or the safe
 * defaults) is used — a config read error must never take the platform down.
 */
export async function platformConfig(): Promise<PlatformConfig> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  try {
    const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: CONFIG_KEY }));
    cached = { at: Date.now(), value: normalizeConfig(res.Item as Partial<PlatformConfig> | undefined) };
  } catch (e) {
    console.warn("platform config unavailable, using last known/defaults", e);
    cached = { at: Date.now(), value: cached?.value ?? normalizeConfig(null) };
  }
  return cached.value;
}

export async function savePlatformConfig(next: PlatformConfig, by: string): Promise<PlatformConfig> {
  const value = normalizeConfig({ ...next, updatedAt: nowIso(), updatedBy: by });
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...CONFIG_KEY, type: "CONFIG", ...value } }));
  cached = { at: Date.now(), value };
  return value;
}

/** Throws 503 FEATURE_DISABLED with the maintenance message when staff switched a feature off. */
export async function requireFeature(feature: Feature): Promise<void> {
  const c = await platformConfig();
  if (!c.features[feature]) throw new HttpError(503, "FEATURE_DISABLED", `${FEATURES[feature]}: ${c.maintenanceMessage}`);
}

export async function isModelEnabled(id: ModelId): Promise<boolean> {
  return !(await platformConfig()).disabledModels.includes(id);
}

/** Daily raw-spend caps actually in force (deployed hard caps, optionally lowered in the console). */
export async function spendCaps(): Promise<{ globalMicro: number; freeMicro: number }> {
  const c = await platformConfig();
  return {
    globalMicro: effectiveCapMicro(env.globalDailyRawCapMicro, c.globalDailyRawCapUsd),
    freeMicro: effectiveCapMicro(env.freeDailyRawCapMicro, c.freeDailyRawCapUsd),
  };
}

/** For tests. */
export function resetConfigCache() {
  cached = null;
}
