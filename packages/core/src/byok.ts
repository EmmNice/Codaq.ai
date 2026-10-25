/**
 * Bring your own key (BYOK): customers on a paid plan connect their own OpenAI, Anthropic, Google
 * Gemini or OpenRouter key, and Codaq's agent and chat use it instead of Codaq's managed models.
 * Requests on a customer's key cost zero Codaq AI credits (the provider bills the customer).
 *
 * The browser only ever sees provider, model, a masked hint and status; keys stay on the server.
 */
import type { ModelPricing, ModelSpec } from "./models.js";
import type { PlanId } from "./plans.js";

export type ByokProvider = "openai" | "anthropic" | "gemini" | "openrouter";
export const BYOK_PROVIDERS: ByokProvider[] = ["openai", "anthropic", "gemini", "openrouter"];

export interface ByokProviderInfo {
  id: ByokProvider;
  label: string;
  keyUrl: string;
  keyHelp: string;
  /** Rough shape check before calling the provider (the provider is the real check). */
  keyPattern: RegExp;
  /** Suggested model when the customer doesn't choose one. */
  defaultModel: string;
  /** Models tried in order when saving a key without a choice (the first that answers is used). */
  preferred: string[];
}

export const BYOK_INFO: Record<ByokProvider, ByokProviderInfo> = {
  openai: { id: "openai", label: "OpenAI", keyUrl: "https://platform.openai.com/api-keys", keyHelp: "Create a secret key in the OpenAI dashboard → API keys.", keyPattern: /^sk-[A-Za-z0-9_-]{20,300}$/, defaultModel: "gpt-4.1", preferred: ["gpt-5", "gpt-4.1", "gpt-4o", "gpt-4.1-mini"] },
  anthropic: { id: "anthropic", label: "Anthropic", keyUrl: "https://console.anthropic.com/settings/keys", keyHelp: "Create a key in the Anthropic Console → API keys.", keyPattern: /^sk-ant-[A-Za-z0-9_-]{20,300}$/, defaultModel: "claude-sonnet-4-5", preferred: ["claude-sonnet-4-6", "claude-sonnet-4-5", "claude-sonnet-4-0", "claude-haiku-4-5"] },
  gemini: { id: "gemini", label: "Google Gemini", keyUrl: "https://aistudio.google.com/app/apikey", keyHelp: "Create an API key in Google AI Studio.", // Google issues "AIza…" keys and, for newer accounts, "AQ.…" keys.
    keyPattern: /^(AIza[0-9A-Za-z_-]{30,60}|AQ\.[A-Za-z0-9_.-]{20,200})$/, defaultModel: "gemini-flash-latest", preferred: ["gemini-flash-latest", "gemini-3-flash-preview", "gemini-pro-latest", "gemini-flash-lite-latest"] },
  openrouter: { id: "openrouter", label: "OpenRouter", keyUrl: "https://openrouter.ai/settings/keys", keyHelp: "Create a key in OpenRouter → Settings → Keys.", keyPattern: /^sk-or-[A-Za-z0-9_-]{20,300}$/, defaultModel: "anthropic/claude-sonnet-4.5", preferred: ["anthropic/claude-sonnet-4.5", "openai/gpt-4.1", "google/gemini-2.5-flash", "deepseek/deepseek-chat-v3.1:free", "meta-llama/llama-3.3-70b-instruct:free"] },
};

/** Only paid plans may use their own keys (enforced on the server). */
export function byokAllowed(plan: PlanId | string | undefined): boolean {
  return plan === "PAYG" || plan === "PRO" || plan === "SCALE" || plan === "TEAM";
}

export function isByokProvider(v: unknown): v is ByokProvider {
  return typeof v === "string" && (BYOK_PROVIDERS as string[]).includes(v);
}

/** The picker / request value for "use my <provider> key". */
export const byokChoice = (p: ByokProvider) => `byok:${p}` as const;
export function parseByokChoice(v: unknown): ByokProvider | null {
  if (typeof v !== "string" || !v.startsWith("byok:")) return null;
  const p = v.slice(5);
  return isByokProvider(p) ? p : null;
}

/** Provider model ids: letters, digits and . _ - / : only. */
export const BYOK_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,120}$/;

const FREE: ModelPricing = { input: 0, output: 0 };

/**
 * A model spec for a customer's own key. Its price is zero, so every Codaq charge computed from it
 * (reservation, metering, settlement) is zero: the BYOK credit bypass, enforced where charges are made.
 */
export function byokModelSpec(provider: ByokProvider, model: string): ModelSpec {
  return {
    id: byokChoice(provider) as unknown as ModelSpec["id"],
    label: `${BYOK_INFO[provider].label} · ${model} (your key)`,
    provider: provider === "anthropic" ? "Anthropic" : "OpenAI",
    bedrockModelId: model,
    tier: "balanced",
    maxOutputTokens: 16_000,
    contextWindow: 128_000,
    pricing: FREE,
    selectable: false,
    description: "Runs on your own API key.",
  };
}

export const isByokModelId = (id: string) => id.startsWith("byok:");

/** Masked hint shown in the app: first 4 and last 4 characters. */
export function maskKey(key: string): string {
  return key.length <= 12 ? "••••" : `${key.slice(0, key.startsWith("sk-") ? 7 : 4)}…${key.slice(-4)}`;
}
