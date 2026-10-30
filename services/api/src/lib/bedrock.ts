import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";

/**
 * Shared Bedrock client. maxAttempts handles transient throttling; billing uses reported usage.
 *
 * Region: BEDROCK_REGION (infra StageConfig.bedrockRegion). Bedrock's limits are per account and
 * per Region, so lab and dev call from another Region than production and never use up its quota.
 *
 * Daily token quota: the account's daily limit is per source Region ("Cross-Model Max Tokens Per
 * Day"), shared by every model and profile called from it, so the global profile below mainly helps
 * with per-minute limits. When the US profile's quota for a model runs out ("Too many tokens per day"), every
 * call to that model fails until the next day; on 2026-10-28 that stopped every Sonnet 4.6 build
 * mid-task. The same model is then called through its global cross-Region profile, which has its
 * own quota, and stays on it for an hour. Same model, so the work and its quality don't change.
 * The global profile can process the request in any AWS commercial Region.
 */
export const bedrock = new BedrockRuntimeClient({ maxAttempts: 2, ...(process.env.BEDROCK_REGION ? { region: process.env.BEDROCK_REGION } : {}) });

const GLOBAL_FOR_MS = 60 * 60_000;
/** US profile id → until when calls go to the global profile instead. */
const onGlobal = new Map<string, number>();

export function isDailyQuotaError(e: unknown): boolean {
  const err = e as { name?: string; message?: string };
  return err?.name === "ThrottlingException" && /tokens per day|per day/i.test(err.message ?? "");
}

/** `us.anthropic.claude-sonnet-4-6` → `global.anthropic.claude-sonnet-4-6`; null for other ids. */
export function globalProfileOf(modelId: string | undefined): string | null {
  return modelId && modelId.startsWith("us.") ? `global.${modelId.slice(3)}` : null;
}

/** Whether calls for this US profile currently go to the global profile (tests and diagnostics). */
export function usingGlobal(modelId: string): boolean {
  return (onGlobal.get(modelId) ?? 0) > Date.now();
}

bedrock.middlewareStack.add(
  (next) => async (args) => {
    const input = args.input as { modelId?: string };
    const usId = input.modelId;
    const globalId = globalProfileOf(usId);
    if (!usId || !globalId) return next(args);
    if (usingGlobal(usId)) {
      input.modelId = globalId;
      return next(args);
    }
    try {
      return await next(args);
    } catch (e) {
      if (!isDailyQuotaError(e)) throw e;
      input.modelId = globalId;
      try {
        const out = await next(args);
        onGlobal.set(usId, Date.now() + GLOBAL_FOR_MS);
        console.warn(JSON.stringify({ event: "BEDROCK_DAILY_QUOTA_GLOBAL_PROFILE", modelId: usId }));
        return out;
      } catch (e2) {
        input.modelId = usId;
        // The global profile isn't available for this model (or is out too): report the real cause.
        throw (e2 as { name?: string }).name === "ValidationException" || (e2 as { name?: string }).name === "AccessDeniedException" ? e : e2;
      }
    }
  },
  { step: "initialize", name: "codaqDailyQuotaGlobalProfile" },
);
