import { describe, expect, it } from "vitest";
import { applySignal, automationClient, currentScore, decide, EMPTY_RISK, farmedEmailPattern, ipAllowed, subnetOf, type AiAssessment, type RiskState } from "./risk.js";
import { DEFAULT_SECURITY_POLICY as P, normalizeSecurityPolicy, isIpOrCidr, type SignalKind } from "./security-policy.js";

const NOW = Date.parse("2026-10-24T12:00:00Z");
const withSignals = (...kinds: SignalKind[]): RiskState => kinds.reduce((s, k) => applySignal(s, k, P, { now: NOW }), EMPTY_RISK);
const ai = (o: Partial<AiAssessment>): AiAssessment => ({ riskLevel: "high", confidence: 0.9, categories: [], summary: "s", recommendedAction: "restrict", model: "m", at: "x", ...o });

describe("risk score", () => {
  it("adds weights and decays with the half-life", () => {
    const s = applySignal(EMPTY_RISK, "prompt_rate", P, { now: NOW });
    expect(s.score).toBe(15);
    expect(s.kinds.prompt_rate).toBe(1);
    expect(currentScore(s, P, NOW + P.scoreHalfLifeHours * 3_600_000)).toBeCloseTo(7.5);
  });
  it("bounds evidence and repeats", () => {
    let s = EMPTY_RISK;
    for (let i = 0; i < 30; i++) s = applySignal(s, "loop_breaker", P, { now: NOW, note: "x".repeat(500) });
    expect(s.recent).toHaveLength(20);
    expect(s.recent[0]!.note!.length).toBe(200);
    expect(applySignal(EMPTY_RISK, "prompt_rate", P, { now: NOW, times: 99 }).kinds.prompt_rate).toBe(10);
  });
});

describe("decide", () => {
  it("allows a clean account", () => {
    expect(decide({ action: "ai_task", state: EMPTY_RISK, policy: P, now: NOW }).outcome).toBe("allow");
  });
  it("no single signal, however strong, throttles on its own", () => {
    for (const k of Object.keys(P.signals) as SignalKind[]) expect(decide({ action: "ai_task", state: withSignals(k), policy: P, now: NOW }).outcome, k).not.toBe("throttle");
  });
  it("one weak signal never does more than monitor", () => {
    const d = decide({ action: "ai_task", state: withSignals("prompt_rate"), policy: P, now: NOW });
    expect(d.outcome).toBe("monitor");
    expect(d.needsReview).toBe(false);
  });
  it("challenges sign-ups in the challenge band but only monitors other actions", () => {
    const s = withSignals("signup_email_pattern", "signup_ip_velocity");
    expect(decide({ action: "signup", state: s, policy: P, now: NOW }).outcome).toBe("challenge");
    expect(decide({ action: "ai_task", state: s, policy: P, now: NOW }).outcome).toBe("monitor");
  });
  it("many repeats of ONE signal kind never restrict an account", () => {
    let s = EMPTY_RISK;
    for (let i = 0; i < 20; i++) s = applySignal(s, "malicious_code", P, { now: NOW });
    const d = decide({ action: "ai_task", state: s, policy: P, now: NOW });
    expect(d.outcome).toBe("block_action");
    expect(d.reasons.join(" ")).toMatch(/not enough independent evidence/);
  });
  it("weak-only signals never restrict even with a high score", () => {
    let s = EMPTY_RISK;
    for (let i = 0; i < 4; i++) s = applySignal(applySignal(s, "prompt_rate", P, { now: NOW }), "checkout_velocity", P, { now: NOW });
    expect(currentScore(s, P, NOW)).toBeGreaterThanOrEqual(P.thresholds.restrict);
    expect(decide({ action: "ai_task", state: s, policy: P, now: NOW }).outcome).toBe("block_action");
  });
  it("restricts with a high score from two kinds incl. a strong one, and asks for review", () => {
    const d = decide({ action: "ai_task", state: withSignals("malicious_code", "acceptable_use", "acceptable_use", "prompt_rate"), policy: P, now: NOW });
    expect(d.outcome).toBe("restrict");
    expect(d.needsReview).toBe(true);
    expect(d.severity).toBe("high");
  });
  it("a hard floor is never lowered", () => {
    expect(decide({ action: "ai_task", state: EMPTY_RISK, policy: P, floor: "block_action", floorReason: "ceiling", now: NOW }).outcome).toBe("block_action");
  });
  it("AI can raise by one step only, at most to throttle, and never restricts", () => {
    const d = decide({ action: "ai_task", state: EMPTY_RISK, policy: P, ai: ai({}), now: NOW });
    expect(d.outcome).toBe("monitor");
    expect(d.needsReview).toBe(true);
    const s = withSignals("signup_email_pattern", "signup_ip_velocity"); // monitor band for ai_task
    expect(decide({ action: "ai_task", state: s, policy: P, ai: ai({}), now: NOW }).outcome).toBe("challenge");
    const t = withSignals("malicious_code", "prompt_rate"); // 55 → throttle
    expect(decide({ action: "ai_task", state: t, policy: P, ai: ai({}), now: NOW }).outcome).toBe("throttle");
  });
  it("AI can't lower a deterministic outcome and low-confidence AI is ignored", () => {
    const s = withSignals("malicious_code", "acceptable_use", "acceptable_use", "prompt_rate");
    expect(decide({ action: "ai_task", state: s, policy: P, ai: ai({ riskLevel: "low", recommendedAction: "none" }), now: NOW }).outcome).toBe("restrict");
    const d = decide({ action: "ai_task", state: EMPTY_RISK, policy: P, ai: ai({ confidence: 0.3 }), now: NOW });
    expect(d.outcome).toBe("allow");
    expect(d.needsReview).toBe(false);
  });
  it("asks for AI review only in the ambiguous band", () => {
    expect(decide({ action: "ai_task", state: withSignals("prompt_rate"), policy: P, now: NOW }).wantsAiReview).toBe(false);
    expect(decide({ action: "ai_task", state: withSignals("malicious_code", "loop_breaker"), policy: P, now: NOW }).wantsAiReview).toBe(true);
    expect(decide({ action: "ai_task", state: withSignals("malicious_code", "loop_breaker"), policy: P, ai: ai({}), now: NOW }).wantsAiReview).toBe(false);
  });
  it("allowlisted subjects are not challenged or restricted", () => {
    const d = decide({ action: "ai_task", state: withSignals("malicious_code", "acceptable_use", "acceptable_use", "prompt_rate"), policy: P, allowlisted: true, now: NOW });
    expect(d.outcome).toBe("monitor");
  });
  it("monitor mode records the shadow outcome but enforces nothing harsh", () => {
    const m = normalizeSecurityPolicy({ mode: "monitor" });
    const d = decide({ action: "ai_task", state: withSignals("malicious_code", "acceptable_use", "acceptable_use", "prompt_rate"), policy: m, now: NOW });
    expect(d.outcome).toBe("monitor");
    expect(d.shadowOutcome).toBe("restrict");
    expect(decide({ action: "ai_task", state: EMPTY_RISK, policy: m, floor: "block_action", now: NOW }).outcome).toBe("block_action");
  });
});

describe("policy normalisation", () => {
  it("falls back to defaults for junk", () => {
    expect(normalizeSecurityPolicy(null)).toEqual(P);
    expect(normalizeSecurityPolicy({ thresholds: "x", signals: 5, ai: { modelId: "bad model id!" } })).toEqual(P);
  });
  it("clamps so a typo can't disable protections", () => {
    const n = normalizeSecurityPolicy({ thresholds: { throttle: 50, restrict: 1 }, restrictMinSignalKinds: 1, dailyCeilingUsd: { FREE: -5 }, signup: { challengeBits: 99 } });
    expect(n.thresholds.restrict).toBe(51);
    expect(n.restrictMinSignalKinds).toBe(2);
    expect(n.dailyCeilingUsd.FREE).toBe(1);
    expect(n.signup.challengeBits).toBe(24);
  });
  it("validates allowlists", () => {
    const n = normalizeSecurityPolicy({ allowlist: { ips: ["10.0.0.0/8", "nope", "2001:db8::/32", "1.2.3.4", "1.2.3.4"], emailDomains: ["Acme.com", "x"], subs: ["abc", "user-123456"] } });
    expect(n.allowlist.ips).toEqual(["10.0.0.0/8", "2001:db8::/32", "1.2.3.4"]);
    expect(n.allowlist.emailDomains).toEqual(["acme.com"]);
    expect(n.allowlist.subs).toEqual(["user-123456"]);
    expect(isIpOrCidr("300.1.1.1")).toBe(false);
  });
});

describe("network helpers", () => {
  it("groups subnets", () => {
    expect(subnetOf("41.58.10.200")).toBe("41.58.10.0/24");
    expect(subnetOf("2001:db8:1:2:3:4:5:6")).toBe("2001:0db8:0001:0002::/64");
    expect(subnetOf("2001:db8::1")).toBe("2001:0db8:0000:0000::/64");
  });
  it("matches allowlisted IPs and CIDRs", () => {
    expect(ipAllowed("10.1.2.3", ["10.0.0.0/8"])).toBe(true);
    expect(ipAllowed("11.1.2.3", ["10.0.0.0/8"])).toBe(false);
    expect(ipAllowed("1.2.3.4", ["1.2.3.4"])).toBe(true);
    expect(ipAllowed("2001:db8::5", ["2001:db8::/32"])).toBe(true);
    expect(ipAllowed("2001:db9::5", ["2001:db8::/32"])).toBe(false);
    expect(ipAllowed("1.2.3.4", ["2001:db8::/32"])).toBe(false);
  });
  it("detects scripted clients but not browsers or the mobile app", () => {
    expect(automationClient("curl/8.1")).toBe(true);
    expect(automationClient("python-requests/2.31")).toBe(true);
    expect(automationClient(undefined)).toBe(true);
    expect(automationClient("Mozilla/5.0 (Linux; Android 14; SM-A366B) AppleWebKit/537.36 Chrome/129 Mobile Safari/537.36")).toBe(false);
    expect(automationClient("okhttp/4.12.0")).toBe(false);
  });
  it("spots farmed e-mail local parts", () => {
    expect(farmedEmailPattern("bob7", ["bob1", "bob2"])).toBe(true);
    expect(farmedEmailPattern("bob7", ["bob1", "alice"])).toBe(false);
    expect(farmedEmailPattern("ab1", ["ab2", "ab3"])).toBe(false);
  });
});
