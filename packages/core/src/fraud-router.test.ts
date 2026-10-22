import { describe, expect, it } from "vitest";
import { canonicalEmail, decideSignup, errorSignature, isDisposableEmail, shouldBreakLoop } from "./fraud.js";
import { decideRoute, heuristicComplexity, parseRouterOutput } from "./router.js";

describe("FraudShield", () => {
  it("blocks disposable emails including subdomains", () => {
    expect(isDisposableEmail("a@mailinator.com")).toBe(true);
    expect(isDisposableEmail("a@x.mailinator.com")).toBe(true);
    expect(isDisposableEmail("a@YOPMAIL.com")).toBe(true);
    expect(isDisposableEmail("founder@codaq.ai")).toBe(false);
    expect(isDisposableEmail("not-an-email")).toBe(true);
  });

  it("canonicalizes gmail aliases", () => {
    expect(canonicalEmail("J.Doe+test@GoogleMail.com")).toBe("jdoe@gmail.com");
    expect(canonicalEmail("j.doe+x@company.com")).toBe("j.doe@company.com");
  });

  it("decides sign-ups", () => {
    const base = { email: "a@company.com", signupsFromIpLastHour: 0, ipBlocked: false, canonicalEmailExists: false };
    expect(decideSignup(base)).toEqual({ allow: true });
    expect(decideSignup({ ...base, signupsFromIpLastHour: 3 })).toEqual({ allow: false, reason: "IP_RATE_LIMIT" });
    expect(decideSignup({ ...base, ipBlocked: true })).toEqual({ allow: false, reason: "IP_BLOCKED" });
    expect(decideSignup({ ...base, canonicalEmailExists: true })).toEqual({ allow: false, reason: "DUPLICATE_EMAIL" });
  });

  it("recognizes the same error across attempts", () => {
    const a = errorSignature("TypeError: Cannot read properties of undefined (reading 'map') at /app/src/List.tsx:12:7");
    const b = errorSignature("TypeError: Cannot read properties of undefined (reading 'map') at /app/src/List.tsx:14:9");
    const c = errorSignature("SyntaxError: Unexpected token '<'");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(shouldBreakLoop(4)).toBe(false);
    expect(shouldBreakLoop(5)).toBe(true);
  });
});

describe("router", () => {
  it("parses classifier output", () => {
    expect(parseRouterOutput(" Build.")).toBe("build");
    expect(parseRouterOutput("nonsense")).toBeNull();
  });

  it("routes by heuristic", () => {
    expect(heuristicComplexity("Build a CRM in React", 0)).toBe("build");
    expect(heuristicComplexity("make the button pink", 10)).toBe("edit");
    expect(heuristicComplexity("Refactor auth to use Cognito", 10)).toBe("architect");
    expect(heuristicComplexity("why is this slow?", 10)).toBe("chat");
  });

  it("respects user selection and rejects hidden models", () => {
    expect(decideRoute({ requestedModel: "claude-opus-4-6", prompt: "x", fileCount: 1 }).model).toBe("claude-opus-4-6");
    expect(() => decideRoute({ requestedModel: "nova-micro", prompt: "x", fileCount: 1 })).toThrow();
    expect(decideRoute({ requestedModel: "auto", classifierOutput: "edit", prompt: "x", fileCount: 3 })).toMatchObject({
      model: "claude-haiku-4-5",
      reason: "classifier",
    });
  });
});
