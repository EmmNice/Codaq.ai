import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ calls: [] as string[], answers: new Set<string>(), stored: null as Record<string, unknown> | null }));

vi.mock("@aws-sdk/client-bedrock", () => ({
  BedrockClient: class {
    send = async () => ({
      modelSummaries: [
        // Already in Codaq's list: never probed by discovery.
        { modelId: "anthropic.claude-sonnet-4-6", modelName: "Claude Sonnet 4.6", providerName: "Anthropic", modelLifecycle: { status: "ACTIVE" }, inputModalities: ["TEXT"], inferenceTypesSupported: ["INFERENCE_PROFILE"] },
        { modelId: "anthropic.claude-opus-4-8", modelName: "Claude Opus 4.8", providerName: "Anthropic", modelLifecycle: { status: "ACTIVE" }, inputModalities: ["TEXT"], inferenceTypesSupported: ["INFERENCE_PROFILE"] },
        { modelId: "acme.open-1", modelName: "Open 1", providerName: "Acme", modelLifecycle: { status: "ACTIVE" }, inputModalities: ["TEXT"], inferenceTypesSupported: ["ON_DEMAND"] },
        { modelId: "acme.old-0", modelName: "Old 0", providerName: "Acme", modelLifecycle: { status: "LEGACY" }, inputModalities: ["TEXT"], inferenceTypesSupported: ["ON_DEMAND"] },
      ],
    });
  },
  ListFoundationModelsCommand: class {
    constructor(public input: unknown) {}
  },
}));
vi.mock("./bedrock.js", () => ({
  bedrock: {
    send: async (c: { input: { modelId: string } }) => {
      m.calls.push(c.input.modelId);
      if (m.answers.has(c.input.modelId)) return {};
      throw Object.assign(new Error(`${c.input.modelId} is not available for this account`), { name: "AccessDeniedException" });
    },
  },
}));
vi.mock("./db.js", () => ({
  nowIso: () => "2026-10-23T00:00:00.000Z",
  ddb: {
    send: async (c: { input: { Item?: Record<string, unknown> } }) => {
      if (c.input.Item) m.stored = c.input.Item;
      return { Item: m.stored ?? undefined };
    },
  },
}));
vi.mock("./audit.js", () => ({ audit: async () => undefined }));
vi.mock("./env.js", () => ({ env: { tableName: "test-table" } }));

beforeEach(() => {
  m.calls = [];
  m.answers = new Set();
  m.stored = null;
});

describe("discovery of models that aren't in Codaq's list", () => {
  it("probes only new, active models, through the us. profile when one is needed", async () => {
    const { checkModelAccess, resetModelAccessCache } = await import("./model-access.js");
    resetModelAccessCache();
    m.answers.add("acme.open-1");
    const r = await checkModelAccess();
    expect(Object.keys(r.discovered).sort()).toEqual(["acme.open-1", "anthropic.claude-opus-4-8"]);
    expect(m.calls).toContain("us.anthropic.claude-opus-4-8");
    expect(m.calls).not.toContain("us.anthropic.claude-sonnet-4-6");
    expect(m.calls.some((c) => c.includes("old-0"))).toBe(false);
    expect(r.discovered["anthropic.claude-opus-4-8"]).toMatchObject({ ok: false, name: "Claude Opus 4.8" });
    expect(r.discovered["acme.open-1"]).toMatchObject({ ok: true, callId: "acme.open-1" });
    expect(r.newlyCallable).toEqual(["acme.open-1"]);
    // A provider Codaq already uses is checked before an unknown vendor.
    expect(m.calls.indexOf("us.anthropic.claude-opus-4-8")).toBeLessThan(m.calls.indexOf("acme.open-1"));
    expect(m.stored?.discovered).toBeTruthy();
  });
  it("reports a model once when it starts answering", async () => {
    const { checkModelAccess, resetModelAccessCache } = await import("./model-access.js");
    resetModelAccessCache();
    await checkModelAccess();
    m.answers.add("us.anthropic.claude-opus-4-8");
    const second = await checkModelAccess();
    expect(second.newlyCallable).toEqual(["anthropic.claude-opus-4-8"]);
    const third = await checkModelAccess();
    expect(third.newlyCallable).toEqual([]);
    expect(third.discovered["anthropic.claude-opus-4-8"]?.since).toBeTruthy();
  });
});
