import { describe, expect, it } from "vitest";
import { decideRoute, ModeNotInPlanError } from "./router.js";
import { modesForPlan } from "./modes.js";

const build = (plan: string, requestedModel: string, prompt = "Build a CRM dashboard with sign-in and a database") =>
  decideRoute({ plan: plan as never, requestedModel, prompt, fileCount: 0, classifierOutput: "build heavy" });

describe("Codaq modes", () => {
  it("one mode per plan: none on Free, Fast on Plus and PAYG, Pro on Scale, Max on Team", () => {
    expect(modesForPlan("FREE")).toEqual([]);
    expect(modesForPlan("PRO")).toEqual(["fast"]);
    expect(modesForPlan("PAYG")).toEqual(["fast"]);
    expect(modesForPlan("SCALE")).toEqual(["fast", "pro"]);
    expect(modesForPlan("TEAM")).toEqual(["fast", "pro", "max"]);
  });

  it("the server refuses modes a plan doesn't include", () => {
    expect(() => build("PRO", "codaq-max")).toThrow(ModeNotInPlanError);
    expect(() => build("PRO", "codaq-pro")).toThrow(ModeNotInPlanError);
    expect(() => build("SCALE", "codaq-max")).toThrow(ModeNotInPlanError);
    expect(() => build("FREE", "codaq-fast")).toThrow(ModeNotInPlanError);
    expect(() => build("FREE", "codaq-pro")).toThrow(ModeNotInPlanError);
  });

  it("Auto is not a mode: it picks per task and never uses the Max models, even on Scale", () => {
    const r = build("SCALE", "auto");
    expect(r.codaqMode).toBeNull();
    expect(r.model).toBe("claude-sonnet-4-6");
    const tweak = decideRoute({ plan: "SCALE", requestedModel: "auto", prompt: "change the button label", fileCount: 3, classifierOutput: "change light" });
    expect(tweak.model).toBe("claude-haiku-4-5");
  });

  it("Max uses Opus on Team; Fast uses Haiku; Free has no mode", () => {
    expect(build("TEAM", "codaq-max")).toMatchObject({ codaqMode: "max", model: "claude-opus-4-6" });
    expect(build("PRO", "codaq-fast")).toMatchObject({ codaqMode: "fast", model: "claude-haiku-4-5" });
    expect(build("FREE", "auto").codaqMode).toBeNull();
  });

  it("Max never treats a task as light", () => {
    const r = decideRoute({ plan: "TEAM", requestedModel: "codaq-max", prompt: "make the header blue", fileCount: 3, classifierOutput: "change light" });
    expect(r.complexity).toBe("standard");
  });

  it("pinning a Max-only model by name runs and is priced as Codaq Max", () => {
    expect(build("TEAM", "claude-opus-4-6")).toMatchObject({ codaqMode: "max", model: "claude-opus-4-6" });
    expect(build("SCALE", "claude-sonnet-4-6").codaqMode).toBeNull();
  });
});
