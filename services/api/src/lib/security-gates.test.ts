import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { describe, expect, it } from "vitest";
import { DEFAULT_SECURITY_POLICY as P, normalizeSecurityPolicy } from "@codaq/core";

process.env.TABLE_NAME = "test";
const { writeBlock } = await import("./http.js");
const { signupGate } = await import("../http/signup.js");

const ev = (method: string, path: string) => ({ rawPath: path, requestContext: { http: { method } } }) as unknown as APIGatewayProxyEventV2;
const future = new Date(Date.now() + 3_600_000).toISOString();
const past = new Date(Date.now() - 1000).toISOString();

describe("writeBlock (restricted accounts keep read access and support)", () => {
  const restricted = { status: "ACTIVE", restrictionLevel: "restricted", restrictedUntil: future };
  it("refuses compute, publishing, deploys and purchases", () => {
    for (const [m, p] of [["POST", "/projects"], ["POST", "/projects/p1/runs"], ["POST", "/projects/p1/deploy/vercel"], ["POST", "/billing/checkout"], ["POST", "/billing/topup"], ["PUT", "/projects/p1/files"], ["POST", "/import/git"]]) {
      expect(writeBlock(restricted, ev(m!, p!))?.code, `${m} ${p}`).toBe("ACCOUNT_RESTRICTED");
    }
  });
  it("always allows reads, support, appeal, exports, cancelling, stopping runs and deleting", () => {
    for (const [m, p] of [["GET", "/projects"], ["POST", "/support/tickets"], ["POST", "/me/appeal"], ["POST", "/me/exports"], ["POST", "/billing/cancel"], ["POST", "/billing/card/remove"], ["POST", "/projects/p1/runs/r1/stop"], ["DELETE", "/projects/p1"], ["DELETE", "/me"], ["POST", "/notifications/read"], ["POST", "/assistant/chat"]]) {
      expect(writeBlock(restricted, ev(m!, p!)), `${m} ${p}`).toBeNull();
    }
  });
  it("ignores expired restrictions and never blocks throttled accounts here", () => {
    expect(writeBlock({ status: "ACTIVE", restrictionLevel: "restricted", restrictedUntil: past }, ev("POST", "/projects"))).toBeNull();
    expect(writeBlock({ status: "ACTIVE", restrictionLevel: "throttled", restrictedUntil: future }, ev("POST", "/projects"))).toBeNull();
    expect(writeBlock({ status: "ACTIVE" }, ev("POST", "/projects"))).toBeNull();
  });
  it("suspended and under-review accounts are read-only too", () => {
    expect(writeBlock({ status: "SUSPENDED" }, ev("POST", "/projects"))?.code).toBe("ACCOUNT_SUSPENDED");
    expect(writeBlock({ status: "FLAGGED_FOR_FRAUD" }, ev("POST", "/billing/checkout"))?.code).toBe("ACCOUNT_UNDER_REVIEW");
    expect(writeBlock({ status: "SUSPENDED" }, ev("POST", "/support/tickets"))).toBeNull();
  });
});

describe("signupGate (challenge, don't block)", () => {
  const base = { policy: P, ip: "41.58.10.20", ipAttempts: 1, netAttempts: 1, globalAttempts10m: 1, honeypot: false, automation: false, farmed: false, riskOutcome: "allow" };
  it("a normal sign-up sees nothing", () => {
    expect(signupGate(base)).toEqual({ hardLimit: false, challengeBits: null, reasons: [], captcha: false });
  });
  it("a busy network gets a challenge, not a block", () => {
    const g = signupGate({ ...base, ipAttempts: 6 });
    expect(g.hardLimit).toBe(false);
    expect(g.challengeBits).toBe(P.signup.challengeBits);
    expect(signupGate({ ...base, netAttempts: 16 }).challengeBits).toBe(P.signup.challengeBits);
  });
  it("more evidence means a harder challenge, capped", () => {
    const g = signupGate({ ...base, ipAttempts: 6, honeypot: true, automation: true, farmed: true, riskOutcome: "throttle" });
    expect(g.challengeBits).toBe(P.signup.challengeMaxBits);
    expect(g.reasons).toEqual(expect.arrayContaining(["ip_velocity", "honeypot", "automation_client", "email_pattern", "risk"]));
  });
  it("only a very high attempt rate makes a network wait", () => {
    // Above the limit: hardest challenge (shared carrier IPs); far above it (3x): wait.
    expect(signupGate({ ...base, ipAttempts: P.signup.ipHardLimitPerHour + 1 })).toMatchObject({ hardLimit: false, challengeBits: P.signup.challengeMaxBits });
    expect(signupGate({ ...base, ipAttempts: 3 * P.signup.ipHardLimitPerHour + 1 }).hardLimit).toBe(true);
    expect(signupGate({ ...base, ipAttempts: P.signup.ipHardLimitPerHour }).hardLimit).toBe(false);
  });
  it("allowlisted networks skip velocity and risk checks but not bot tells", () => {
    const pol = normalizeSecurityPolicy({ allowlist: { ips: ["41.58.10.0/24"] } });
    expect(signupGate({ ...base, policy: pol, ipAttempts: 500, netAttempts: 500, riskOutcome: "restrict" })).toEqual({ hardLimit: false, challengeBits: null, reasons: [], captcha: false });
    expect(signupGate({ ...base, policy: pol, honeypot: true }).challengeBits).not.toBeNull();
  });
  it("platform-wide burst and the emergency switch challenge everyone (cheaply)", () => {
    expect(signupGate({ ...base, globalAttempts10m: P.signup.globalBurstPer10Min + 1 }).challengeBits).toBe(P.signup.challengeBits);
    expect(signupGate({ ...base, policy: normalizeSecurityPolicy({ signup: { challengeAll: true } }) }).challengeBits).toBe(P.signup.challengeBits);
  });
});

describe("signupGate: CAPTCHA only when it clearly looks automated", () => {
  const base = { policy: P, ip: "41.58.10.20", ipAttempts: 1, netAttempts: 1, globalAttempts10m: 1, honeypot: false, automation: false, farmed: false, riskOutcome: "allow" };
  it("a busy network gets proof-of-work only", () => {
    expect(signupGate({ ...base, ipAttempts: 6 }).captcha).toBe(false);
    expect(signupGate({ ...base, ipAttempts: 6, netAttempts: 16 }).captcha).toBe(false);
  });
  it("a filled hidden field, a high risk score or 3+ warning signs add a CAPTCHA", () => {
    expect(signupGate({ ...base, honeypot: true }).captcha).toBe(true);
    expect(signupGate({ ...base, riskOutcome: "throttle" }).captcha).toBe(true);
    expect(signupGate({ ...base, ipAttempts: 6, automation: true, farmed: true }).captcha).toBe(true);
  });
  it("respects the policy switch", () => {
    expect(signupGate({ ...base, honeypot: true, policy: normalizeSecurityPolicy({ signup: { captcha: "off" } }) }).captcha).toBe(false);
    const always = signupGate({ ...base, policy: normalizeSecurityPolicy({ signup: { captcha: "always" } }) });
    expect(always.captcha).toBe(true);
    expect(always.challengeBits).toBe(P.signup.challengeBits);
  });
});
