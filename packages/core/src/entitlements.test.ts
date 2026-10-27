import { describe, expect, it } from "vitest";
import { limitsFor, MODEL_MIN_PLAN, minPlanForModel, modelsForPlan, planAllowsModel } from "./entitlements.js";
import { autoModelFor, decideRoute, PlanModelError } from "./router.js";
import { MODELS, PENDING_MODELS, type ModelId } from "./models.js";

const claude = (ids: string[]) => ids.filter((id) => MODELS[id as ModelId].provider === "Anthropic");
const sorted = (ids: string[]) => [...ids].sort();
const ALL_PENDING = PENDING_MODELS.map((m) => m.id);

describe("models by plan (current access)", () => {
  it("Free has no Claude model, only Nova Pro, Llama and gpt-oss", () => {
    expect(claude(modelsForPlan("FREE"))).toEqual([]);
    expect(sorted(modelsForPlan("FREE"))).toEqual(["gpt-oss-120b", "llama-4-maverick", "nova-pro"]);
  });
  it("Pro has one strong Claude (Sonnet 4.6) plus Haiku 4.5, never Opus", () => {
    expect(sorted(claude(modelsForPlan("PRO")))).toEqual(["claude-haiku-4-5", "claude-sonnet-4-6"]);
    expect(planAllowsModel("PRO", "claude-opus-4-6")).toBe(false);
  });
  it("Opus is on Team only (Codaq Max's models); Scale has Sonnet and Haiku", () => {
    expect(sorted(claude(modelsForPlan("SCALE")))).toEqual(["claude-haiku-4-5", "claude-sonnet-4-6"]);
    expect(sorted(claude(modelsForPlan("TEAM")))).toEqual(["claude-haiku-4-5", "claude-opus-4-6", "claude-sonnet-4-6"]);
  });
  it("models awaiting AWS access are hidden from every plan", () => {
    for (const p of ["FREE", "PRO", "SCALE", "TEAM"] as const) for (const id of ALL_PENDING) expect(modelsForPlan(p)).not.toContain(id);
  });
});

describe("newer models once AWS enables them", () => {
  it("Team gets all the newer models; Scale, Pro and Free get none", () => {
    expect(modelsForPlan("PRO", ALL_PENDING).filter((id) => ALL_PENDING.includes(id as ModelId))).toEqual([]);
    expect(modelsForPlan("FREE", ALL_PENDING).filter((id) => ALL_PENDING.includes(id as ModelId))).toEqual([]);
    expect(modelsForPlan("SCALE", ALL_PENDING).filter((id) => ALL_PENDING.includes(id as ModelId))).toEqual([]);
    expect(sorted(modelsForPlan("TEAM", ALL_PENDING).filter((id) => ALL_PENDING.includes(id as ModelId)))).toEqual(sorted(ALL_PENDING));
  });
  it("plans without Opus never get it from Auto; Team heavy builds and standard builds use the newest when approved", () => {
    expect(autoModelFor("SCALE", "agent", "heavy")).toBe("claude-sonnet-4-6");
    expect(autoModelFor("TEAM", "agent", "heavy", ["claude-opus-5-5"])).toBe("claude-opus-5-5");
    expect(autoModelFor("SCALE", "agent", "standard", ALL_PENDING)).toBe("claude-sonnet-4-6");
    expect(autoModelFor("TEAM", "agent", "standard", ALL_PENDING)).toBe("claude-sonnet-5-5");
    expect(autoModelFor("PRO", "agent", "heavy", ALL_PENDING)).toBe("claude-sonnet-4-6");
  });
  it("a pending model can't be requested before access arrives", () => {
    const base = { classifierOutput: "build heavy", prompt: "Build a CRM", fileCount: 0 };
    expect(() => decideRoute({ ...base, plan: "TEAM", requestedModel: "gpt-6-1-sol" })).toThrow(/not available/);
    expect(decideRoute({ ...base, plan: "TEAM", requestedModel: "gpt-6-1-sol", approvedModels: ["gpt-6-1-sol"] }).model).toBe("gpt-6-1-sol");
    expect(() => decideRoute({ ...base, plan: "SCALE", requestedModel: "gpt-6-1-sol", approvedModels: ["gpt-6-1-sol"] })).toThrow(PlanModelError);
  });
  it("every model has an explicit plan, and unknown ids default to Team (never Free)", () => {
    for (const id of Object.keys(MODELS)) expect(MODEL_MIN_PLAN[id as ModelId]).toBeDefined();
    expect(minPlanForModel("something-new")).toBe("TEAM");
  });
});

describe("routing respects the plan", () => {
  const base = { classifierOutput: "build heavy", prompt: "Build a full-stack CRM with auth and a database", fileCount: 0 };
  it("Auto never picks Claude on Free", () => {
    for (const mode of ["chat", "agent"] as const)
      for (const c of ["light", "standard", "heavy"] as const) expect(MODELS[autoModelFor("FREE", mode, c, ALL_PENDING)].provider).not.toBe("Anthropic");
  });
  it("Auto on Pro only picks Pro models", () => {
    for (const mode of ["chat", "agent"] as const)
      for (const c of ["light", "standard", "heavy"] as const) expect(planAllowsModel("PRO", autoModelFor("PRO", mode, c, ALL_PENDING))).toBe(true);
    expect(decideRoute({ ...base, plan: "PRO" }).model).toBe("claude-sonnet-4-6");
    // Auto is Codaq Pro on every plan: Opus only when Team chooses Codaq Max.
    expect(decideRoute({ ...base, plan: "SCALE" }).model).toBe("claude-sonnet-4-6");
    expect(decideRoute({ ...base, plan: "TEAM", requestedModel: "codaq-max" }).model).toBe("claude-opus-4-6");
  });
  it("requesting a locked model is refused with the plan it needs", () => {
    expect(() => decideRoute({ ...base, plan: "FREE", requestedModel: "claude-sonnet-4-6" })).toThrow(PlanModelError);
    try {
      decideRoute({ ...base, plan: "PRO", requestedModel: "claude-opus-4-6" });
      throw new Error("should have thrown");
    } catch (e) {
      expect((e as PlanModelError).requiredPlan).toBe("TEAM");
    }
    expect(decideRoute({ ...base, plan: "PRO", requestedModel: "claude-haiku-4-5" }).model).toBe("claude-haiku-4-5");
  });
});

describe("plan limits", () => {
  it("Free has the agent on GPT-OSS (never Claude) with a smaller budget; workspaces need Pro, collaborators need Scale, badge removal needs Pro", () => {
    expect(limitsFor("FREE")).toMatchObject({ agent: true, agentModel: "gpt-oss-120b", extraWorkspaces: 0, membersPerWorkspace: 0, removeBadge: false, boost: false });
    expect(limitsFor("PRO")).toMatchObject({ agent: true, membersPerWorkspace: 0, removeBadge: true, boost: false });
    expect(limitsFor("PRO").extraWorkspaces).toBeGreaterThan(0);
    expect(limitsFor("SCALE")).toMatchObject({ agent: true, removeBadge: true, boost: true });
    expect(limitsFor("SCALE").membersPerWorkspace).toBeGreaterThan(0);
    expect(limitsFor("unknown")).toEqual(limitsFor("FREE"));
  });
});
