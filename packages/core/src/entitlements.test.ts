import { describe, expect, it } from "vitest";
import { limitsFor, minPlanForModel, modelsForPlan, planAllowsModel } from "./entitlements.js";
import { autoModelFor, decideRoute, PlanModelError } from "./router.js";
import { MODELS } from "./models.js";

const claude = (ids: string[]) => ids.filter((id) => MODELS[id as keyof typeof MODELS].provider === "Anthropic");

describe("models by plan", () => {
  it("Free has no Claude model", () => {
    expect(claude(modelsForPlan("FREE"))).toEqual([]);
    expect(modelsForPlan("FREE").length).toBeGreaterThan(0);
  });
  it("Pro has exactly the two strongest Claude models", () => {
    expect(claude(modelsForPlan("PRO")).sort()).toEqual(["claude-opus-4-6", "claude-sonnet-4-6"]);
    expect(planAllowsModel("PRO", "claude-haiku-4-5")).toBe(false);
  });
  it("Scale and Team have every model", () => {
    const all = Object.values(MODELS).filter((m) => m.selectable).map((m) => m.id).sort();
    expect(modelsForPlan("SCALE").sort()).toEqual(all);
    expect(modelsForPlan("TEAM").sort()).toEqual(all);
  });
  it("reports the plan a locked model needs", () => {
    expect(minPlanForModel("claude-opus-4-6")).toBe("PRO");
    expect(minPlanForModel("claude-haiku-4-5")).toBe("SCALE");
    expect(minPlanForModel("nova-pro")).toBe("FREE");
  });
});

describe("routing respects the plan", () => {
  const base = { classifierOutput: "build heavy", prompt: "Build a full-stack CRM with auth and a database", fileCount: 0 };
  it("Auto never picks Claude on Free", () => {
    for (const mode of ["chat", "agent"] as const)
      for (const c of ["light", "standard", "heavy"] as const) expect(MODELS[autoModelFor("FREE", mode, c)].provider).not.toBe("Anthropic");
    expect(decideRoute({ ...base, plan: "FREE" }).model).toBe("nova-pro");
  });
  it("Auto on Pro never picks Haiku", () => {
    for (const mode of ["chat", "agent"] as const)
      for (const c of ["light", "standard", "heavy"] as const) expect(planAllowsModel("PRO", autoModelFor("PRO", mode, c))).toBe(true);
    expect(decideRoute({ ...base, plan: "PRO" }).model).toBe("claude-opus-4-6");
  });
  it("requesting a locked model is refused with the plan it needs", () => {
    expect(() => decideRoute({ ...base, plan: "FREE", requestedModel: "claude-sonnet-4-6" })).toThrow(PlanModelError);
    try {
      decideRoute({ ...base, plan: "PRO", requestedModel: "claude-haiku-4-5" });
    } catch (e) {
      expect((e as PlanModelError).requiredPlan).toBe("SCALE");
    }
    expect(decideRoute({ ...base, plan: "SCALE", requestedModel: "claude-haiku-4-5" }).model).toBe("claude-haiku-4-5");
  });
});

describe("plan limits", () => {
  it("workspaces need Pro, collaborators need Scale, badge removal needs Pro", () => {
    expect(limitsFor("FREE")).toMatchObject({ extraWorkspaces: 0, membersPerWorkspace: 0, removeBadge: false, boost: false });
    expect(limitsFor("PRO")).toMatchObject({ membersPerWorkspace: 0, removeBadge: true, boost: false });
    expect(limitsFor("PRO").extraWorkspaces).toBeGreaterThan(0);
    expect(limitsFor("SCALE")).toMatchObject({ removeBadge: true, boost: true });
    expect(limitsFor("SCALE").membersPerWorkspace).toBeGreaterThan(0);
    expect(limitsFor("unknown")).toEqual(limitsFor("FREE"));
  });
});
