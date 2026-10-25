import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { byokAllowed, byokModelSpec, computeChargeDetailed, parseByokChoice, rateFromMultiplier } from "@codaq/core";
import { openKey, sealKey } from "./byok-crypto.js";
import { byokConverse, ByokError, pickWorkingModel, redact, validateKey } from "./byok-providers.js";

// A stand-in for KMS: the data key "wrapped" by a fixed master key (XOR), so tests run offline.
const master = randomBytes(32);
const wrap = (k: Uint8Array) => Uint8Array.from(k, (b, i) => b ^ master[i]!);
const kms = {
  generateDataKey: async () => {
    const plain = randomBytes(32);
    return { plain, encrypted: wrap(plain) };
  },
  decryptDataKey: async (edk: Uint8Array) => wrap(edk),
};
const KEY = "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789";

describe("BYOK encryption (AES-256-GCM, KMS envelope)", () => {
  it("round-trips, and what's stored doesn't contain the key", async () => {
    const sealed = await sealKey(KEY, "user-1", "openai", kms);
    expect(sealed.alg).toBe("AES-256-GCM");
    expect(Buffer.from(sealed.iv, "base64")).toHaveLength(12);
    expect(Buffer.from(sealed.tag, "base64")).toHaveLength(16);
    expect(JSON.stringify(sealed)).not.toContain("abcdefghij");
    expect(await openKey(sealed, "user-1", "openai", kms)).toBe(KEY);
  });
  it("a fresh IV every time (same key, different ciphertext)", async () => {
    const a = await sealKey(KEY, "user-1", "openai", kms);
    const b = await sealKey(KEY, "user-1", "openai", kms);
    expect(a.ct).not.toBe(b.ct);
    expect(a.iv).not.toBe(b.iv);
  });
  it("can't be opened for another user or provider, or after tampering", async () => {
    const sealed = await sealKey(KEY, "user-1", "openai", kms);
    await expect(openKey(sealed, "user-2", "openai", kms)).rejects.toThrow();
    await expect(openKey(sealed, "user-1", "anthropic", kms)).rejects.toThrow();
    const ct = Buffer.from(sealed.ct, "base64");
    ct[0] = ct[0]! ^ 1;
    await expect(openKey({ ...sealed, ct: ct.toString("base64") }, "user-1", "openai", kms)).rejects.toThrow();
  });
});

describe("redaction", () => {
  it("removes keys and auth headers from anything logged", () => {
    const s = redact(`{"authorization":"Bearer ${KEY}","x-api-key":"sk-ant-api03-zzzzzzzzzzzzzzzzzzzzzz"} key AIzaSyA1234567890123456789012345 Bearer abc.def.ghijklmnop`);
    expect(s).not.toContain("abcdefghij");
    expect(s).not.toContain("zzzzzzzz");
    expect(s).not.toContain("AIzaSy");
    expect(s).not.toContain("ghijklmnop");
  });
});

describe("access and billing", () => {
  it("paid plans only", () => {
    expect(byokAllowed("FREE")).toBe(false);
    for (const p of ["PAYG", "PRO", "SCALE", "TEAM"]) expect(byokAllowed(p)).toBe(true);
    expect(byokAllowed(undefined)).toBe(false);
  });
  it("only known providers are accepted as choices", () => {
    expect(parseByokChoice("byok:openai")).toBe("openai");
    expect(parseByokChoice("byok:evil")).toBeNull();
    expect(parseByokChoice("claude-opus-4-6")).toBeNull();
  });
  it("a request on the customer's key costs zero Codaq credit at any markup", () => {
    const spec = byokModelSpec("anthropic", "claude-sonnet-4-5");
    for (const x of [1, 3, 5, 20]) {
      const c = computeChargeDetailed({ inputTokens: 250_000, outputTokens: 40_000, cacheReadTokens: 10_000, cacheWriteTokens: 5_000 }, spec.pricing, rateFromMultiplier(x));
      expect(c.userChargeMicro).toBe(0);
      expect(c.rawCostMicro).toBe(0);
    }
  });
});

describe("providers", () => {
  afterEach(() => vi.restoreAllMocks());
  const reply = (status: number, body: unknown) => vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

  it("validates against the provider with the key only in the auth header", async () => {
    const f = reply(200, { data: [{ id: "gpt-4.1" }, { id: "text-embedding-3-large" }, { id: "gpt-4.1-mini" }] });
    const r = await validateKey("openai", KEY);
    expect(r.models.map((m) => m.id)).toEqual(["gpt-4.1-mini", "gpt-4.1"]);
    expect(r.models[0]!.name).toBe("Gpt 4.1 Mini");
    const [url, init] = f.mock.calls[0]!;
    expect(String(url)).toBe("https://api.openai.com/v1/models");
    expect(String(url)).not.toContain(KEY);
    expect((init!.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
  });
  it("Anthropic uses x-api-key", async () => {
    const f = reply(200, { data: [{ id: "claude-sonnet-4-5" }] });
    await validateKey("anthropic", "sk-ant-api03-aaaaaaaaaaaaaaaaaaaaaaaa");
    expect((f.mock.calls[0]![1]!.headers as Record<string, string>)["x-api-key"]).toBe("sk-ant-api03-aaaaaaaaaaaaaaaaaaaaaaaa");
  });
  it.each([
    [401, "INVALID_KEY"],
    [403, "PERMISSION_DENIED"],
    [402, "NO_CREDIT"],
    [429, "RATE_LIMITED"],
    [500, "PROVIDER_UNAVAILABLE"],
  ])("HTTP %i → %s, without the key in the message", async (status, code) => {
    reply(status, { error: { message: `bad key ${KEY}` } });
    const e = (await validateKey("openai", KEY).catch((x) => x)) as ByokError;
    expect(e).toBeInstanceOf(ByokError);
    expect(e.code).toBe(code);
    expect(e.message).not.toContain("abcdefghij");
  });
  it.each([
    ["openai", 429, { error: { code: "insufficient_quota", message: "You exceeded your current quota" } }],
    ["anthropic", 400, { error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }],
    ["openrouter", 402, { error: { message: "Insufficient credits" } }],
  ] as const)("%s out of credit (%i) is reported as NO_CREDIT, not retried", async (provider, status, body) => {
    reply(status, body);
    const e = (await byokConverse(provider, provider === "anthropic" ? "sk-ant-api03-aaaaaaaaaaaaaaaaaaaaaaaa" : KEY, "m", { messages: [{ role: "user", content: [{ text: "hi" }] }] } as never).catch((x) => x)) as ByokError;
    expect(e.code).toBe("NO_CREDIT");
    expect(e.name).not.toBe("ThrottlingException");
    expect(e.message).toMatch(/Codaq's models/);
  });
  it("Gemini's 400 'API key not valid' is an invalid key", async () => {
    reply(400, { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } });
    expect(((await validateKey("gemini", "AIzaSyA1234567890123456789012345").catch((x) => x)) as ByokError).code).toBe("INVALID_KEY");
  });
  it("network failures are reported as the provider being unreachable", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    expect(((await validateKey("gemini", "AIzaSyA1234567890123456789012345").catch((x) => x)) as ByokError).code).toBe("PROVIDER_UNAVAILABLE");
  });
  it("saving picks a model the key can really call, skipping ones the provider refuses", async () => {
    let n = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      n++;
      return n === 1
        ? new Response(JSON.stringify({ error: { message: "models/gemini-pro-latest is no longer available to new users" } }), { status: 404 })
        : new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "ok" } }], usage: {} }), { status: 200 });
    });
    // Preferred order is Flash, then Pro: the first is refused, so the second is chosen.
    const r = await pickWorkingModel("gemini", "AQ.Ab8RN6L_1Nrwwfakefakefakefake", ["gemini-pro-latest", "gemini-flash-latest"]);
    expect(r.model).toBe("gemini-pro-latest");
  });
  it("a model the free tier doesn't include is skipped, not treated as no credit", async () => {
    let n = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      ++n === 1
        ? new Response(JSON.stringify([{ error: { code: 429, message: "Quota exceeded for metric: generate_content_free_tier_input_token_count, limit: 0, model: gemini-3.1-pro" } }]), { status: 429 })
        : new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "ok" } }], usage: {} }), { status: 200 }),
    );
    const r = await pickWorkingModel("gemini", "AQ.Ab8RN6L_1Nrwwfakefakefakefake", ["gemini-pro-latest", "gemini-flash-latest"]);
    expect(r.model).toBe("gemini-pro-latest");
  });
  it("Gemini's real free-tier reply (limit: 0 after a long preamble) means this model, not no credit", async () => {
    // Recorded from Google on 2026-10-25 for a free-tier key asking for gemini-3.1-pro.
    const message =
      "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit. \n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-3.1-pro, description: Generate content input tokens per day limit exceeded on Free Tier.";
    // Google pretty-prints its errors, which pushes "limit: 0" past the first 400 characters.
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ error: { code: 429, message, status: "RESOURCE_EXHAUSTED" } }, null, 2), { status: 429 }));
    const r = await pickWorkingModel("gemini", "AQ.Ab8RN6L_1Nrwwfakefakefakefake", [], "gemini-3.1-pro");
    expect(r.model).toBeNull();
    expect(r.lastError?.code).toBe("MODEL_NOT_ALLOWED");
  });
  it("a key problem stops the search at once", async () => {
    reply(401, { error: { message: "bad" } });
    const r = await pickWorkingModel("openai", KEY, ["gpt-5", "gpt-4.1"]);
    expect(r.model).toBeNull();
    expect(r.lastError?.code).toBe("INVALID_KEY");
  });
  it("key format: any provider's current or future key shape is accepted, the provider decides", async () => {
    const { API_KEY_SHAPE } = await import("@codaq/core");
    for (const k of ["AQ.Ab8RN6L_1NrwwGxEc_vY4q8JP6V9wuL-qF8gn6Fa", "AIzaSyA1234567890123456789012345678", "sk-proj-abcDEF123_-xyz7890abcdef", "sk-svcacct-abcdefghijklmnop1234", "sk-ant-api03-aaaaaaaaaaaaaaaaaaaaaaaa", "sk-or-v1-0123456789abcdef0123", "newvendorformat.v9:abc/def+ghi=="])
      expect(API_KEY_SHAPE.test(k), k).toBe(true);
    for (const k of ["hello world", "short", "sk-proj-abc def ghi jkl mno", "x".repeat(600), "abcdefghijklmnopqr\n"])
      expect(API_KEY_SHAPE.test(k), k).toBe(false);
  });
  it("OpenRouter lists tool-capable text models with names, context and a free flag", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u) =>
      String(u).endsWith("/key")
        ? new Response(JSON.stringify({ data: { label: "x" } }), { status: 200 })
        : new Response(JSON.stringify({ data: [
            { id: "meta/llama:free", name: "Llama (free)", context_length: 131072, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"], architecture: { output_modalities: ["text"] } },
            { id: "openai/gpt-5", name: "GPT-5", context_length: 400000, pricing: { prompt: "0.00000125", completion: "0.00001" }, supported_parameters: ["tools", "temperature"], architecture: { output_modalities: ["text"] } },
            { id: "x/no-tools", name: "No tools", pricing: { prompt: "0", completion: "0" }, supported_parameters: ["temperature"], architecture: { output_modalities: ["text"] } },
            { id: "x/image", name: "Image", pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"], architecture: { output_modalities: ["image"] } },
          ] }), { status: 200 }),
    );
    const r = await validateKey("openrouter", KEY);
    expect(r.models.map((m) => m.id).sort()).toEqual(["meta/llama:free", "openai/gpt-5"]);
    expect(r.models.find((m) => m.id === "meta/llama:free")).toMatchObject({ name: "Llama (free)", context: 131072, free: true });
    expect(r.models.find((m) => m.id === "openai/gpt-5")?.free).toBeFalsy();
  });
  it("Gemini lists models from Google's own list, only ones that can generate content", async () => {
    reply(200, { models: [
      { name: "models/gemini-3-flash-preview", displayName: "Gemini 3 Flash Preview", inputTokenLimit: 1048576, supportedGenerationMethods: ["generateContent"] },
      { name: "models/text-embedding-004", displayName: "Embedding", supportedGenerationMethods: ["embedContent"] },
    ] });
    const r = await validateKey("gemini", "AQ.Ab8RN6L_1Nrwwfakefakefakefake");
    expect(r.models).toEqual([{ id: "gemini-3-flash-preview", name: "Gemini 3 Flash Preview", context: 1048576 }]);
  });
  it("rate limits are retried by the agent like Bedrock throttling", () => {
    expect(new ByokError("RATE_LIMITED", "x").name).toBe("ThrottlingException");
  });

  const turn = {
    system: [{ text: "You are Codaq." }],
    messages: [
      { role: "user", content: [{ text: "Build it" }] },
      { role: "assistant", content: [{ text: "Reading." }, { toolUse: { toolUseId: "t1", name: "read_file", input: { path: "a.js" } } }] },
      { role: "user", content: [{ toolResult: { toolUseId: "t1", content: [{ text: "file body" }, { image: { format: "png", source: { bytes: new Uint8Array([1, 2, 3]) } } }] } }] },
    ],
    toolConfig: { tools: [{ toolSpec: { name: "read_file", description: "Read", inputSchema: { json: { type: "object" } } } }, { cachePoint: { type: "default" } }] },
    inferenceConfig: { maxTokens: 2000, temperature: 0.2 },
  } as never;

  it("Anthropic: tools, tool results and screenshots are translated both ways", async () => {
    const f = reply(200, { content: [{ type: "text", text: "Done" }, { type: "tool_use", id: "t2", name: "read_file", input: { path: "b.js" } }], stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 5 } });
    const r = await byokConverse("anthropic", "sk-ant-api03-aaaaaaaaaaaaaaaaaaaaaaaa", "claude-sonnet-4-5", turn);
    const body = JSON.parse(String(f.mock.calls[0]![1]!.body));
    expect(String(f.mock.calls[0]![0])).toBe("https://api.anthropic.com/v1/messages");
    expect(body.system).toBe("You are Codaq.");
    expect(body.tools).toEqual([{ name: "read_file", description: "Read", input_schema: { type: "object" } }]);
    expect(body.messages[1].content[1]).toEqual({ type: "tool_use", id: "t1", name: "read_file", input: { path: "a.js" } });
    expect(body.messages[2].content[0].type).toBe("tool_result");
    expect(body.messages[2].content[0].content[1].source.media_type).toBe("image/png");
    expect(r.stopReason).toBe("tool_use");
    expect(r.output?.message?.content).toEqual([{ text: "Done" }, { toolUse: { toolUseId: "t2", name: "read_file", input: { path: "b.js" } } }]);
    expect(r.usage).toMatchObject({ inputTokens: 10, outputTokens: 5 });
  });

  it("OpenAI / OpenRouter / Gemini: function calls and tool messages, screenshots as a follow-up image", async () => {
    for (const [provider, url] of [["openai", "https://api.openai.com/v1/chat/completions"], ["openrouter", "https://openrouter.ai/api/v1/chat/completions"], ["gemini", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"]] as const) {
      const f = reply(200, { choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: '{"path":"b.js"}' } }] } }], usage: { prompt_tokens: 7, completion_tokens: 3 } });
      const r = await byokConverse(provider, KEY, "m", turn);
      const body = JSON.parse(String(f.mock.calls[0]![1]!.body));
      expect(String(f.mock.calls[0]![0])).toBe(url);
      expect(body.messages[0]).toEqual({ role: "system", content: "You are Codaq." });
      expect(body.messages[2].tool_calls[0]).toEqual({ id: "t1", type: "function", function: { name: "read_file", arguments: '{"path":"b.js"}'.replace("b.js", "a.js") } });
      expect(body.messages[3]).toEqual({ role: "tool", tool_call_id: "t1", content: "file body" });
      expect(body.messages[4].content[1].image_url.url).toMatch(/^data:image\/png;base64,/);
      expect(body.tools[0].function.name).toBe("read_file");
      expect(provider === "openai" ? body.max_completion_tokens : body.max_tokens).toBe(2000);
      expect(r.stopReason).toBe("tool_use");
      expect(r.output?.message?.content).toEqual([{ toolUse: { toolUseId: "c1", name: "read_file", input: { path: "b.js" } } }]);
      vi.restoreAllMocks();
    }
  });
});
