/**
 * Talking to a customer's own AI provider (BYOK) from Codaq's servers.
 *
 *  - validateKey: checks the key against the provider (lists models), before it's saved.
 *  - byokConverse: runs one model turn for Codaq's agent / chat. The agent speaks the Bedrock
 *    Converse format (text, images, tool calls and results); this translates it to the
 *    Anthropic Messages API or the OpenAI chat-completions API (OpenAI, OpenRouter, and Gemini's
 *    OpenAI-compatible endpoint) and back, so the agent works the same on every provider.
 *
 * Hosts are fixed here (never from user input). Keys go only into the Authorization / x-api-key
 * header of these requests and are never logged: errors are reported by status code and a
 * redacted provider message.
 */
import type { ContentBlock, ConverseCommandInput, ConverseCommandOutput, Message } from "@aws-sdk/client-bedrock-runtime";
import { BYOK_INFO, type ByokModel, type ByokProvider } from "@codaq/core";

const TIMEOUT_MS = 15_000;

export class ByokError extends Error {
  constructor(
    /** INVALID_KEY | NO_CREDIT | MODEL_NOT_ALLOWED | PERMISSION_DENIED | RATE_LIMITED | PROVIDER_UNAVAILABLE | BAD_REQUEST | MODEL_NOT_FOUND */
    readonly code: string,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    // The agent loop retries throttling and service errors by name, like Bedrock's.
    this.name = code === "RATE_LIMITED" ? "ThrottlingException" : code === "PROVIDER_UNAVAILABLE" ? "ServiceUnavailableException" : code === "INVALID_KEY" || code === "PERMISSION_DENIED" ? "AccessDeniedException" : "ValidationException";
  }
}

/** Removes anything that looks like an API key or bearer token from text before it's logged or shown. */
export function redact(text: string): string {
  return text
    .replace(/\b(sk-(?:ant-|or-|proj-)?[A-Za-z0-9_-]{8,})/g, "[redacted]")
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, "[redacted]")
    .replace(/(bearer\s+)[A-Za-z0-9._-]{8,}/gi, "$1[redacted]")
    .replace(/("?(x-api-key|x-goog-api-key|authorization)"?\s*[:=]\s*"?)[^"\s,}]+/gi, "$1[redacted]");
}

const BASE: Record<ByokProvider, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  openrouter: "https://openrouter.ai/api/v1",
};

function headers(provider: ByokProvider, key: string): Record<string, string> {
  if (provider === "anthropic") return { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" };
  return { authorization: `Bearer ${key}`, "content-type": "application/json", ...(provider === "openrouter" ? { "http-referer": "https://getcodaq.com", "x-title": "Codaq" } : {}) };
}

async function call(provider: ByokProvider, key: string, path: string, init: { method?: string; body?: unknown; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<any> {
  const label = BYOK_INFO[provider].label;
  let res: Response;
  try {
    const timeout = AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS);
    res = await fetch(`${BASE[provider]}${path}`, {
      method: init.method ?? "GET",
      headers: headers(provider, key),
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError" && init.signal?.aborted) throw e;
    throw new ByokError("PROVIDER_UNAVAILABLE", `Couldn't reach ${label}. Check your connection or try again shortly.`);
  }
  if (res.ok) return res.json();
  // Classify on the whole reply: Gemini puts the deciding part ("limit: 0, model: …") after a long
  // preamble, past the 400 characters kept for the log (it was reported as "out of credit").
  const full = redact((await res.text().catch(() => "")).slice(0, 8000));
  const body = full.slice(0, 400);
  console.warn("byok provider error", { provider, status: res.status, path: path.split("?")[0], body });
  const detail = (() => {
    try {
      const j = JSON.parse(full) as { error?: { message?: string } | string; message?: string };
      return redact(String((typeof j.error === "object" ? j.error?.message : j.error) ?? j.message ?? "")).slice(0, 200);
    } catch {
      return "";
    }
  })();
  // The account has no allowance at all for this one model (Gemini free tier: "limit: 0, model: …"):
  // another model on the same key may work.
  if (/limit:\s*0\b[^\n]*model:|not available on (the )?free tier|requires a paid (tier|plan)/i.test(full)) {
    throw new ByokError("MODEL_NOT_ALLOWED", `Your ${label} plan doesn't include this model. Choose another model for the key in Settings → API integration.`, res.status);
  }
  // Out of credit / quota on the customer's own account. Providers say it differently: OpenRouter 402,
  // OpenAI 429 "insufficient_quota", Anthropic 400 "credit balance is too low", Gemini 429 quota.
  if (res.status === 402 || /insufficient_quota|credit balance|out of credits?|billing (hard )?limit|exceeded your current quota|quota exceeded|payment required/i.test(full)) {
    throw new ByokError("NO_CREDIT", `Your ${label} account is out of credit. Add credit with ${label}, or switch to Codaq's models (Auto) to keep building.`, res.status);
  }
  // Gemini answers a bad key with 400 "API key not valid" / "Please pass a valid API key".
  if (res.status === 401 || (res.status === 400 && /api[_ ]?key (not valid|invalid|expired)|valid api key|API_KEY_INVALID/i.test(full))) throw new ByokError("INVALID_KEY", `${label} rejected this API key. Check it's correct and active.`, 401);
  if (res.status === 403) throw new ByokError("PERMISSION_DENIED", `${label} says this key doesn't have permission${detail ? `: ${detail}` : "."}`, 403);
  if (res.status === 429) throw new ByokError("RATE_LIMITED", `${label} is rate-limiting this key${detail ? ` (${detail})` : ""}. Try again in a moment.`, 429);
  if (res.status === 404) throw new ByokError("MODEL_NOT_FOUND", `${label} doesn't recognise that model${detail ? `: ${detail}` : "."}`, 404);
  if (res.status >= 500) throw new ByokError("PROVIDER_UNAVAILABLE", `${label} is having problems (${res.status}). Try again shortly.`, res.status);
  throw new ByokError("BAD_REQUEST", `${label} refused the request${detail ? `: ${detail}` : ` (${res.status})`}.`, res.status);
}

// ───────────────────────── Validation and model lists ─────────────────────────

/** Not chat models: embeddings, speech, images, moderation… (they can't run the agent). */
const NOT_CHAT = /(embed|whisper|tts|speech|audio|dall-e|image|imagen|veo|realtime|transcribe|moderation|search|aqa|vision-only|learnlm|-live)/i;
const pretty = (id: string) => id.replace(/^models\//, "").replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/**
 * Checks the key with the provider and lists the chat models it can use, newest / most useful
 * first. Only models that can run Codaq's agent (text in, text out, tool calls) are listed.
 */
export async function validateKey(provider: ByokProvider, key: string): Promise<{ models: ByokModel[] }> {
  if (provider === "openrouter") {
    // /key proves the key; /models (public) describes what can be used.
    await call(provider, key, "/key");
    const list = (await call(provider, key, "/models").catch(() => ({ data: [] }))) as {
      data?: { id: string; name?: string; context_length?: number; supported_parameters?: string[]; pricing?: { prompt?: string; completion?: string }; architecture?: { output_modalities?: string[] } }[];
    };
    const models = (list.data ?? [])
      .filter((m) => (m.supported_parameters ?? []).includes("tools") && !(m.architecture?.output_modalities ?? ["text"]).some((o) => o !== "text"))
      .map((m) => ({ id: m.id, name: m.name ?? m.id, context: m.context_length, free: Number(m.pricing?.prompt ?? 1) === 0 && Number(m.pricing?.completion ?? 1) === 0 }));
    return { models: models.slice(0, 500) };
  }
  if (provider === "gemini") {
    // Google's own list says which models can generate content and how big their context is.
    const native = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(TIMEOUT_MS) })
      .then(async (r) => (r.ok ? ((await r.json()) as { models?: { name: string; displayName?: string; inputTokenLimit?: number; supportedGenerationMethods?: string[] }[] }) : null))
      .catch(() => null);
    if (native?.models) {
      return {
        models: native.models
          .filter((m) => (m.supportedGenerationMethods ?? []).includes("generateContent") && /gemini|gemma/i.test(m.name) && !NOT_CHAT.test(m.name))
          .map((m) => ({ id: m.name.replace(/^models\//, ""), name: m.displayName ?? pretty(m.name), context: m.inputTokenLimit }))
          .sort((a, b) => b.id.localeCompare(a.id)),
      };
    }
    // Fall back to the OpenAI-compatible list (also proves the key).
  }
  const list = (await call(provider, key, "/models")) as { data?: { id: string; display_name?: string }[] };
  const CHAT: Record<ByokProvider, RegExp> = { openai: /^(gpt-|o\d|chatgpt-|codex)/i, anthropic: /^claude-/i, gemini: /^(models\/)?(gemini|gemma)-/i, openrouter: /./ };
  const models = (list.data ?? [])
    .map((m) => ({ id: m.id.replace(/^models\//, ""), name: m.display_name ?? pretty(m.id) }))
    .filter((m) => CHAT[provider].test(m.id) && !NOT_CHAT.test(m.id));
  const unique = [...new Map(models.map((m) => [m.id, m])).values()];
  // Anthropic lists newest first already; others by id, newest-looking first.
  return { models: provider === "anthropic" ? unique : unique.sort((a, b) => b.id.localeCompare(a.id)) };
}

/**
 * Finds a model the key can really use: the requested one, or the provider's preferred models in
 * order. Providers list models some accounts can't call (retired for new users, no access), so each
 * candidate gets one tiny call. Returns null when none answers.
 */
export async function pickWorkingModel(provider: ByokProvider, key: string, listed: string[], requested?: string): Promise<{ model: string | null; lastError?: ByokError }> {
  const pref = BYOK_INFO[provider].preferred;
  const candidates = requested ? [requested] : [...pref.filter((m) => !listed.length || listed.includes(m) || provider === "openrouter"), ...listed.filter((m) => !pref.includes(m)).slice(0, 2)].slice(0, 5);
  let lastError: ByokError | undefined;
  // Saving must answer within the API's time limit: 10 s per model, about 22 s in all.
  const deadline = Date.now() + 22_000;
  for (const model of candidates) {
    const left = deadline - Date.now();
    if (left < 3_000) break;
    try {
      await byokConverse(provider, key, model, { messages: [{ role: "user", content: [{ text: "Reply with the word ok." }] }], inferenceConfig: { maxTokens: 256 } }, undefined, Math.min(10_000, left));
      return { model };
    } catch (e) {
      if (!(e instanceof ByokError)) throw e;
      // A key problem (not a model problem) won't get better with another model.
      if (["INVALID_KEY", "NO_CREDIT", "RATE_LIMITED", "PROVIDER_UNAVAILABLE"].includes(e.code)) return { model: null, lastError: e };
      lastError = e;
    }
  }
  return { model: null, lastError };
}

// ───────────────────────── Model calls ─────────────────────────

type Input = Omit<ConverseCommandInput, "modelId">;
const b64 = (bytes: Uint8Array | undefined) => (bytes ? Buffer.from(bytes).toString("base64") : "");
const systemText = (input: Input) => (input.system ?? []).map((s) => ("text" in s ? s.text : "")).filter(Boolean).join("\n\n");
const toolsOf = (input: Input) =>
  (input.toolConfig?.tools ?? []).flatMap((t) => ("toolSpec" in t && t.toolSpec ? [{ name: t.toolSpec.name!, description: t.toolSpec.description ?? "", schema: (t.toolSpec.inputSchema as { json?: unknown })?.json ?? { type: "object" } }] : []));
const imageOf = (b: ContentBlock) => ("image" in b && b.image ? { format: b.image.format ?? "png", data: b64((b.image.source as { bytes?: Uint8Array })?.bytes) } : null);
const textOfResult = (content: unknown[]) =>
  content.map((c) => ((c as { text?: string }).text ?? ((c as { json?: unknown }).json !== undefined ? JSON.stringify((c as { json?: unknown }).json) : ""))).filter(Boolean).join("\n");

/** One model turn on the customer's key, returned in Converse shape. */
export async function byokConverse(provider: ByokProvider, key: string, model: string, input: Input, signal?: AbortSignal, timeoutMs = 600_000): Promise<ConverseCommandOutput> {
  return provider === "anthropic" ? anthropicTurn(key, model, input, signal, timeoutMs) : openaiTurn(provider, key, model, input, signal, timeoutMs);
}

async function anthropicTurn(key: string, model: string, input: Input, signal?: AbortSignal, timeoutMs = 600_000): Promise<ConverseCommandOutput> {
  const messages = (input.messages ?? []).map((m: Message) => ({
    role: m.role,
    content: (m.content ?? []).flatMap((b): unknown[] => {
      if ("text" in b && b.text) return [{ type: "text", text: b.text }];
      const img = imageOf(b);
      if (img) return [{ type: "image", source: { type: "base64", media_type: `image/${img.format}`, data: img.data } }];
      if ("toolUse" in b && b.toolUse) return [{ type: "tool_use", id: b.toolUse.toolUseId, name: b.toolUse.name, input: b.toolUse.input ?? {} }];
      if ("toolResult" in b && b.toolResult) {
        const parts = (b.toolResult.content ?? []).flatMap((c): unknown[] => {
          const i = imageOf(c as ContentBlock);
          if (i) return [{ type: "image", source: { type: "base64", media_type: `image/${i.format}`, data: i.data } }];
          const t = textOfResult([c]);
          return t ? [{ type: "text", text: t }] : [];
        });
        return [{ type: "tool_result", tool_use_id: b.toolResult.toolUseId, content: parts.length ? parts : [{ type: "text", text: "(no output)" }], ...(b.toolResult.status === "error" ? { is_error: true } : {}) }];
      }
      return []; // cache points, reasoning blocks
    }),
  })).filter((m) => m.content.length);
  const tools = toolsOf(input);
  const r = await call("anthropic", key, "/messages", {
    method: "POST",
    timeoutMs,
    signal,
    body: {
      model,
      max_tokens: input.inferenceConfig?.maxTokens ?? 4096,
      system: systemText(input) || undefined,
      messages,
      ...(tools.length ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })) } : {}),
      ...(input.inferenceConfig?.temperature !== undefined ? { temperature: input.inferenceConfig.temperature } : {}),
    },
  });
  const content: ContentBlock[] = (r.content ?? []).flatMap((c: { type: string; text?: string; id?: string; name?: string; input?: unknown }) =>
    c.type === "text" && c.text ? [{ text: c.text }] : c.type === "tool_use" ? [{ toolUse: { toolUseId: c.id, name: c.name, input: c.input ?? {} } }] : [],
  ) as ContentBlock[];
  return {
    output: { message: { role: "assistant", content } },
    stopReason: r.stop_reason === "tool_use" ? "tool_use" : r.stop_reason === "max_tokens" ? "max_tokens" : "end_turn",
    usage: { inputTokens: r.usage?.input_tokens ?? 0, outputTokens: r.usage?.output_tokens ?? 0, totalTokens: (r.usage?.input_tokens ?? 0) + (r.usage?.output_tokens ?? 0) },
    metrics: { latencyMs: 0 },
    $metadata: {},
  } as ConverseCommandOutput;
}

async function openaiTurn(provider: ByokProvider, key: string, model: string, input: Input, signal?: AbortSignal, timeoutMs = 600_000): Promise<ConverseCommandOutput> {
  const out: unknown[] = [];
  const sys = systemText(input);
  if (sys) out.push({ role: "system", content: sys });
  for (const m of input.messages ?? []) {
    const blocks = m.content ?? [];
    if (m.role === "assistant") {
      const text = blocks.map((b) => ("text" in b ? (b.text ?? "") : "")).join("");
      const calls = blocks.flatMap((b) => ("toolUse" in b && b.toolUse ? [{ id: b.toolUse.toolUseId, type: "function", function: { name: b.toolUse.name, arguments: JSON.stringify(b.toolUse.input ?? {}) } }] : []));
      out.push({ role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // User turn: tool results become "tool" messages; images in results follow as a user message
    // (OpenAI tool messages can't carry images).
    const followImages: unknown[] = [];
    const userParts: unknown[] = [];
    for (const b of blocks) {
      if ("toolResult" in b && b.toolResult) {
        const content = b.toolResult.content ?? [];
        out.push({ role: "tool", tool_call_id: b.toolResult.toolUseId, content: textOfResult(content) || (b.toolResult.status === "error" ? "error" : "(no output)") });
        for (const c of content) {
          const i = imageOf(c as ContentBlock);
          if (i) followImages.push({ type: "image_url", image_url: { url: `data:image/${i.format};base64,${i.data}` } });
        }
        continue;
      }
      if ("text" in b && b.text) userParts.push({ type: "text", text: b.text });
      const img = imageOf(b);
      if (img) userParts.push({ type: "image_url", image_url: { url: `data:image/${img.format};base64,${img.data}` } });
    }
    if (followImages.length) out.push({ role: "user", content: [{ type: "text", text: "Screenshot from the tool above:" }, ...followImages] });
    if (userParts.length) out.push({ role: "user", content: userParts });
  }
  const tools = toolsOf(input);
  const maxTokens = input.inferenceConfig?.maxTokens ?? 4096;
  const r = await call(provider, key, "/chat/completions", {
    method: "POST",
    timeoutMs,
    signal,
    body: {
      model,
      messages: out,
      ...(provider === "openai" ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
      ...(tools.length ? { tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.schema } })) } : {}),
    },
  });
  const choice = r.choices?.[0] ?? {};
  const msg = choice.message ?? {};
  const content: ContentBlock[] = [];
  if (typeof msg.content === "string" && msg.content.trim()) content.push({ text: msg.content } as ContentBlock);
  for (const c of msg.tool_calls ?? []) {
    let args: unknown = {};
    try {
      args = JSON.parse(c.function?.arguments || "{}");
    } catch {
      args = { _raw: String(c.function?.arguments ?? "").slice(0, 2000) };
    }
    content.push({ toolUse: { toolUseId: c.id, name: c.function?.name, input: args } } as ContentBlock);
  }
  const reason = choice.finish_reason;
  return {
    output: { message: { role: "assistant", content } },
    stopReason: (msg.tool_calls?.length || reason === "tool_calls") ? "tool_use" : reason === "length" ? "max_tokens" : "end_turn",
    usage: { inputTokens: r.usage?.prompt_tokens ?? 0, outputTokens: r.usage?.completion_tokens ?? 0, totalTokens: r.usage?.total_tokens ?? 0 },
    metrics: { latencyMs: 0 },
    $metadata: {},
  } as ConverseCommandOutput;
}
