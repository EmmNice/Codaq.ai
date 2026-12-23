/** Which service answers a model call. Flags come from the stage config (infra/config/stages.ts). */
export function flag(name: string): boolean {
  return (process.env.CODAQ_CAPABILITIES ?? "").split(",").map((s) => s.trim()).includes(name);
}

/** Claude text models go to Anthropic's API when the stage turns it on; everything else stays on Bedrock. */
export const usesAnthropic = (modelId: string | undefined): boolean => flag("anthropicApi") && /(^|\.)anthropic\.claude/.test(modelId ?? "");

/** "us.anthropic.claude-haiku-4-5-20251001-v1:0" → "claude-haiku-4-5-20251001". */
export const apiModelId = (modelId: string): string => modelId.replace(/^(us|global|eu|apac)\./, "").replace(/^anthropic\./, "").replace(/-v\d+(:\d+)?$/, "");

export async function anthropicApiKey(): Promise<string> {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  const { appSecret } = await import("../lib/secrets.js");
  const key = (await appSecret()).anthropicApiKey;
  if (!key) throw Object.assign(new Error("anthropicApiKey is missing from the app secret"), { name: "AccessDeniedException" });
  return key;
}
