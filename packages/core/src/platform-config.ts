import { clampMarkupX, DEFAULT_MARKUP_X, rateFromMultiplier, type MarkupRate } from "./billing.js";
import { MODELS, type ModelId } from "./models.js";

/**
 * Platform settings that staff can change at runtime from the console (Platform settings).
 * Stored as one DynamoDB item (PK "CONFIG", SK "PLATFORM"); every Lambda reads it with a short
 * cache. Missing values fall back to DEFAULT_PLATFORM_CONFIG, so a fresh stage works untouched.
 *
 * Spend caps here can only LOWER the per-stage hard caps set in infra/config/stages.ts — the
 * console can never raise spending above what was deployed.
 */
export const FEATURES = {
  signups: "New customer sign-ups",
  generation: "AI generation (chat and agent)",
  runner: "Code runner (Console tab)",
  publish: "Publishing to Codaq hosting",
  deploy: "Deploys to Vercel / Netlify / Railway",
} as const;
export type Feature = keyof typeof FEATURES;

export interface PlatformConfig {
  features: Record<Feature, boolean>;
  /** User-selectable models that are switched off. Auto routing skips them too. */
  disabledModels: ModelId[];
  /** Optional lower caps (USD per UTC day of raw AWS AI cost). null = use the deployed cap. */
  globalDailyRawCapUsd: number | null;
  freeDailyRawCapUsd: number | null;
  /**
   * Platform markup multiplier applied to raw AWS cost (AI tokens, sandbox and workspace time).
   * Clamped to [MIN_MARKUP_X, MAX_MARKUP_X]. A change only affects tasks that START after it is
   * saved — in-flight tasks keep the rate they reserved at, so billing can never shift mid-task.
   */
  markupX: number;
  /** Shown to customers when a feature is off. */
  maintenanceMessage: string;
  updatedAt?: string;
  updatedBy?: string;
}

export const DEFAULT_PLATFORM_CONFIG: PlatformConfig = {
  features: { signups: true, generation: true, runner: true, publish: true, deploy: true },
  disabledModels: [],
  globalDailyRawCapUsd: null,
  freeDailyRawCapUsd: null,
  markupX: DEFAULT_MARKUP_X,
  maintenanceMessage: "This feature is temporarily unavailable. Please try again soon.",
};

/** Merges a stored (possibly partial or outdated) config over the defaults. */
export function normalizeConfig(stored: Partial<PlatformConfig> | null | undefined): PlatformConfig {
  const s = stored ?? {};
  return {
    ...DEFAULT_PLATFORM_CONFIG,
    ...s,
    features: { ...DEFAULT_PLATFORM_CONFIG.features, ...(s.features ?? {}) },
    disabledModels: (s.disabledModels ?? []).filter((m): m is ModelId => m in MODELS && MODELS[m as ModelId].selectable),
    markupX: clampMarkupX(s.markupX),
  };
}

/** The exact integer markup rate currently configured, clamped to the safe floor/ceiling. */
export function configuredRate(config: Pick<PlatformConfig, "markupX">): MarkupRate {
  return rateFromMultiplier(config.markupX);
}

/** Effective cap in micro-USD: the lower of the deployed hard cap and the console setting. */
export function effectiveCapMicro(hardCapMicro: number, overrideUsd: number | null): number {
  if (overrideUsd == null || !Number.isFinite(overrideUsd) || overrideUsd < 0) return hardCapMicro;
  return Math.min(hardCapMicro, Math.round(overrideUsd * 1_000_000));
}
