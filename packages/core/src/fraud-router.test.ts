import { describe, expect, it } from "vitest";
import { canonicalEmail, decideSignup, errorSignature, isDisposableEmail, shouldBreakLoop } from "./fraud.js";
import { decideRoute, heuristicIntent, parseIntentOutput } from "./router.js";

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

describe("intent routing", () => {
  const intentOf = (prompt: string, hasFiles: boolean) => heuristicIntent(prompt, hasFiles).intent;

  it.each([
    ["Hello", false],
    ["hi there!", false],
    ["Hey, good morning", true],
    ["thanks!", true],
    ["ok cool", true],
    ["who are you?", false],
    ["I'm a baker", false],
  ])("treats %j as conversation (has files: %s)", (prompt, hasFiles) => {
    expect(intentOf(prompt, hasFiles)).toBe("conversation");
  });

  it.each([
    ["What is React?", false],
    ["How does authentication work in this app?", true],
    ["Which database should I use for a marketplace?", false],
    ["Explain the difference between REST and GraphQL", false],
    ["How do I add a login page?", true],
  ])("answers %j as a question", (prompt, hasFiles) => {
    expect(intentOf(prompt, hasFiles)).toBe("question");
  });

  it.each([
    ["Build a CRM in React", false],
    ["Create a landing page for my bakery", false],
    ["Can you make me a todo app?", false],
    ["Add a new pricing page", true],
    ["I want an online store for shoes", false],
  ])("builds for %j", (prompt, hasFiles) => {
    expect(intentOf(prompt, hasFiles)).toBe("build");
  });

  it.each([
    ["Make the header blue", true],
    ["Fix the error in the cart", true],
    ["Remove the footer", true],
    ["Rename the app to Bloom", true],
  ])("changes code for %j", (prompt, hasFiles) => {
    expect(intentOf(prompt, hasFiles)).toBe("change");
  });

  it("parses classifier output and tolerates noise", () => {
    expect(parseIntentOutput("conversation light")).toEqual({ intent: "conversation", complexity: "light" });
    expect(parseIntentOutput(" Build, heavy.")).toEqual({ intent: "build", complexity: "heavy" });
    expect(parseIntentOutput("question")).toEqual({ intent: "question", complexity: "standard" });
    expect(parseIntentOutput("I think this is a request")).toBeNull();
  });

  it("decides mode independently of the chosen model", () => {
    // Picking a model must not force a build.
    expect(decideRoute({ requestedModel: "claude-sonnet-4-6", prompt: "Hello", fileCount: 0 })).toMatchObject({
      intent: "conversation",
      mode: "chat",
      model: "claude-sonnet-4-6",
    });
    // Classifier wins over the heuristic.
    expect(decideRoute({ requestedModel: "auto", classifierOutput: "question light", prompt: "build?", fileCount: 3 })).toMatchObject({
      intent: "question",
      mode: "chat",
      reason: "classifier",
    });
    // A change request to an empty project is a build.
    expect(decideRoute({ requestedModel: "auto", classifierOutput: "change light", prompt: "make it blue", fileCount: 0 }).intent).toBe("build");
    expect(decideRoute({ requestedModel: "auto", prompt: "Build a CRM with auth and payments", fileCount: 0 })).toMatchObject({
      mode: "agent",
      model: "claude-sonnet-4-6",
    });
    expect(() => decideRoute({ requestedModel: "nova-micro", prompt: "x", fileCount: 1 })).toThrow();
  });
});

describe("project names", () => {
  it("names projects from build requests, not greetings", async () => {
    const { projectNameFromPrompt, UNTITLED_PROJECT } = await import("./naming.js");
    expect(projectNameFromPrompt("Hello")).toBe(UNTITLED_PROJECT);
    expect(projectNameFromPrompt("Build a landing page for a yoga studio called Still Water: hero")).toBe("Landing page for a yoga studio");
    expect(projectNameFromPrompt("Can you make me a todo app?")).toBe("Todo app");
  });
});
