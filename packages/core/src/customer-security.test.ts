import { describe, expect, it } from "vitest";
import { customerSecurity } from "./security-gate.js";

describe("customerSecurity", () => {
  it("hides which scanners ran, their cost and their names in rule ids", () => {
    const view = {
      tools: [{ tool: "gitleaks", ok: true, findings: 1, ms: 10 }],
      autoFix: { rounds: 1, fixed: 1, rawMicro: 1234 },
      text: "1 serious problem. Not checked this time: trivy, inspector.",
      findings: [{ tool: "gitleaks", rule: "gitleaks.aws-access-token", severity: "high", title: "Secret in code", file: "a.js", line: 1 }],
    };
    const out = customerSecurity(view);
    const json = JSON.stringify(out);
    expect(out.tools).toEqual([]);
    expect((out.autoFix as Record<string, unknown>).rawMicro).toBeUndefined();
    expect(out.findings[0]!.rule).toBe("codaq.aws-access-token");
    expect(json).not.toMatch(/gitleaks|trivy|inspector|1234/i);
    expect(out.findings[0]!.title).toBe("Secret in code");
  });
});
