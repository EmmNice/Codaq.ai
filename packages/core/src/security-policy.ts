/**
 * Security and abuse-prevention policy: every threshold, weight, limit and allowlist the risk
 * engine uses, in ONE place. Stored as a DynamoDB item (PK "CONFIG", SK "SECURITY") that staff edit
 * in the console (Security → Policy); missing or invalid values fall back to these defaults, so a
 * fresh stage is protected without any setup. Nothing in the enforcement code hard-codes a
 * threshold — it reads the normalised policy.
 *
 * Design rules (also in docs/security/README.md):
 *  - Deterministic, server-side checks enforce everything. AI analysis only adds explanations and
 *    recommendations; it can never grant access, lift a limit or apply an account-level action.
 *  - Proportionate: one weak signal never restricts an account. Account-level restrictions need a
 *    high score from at least two independent signal kinds, are temporary, and go to human review.
 *  - Shared networks are normal (offices, campuses, mobile carriers, VPNs): IP signals are weak and
 *    only ever slow sign-ups down (a proof-of-work challenge), never block logins.
 */
import type { PlanId } from "./plans.js";

/** Everything the engine can observe. Weights live in the policy so staff can tune them. */
export const SIGNAL_KINDS = {
  // Sign-up
  signup_ip_velocity: "Many sign-up attempts from one network",
  signup_subnet_velocity: "Many sign-up attempts from one network range",
  signup_global_burst: "Platform-wide sign-up burst",
  signup_email_pattern: "Look-alike email addresses (account farming)",
  signup_honeypot: "Hidden form field filled in (automation)",
  signup_automation_client: "Automated client (no browser, scripted user agent)",
  signup_challenge_failed: "Failed or forged sign-up challenge",
  disposable_email: "Disposable email address",
  // Login / account
  login_failures: "Repeated failed sign-ins",
  password_reset_burst: "Repeated password-reset emails",
  // Usage
  prompt_rate: "Unusually fast prompts",
  loop_breaker: "Agent stuck fixing the same error",
  spend_ceiling: "Daily safety ceiling reached",
  acceptable_use: "Request against the acceptable-use policy",
  acceptable_use_review: "Request that may be against the acceptable-use policy",
  malicious_code: "Generated code looks malicious",
  prompt_injection: "Attempt to override instructions or extract secrets",
  // Authorization
  cross_tenant_probe: "Repeated access to other customers' resources",
  // Payments
  payment_mismatch: "Payment didn't match its checkout",
  payment_dispute: "Payment disputed / charged back",
  checkout_velocity: "Many checkouts in a short time",
  // Referrals
  referral_abuse: "Referral looks like self-referral or a sign-up farm",
} as const;
export type SignalKind = keyof typeof SIGNAL_KINDS;

/** What the engine can decide, mildest first. Order matters (severity comparisons). */
export const OUTCOMES = ["allow", "monitor", "challenge", "throttle", "block_action", "restrict", "escalate"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export type RiskSeverity = "info" | "low" | "medium" | "high" | "critical";
export const RISK_SEVERITIES: RiskSeverity[] = ["info", "low", "medium", "high", "critical"];

export interface SignalWeight {
  /** Points added to the subject's risk score each time the signal fires. */
  weight: number;
  /** A strong signal is meaningful on its own (e.g. a forged challenge); weak ones need company. */
  strong: boolean;
}

export interface SecurityPolicy {
  /** Kill switch for automated responses: "monitor" logs every decision but enforces only the
   *  baseline controls (auth, billing integrity, ceilings) — for safe rollout. */
  mode: "enforce" | "monitor";
  signals: Record<SignalKind, SignalWeight>;
  /** Risk score half-life: old behaviour fades so a past mistake doesn't follow a customer forever. */
  scoreHalfLifeHours: number;
  /** Score bands → outcome (≥ value). Ordered ascending. */
  thresholds: { monitor: number; challenge: number; throttle: number; aiReview: number; restrict: number; escalate: number };
  /** An automatic account restriction also needs this many different signal kinds. */
  restrictMinSignalKinds: number;
  /** Automatic restrictions expire unless staff extend them (hours). */
  autoRestrictHours: number;
  /** A temporary throttle (prompt-rate etc.) lasts this long (minutes). */
  throttleMinutes: number;
  signup: {
    /** Attempts from one IP per hour before a challenge is required (shared IPs are normal). */
    ipAttemptsPerHour: number;
    /** Attempts from one /24 (IPv4) or /64 (IPv6) per hour before a challenge. */
    subnetAttemptsPerHour: number;
    /** Platform-wide sign-ups per 10 minutes before everyone gets a (cheap) challenge. */
    globalBurstPer10Min: number;
    /** Attempts from one IP per hour after which it must wait (429), challenge or not. */
    ipHardLimitPerHour: number;
    /** Proof-of-work difficulty (leading zero bits). +2 bits per extra risk band. */
    challengeBits: number;
    challengeMaxBits: number;
    /** Challenge lifetime (seconds). */
    challengeTtlSeconds: number;
    /** Always challenge every sign-up (emergency control). */
    challengeAll: boolean;
    /**
     * CAPTCHA (Cloudflare Turnstile) on top of the proof-of-work check, when keys are configured:
     * "high_risk" = only when the sign-up looks automated (hidden field filled, high risk score,
     * or 3+ warning signs), "always", or "off".
     */
    captcha: "off" | "high_risk" | "always";
  };
  login: {
    /** Sign-in attempts per account per hour before a temporary pause (brute force). */
    attemptsPerAccountPerHour: number;
    /** Password-reset emails per account per hour. */
    resetEmailsPerHour: number;
    /** Platform-wide failed sign-ins per 10 minutes that raise a credential-stuffing alert. */
    globalFailuresPer10Min: number;
  };
  usage: {
    /** Prompts per minute per account before a short throttle (not a suspension). */
    promptsPerMinute: number;
    /** While throttled: prompts per minute allowed. */
    throttledPromptsPerMinute: number;
    /** Checkouts (plan or credit) started per account per hour (card-testing protection). */
    checkoutsPerHour: number;
    /** Cross-tenant denials (404 on someone else's resource) per account per hour → signal. */
    crossTenantDenialsPerHour: number;
  };
  /**
   * Per-account daily safety ceiling on AI/compute spend, in customer credit (USD), by plan.
   * Generous: normal building never reaches it. Reached → new tasks pause until midnight UTC with
   * a clear message; running tasks finish; balance is untouched. Warned at `warnAtPct`.
   */
  dailyCeilingUsd: Record<PlanId, number>;
  warnAtPct: number;
  /** Emergency stop: pause ALL new AI/compute for everyone (in-flight tasks finish). */
  emergencyStop: boolean;
  /** Emergency: pause new AI tasks on the Free plan only. */
  pauseFreeAi: boolean;
  allowlist: {
    /** Exact IPs or CIDRs (office/CI networks) that never get sign-up challenges or IP signals. */
    ips: string[];
    /** Email domains (customers' company domains) treated as trusted at sign-up. */
    emailDomains: string[];
    /** Account subs exempt from automatic restrictions (still logged and alerted). */
    subs: string[];
  };
  ai: {
    /** AI-assisted analysis on/off. Off = deterministic only (every protection still works). */
    enabled: boolean;
    /** Bedrock model for analysis (cheap, fast). */
    modelId: string;
    /** Hard caps: analyses per UTC day and raw USD per UTC day. */
    maxPerDay: number;
    maxDailyUsd: number;
    /** Subjects analysed per sweep (every 10 minutes): bounds concurrency and cost. */
    batchSize: number;
    /** One analysis per subject per this many hours (attackers can't force repeats). */
    perSubjectCooldownHours: number;
    timeoutMs: number;
    /** Consecutive failures that open the circuit breaker, and how long it stays open. */
    breakerFailures: number;
    breakerMinutes: number;
  };
  alerts: {
    /** Minimum severity that emails staff. */
    notifyAtSeverity: RiskSeverity;
    /** The same alert (kind + subject) at most once per this many minutes. */
    dedupMinutes: number;
    /** Security events per 10 minutes (platform-wide) that raise one "widespread abuse" alert. */
    burstPer10Min: number;
  };
  retention: {
    /** Days security events (with IPs) are kept. */
    eventDays: number;
    /** Days risk state is kept after the last signal. */
    riskStateDays: number;
  };
  updatedAt?: string;
  updatedBy?: string;
}

const W = (weight: number, strong = false): SignalWeight => ({ weight, strong });

export const DEFAULT_SECURITY_POLICY: SecurityPolicy = {
  mode: "enforce",
  signals: {
    signup_ip_velocity: W(10),
    signup_subnet_velocity: W(6),
    signup_global_burst: W(2),
    signup_email_pattern: W(20),
    signup_honeypot: W(35, true),
    signup_automation_client: W(15),
    signup_challenge_failed: W(30, true),
    disposable_email: W(10),
    login_failures: W(15),
    password_reset_burst: W(10),
    prompt_rate: W(15),
    loop_breaker: W(5),
    spend_ceiling: W(10),
    acceptable_use: W(40, true),
    acceptable_use_review: W(15),
    malicious_code: W(40, true),
    prompt_injection: W(15),
    cross_tenant_probe: W(30, true),
    payment_mismatch: W(30, true),
    payment_dispute: W(35, true),
    checkout_velocity: W(15),
    referral_abuse: W(15),
  },
  // No single signal reaches "throttle" (45) on its own; an automatic restriction (90) needs
  // three or more pieces of evidence including a strong one.
  scoreHalfLifeHours: 72,
  thresholds: { monitor: 10, challenge: 25, throttle: 45, aiReview: 40, restrict: 90, escalate: 120 },
  restrictMinSignalKinds: 2,
  autoRestrictHours: 72,
  throttleMinutes: 15,
  signup: {
    ipAttemptsPerHour: 5,
    subnetAttemptsPerHour: 15,
    globalBurstPer10Min: 200,
    ipHardLimitPerHour: 30,
    challengeBits: 14,
    challengeMaxBits: 18,
    challengeTtlSeconds: 600,
    challengeAll: false,
    captcha: "high_risk",
  },
  login: { attemptsPerAccountPerHour: 30, resetEmailsPerHour: 5, globalFailuresPer10Min: 300 },
  usage: { promptsPerMinute: 10, throttledPromptsPerMinute: 4, checkoutsPerHour: 10, crossTenantDenialsPerHour: 20 },
  // Paid plans are limited by their prepaid balance, not a daily reset — these are only a runaway
  // backstop, set well above any normal day's use so a paying customer never hits a daily wall.
  dailyCeilingUsd: { FREE: 20, PAYG: 2000, PRO: 2000, SCALE: 5000, TEAM: 10000 },
  warnAtPct: 80,
  emergencyStop: false,
  pauseFreeAi: false,
  allowlist: { ips: [], emailDomains: [], subs: [] },
  ai: {
    enabled: true,
    modelId: "us.amazon.nova-micro-v1:0",
    maxPerDay: 300,
    maxDailyUsd: 2,
    batchSize: 5,
    perSubjectCooldownHours: 6,
    timeoutMs: 8000,
    breakerFailures: 3,
    breakerMinutes: 30,
  },
  alerts: { notifyAtSeverity: "high", dedupMinutes: 60, burstPer10Min: 100 },
  retention: { eventDays: 90, riskStateDays: 90 },
};

const num = (v: unknown, fallback: number, min: number, max: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
const strings = (v: unknown, max: number, valid: (s: string) => boolean) =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter((x) => x && valid(x)))].slice(0, max) : [];

const IPV4_CIDR = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}(\/(3[0-2]|[12]?\d))?$/;
const IPV6_CIDR = /^[0-9a-f:]{2,39}(\/(12[0-8]|1[01]\d|\d?\d))?$/i;
export const isIpOrCidr = (s: string) => IPV4_CIDR.test(s) || (s.includes(":") && IPV6_CIDR.test(s));
const DOMAIN = /^(?=.{3,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/i;

/**
 * Validates and clamps a stored policy. Clamps keep a typo from disabling a protection: e.g. the
 * restriction threshold can't be set below the throttle threshold, and ceilings stay positive.
 */
export function normalizeSecurityPolicy(stored: unknown): SecurityPolicy {
  const s = (stored && typeof stored === "object" ? stored : {}) as Partial<SecurityPolicy> & Record<string, unknown>;
  const d = DEFAULT_SECURITY_POLICY;
  const sig = (s.signals ?? {}) as Partial<Record<SignalKind, Partial<SignalWeight>>>;
  const signals = Object.fromEntries(
    (Object.keys(d.signals) as SignalKind[]).map((k) => [k, { weight: num(sig[k]?.weight, d.signals[k].weight, 0, 200), strong: bool(sig[k]?.strong, d.signals[k].strong) }]),
  ) as Record<SignalKind, SignalWeight>;
  const t = (s.thresholds ?? {}) as Partial<SecurityPolicy["thresholds"]>;
  const monitor = num(t.monitor, d.thresholds.monitor, 1, 500);
  const challenge = num(t.challenge, d.thresholds.challenge, monitor, 500);
  const throttle = num(t.throttle, d.thresholds.throttle, challenge, 500);
  const restrict = num(t.restrict, d.thresholds.restrict, throttle + 1, 1000);
  const thresholds = { monitor, challenge, throttle, aiReview: num(t.aiReview, d.thresholds.aiReview, challenge, restrict), restrict, escalate: num(t.escalate, d.thresholds.escalate, restrict, 2000) };
  const su = (s.signup ?? {}) as Partial<SecurityPolicy["signup"]>;
  const challengeBits = num(su.challengeBits, d.signup.challengeBits, 8, 24);
  const lo = (s.login ?? {}) as Partial<SecurityPolicy["login"]>;
  const us = (s.usage ?? {}) as Partial<SecurityPolicy["usage"]>;
  const ceil = (s.dailyCeilingUsd ?? {}) as Partial<Record<PlanId, number>>;
  const al = (s.allowlist ?? {}) as Partial<SecurityPolicy["allowlist"]>;
  const ai = (s.ai ?? {}) as Partial<SecurityPolicy["ai"]>;
  const at = (s.alerts ?? {}) as Partial<SecurityPolicy["alerts"]>;
  const re = (s.retention ?? {}) as Partial<SecurityPolicy["retention"]>;
  return {
    mode: s.mode === "monitor" ? "monitor" : "enforce",
    signals,
    scoreHalfLifeHours: num(s.scoreHalfLifeHours, d.scoreHalfLifeHours, 1, 24 * 90),
    thresholds,
    restrictMinSignalKinds: Math.round(num(s.restrictMinSignalKinds, d.restrictMinSignalKinds, 2, 6)),
    autoRestrictHours: num(s.autoRestrictHours, d.autoRestrictHours, 1, 24 * 14),
    throttleMinutes: num(s.throttleMinutes, d.throttleMinutes, 1, 24 * 60),
    signup: {
      ipAttemptsPerHour: Math.round(num(su.ipAttemptsPerHour, d.signup.ipAttemptsPerHour, 1, 1000)),
      subnetAttemptsPerHour: Math.round(num(su.subnetAttemptsPerHour, d.signup.subnetAttemptsPerHour, 1, 10000)),
      globalBurstPer10Min: Math.round(num(su.globalBurstPer10Min, d.signup.globalBurstPer10Min, 1, 100000)),
      ipHardLimitPerHour: Math.round(num(su.ipHardLimitPerHour, d.signup.ipHardLimitPerHour, 5, 10000)),
      challengeBits,
      challengeMaxBits: num(su.challengeMaxBits, d.signup.challengeMaxBits, challengeBits, 26),
      challengeTtlSeconds: num(su.challengeTtlSeconds, d.signup.challengeTtlSeconds, 60, 3600),
      challengeAll: bool(su.challengeAll, d.signup.challengeAll),
      captcha: su.captcha === "off" || su.captcha === "always" ? su.captcha : "high_risk",
    },
    login: {
      attemptsPerAccountPerHour: Math.round(num(lo.attemptsPerAccountPerHour, d.login.attemptsPerAccountPerHour, 5, 1000)),
      resetEmailsPerHour: Math.round(num(lo.resetEmailsPerHour, d.login.resetEmailsPerHour, 1, 100)),
      globalFailuresPer10Min: Math.round(num(lo.globalFailuresPer10Min, d.login.globalFailuresPer10Min, 10, 1_000_000)),
    },
    usage: {
      promptsPerMinute: Math.round(num(us.promptsPerMinute, d.usage.promptsPerMinute, 2, 1000)),
      throttledPromptsPerMinute: Math.round(num(us.throttledPromptsPerMinute, d.usage.throttledPromptsPerMinute, 1, 100)),
      checkoutsPerHour: Math.round(num(us.checkoutsPerHour, d.usage.checkoutsPerHour, 1, 1000)),
      crossTenantDenialsPerHour: Math.round(num(us.crossTenantDenialsPerHour, d.usage.crossTenantDenialsPerHour, 3, 10000)),
    },
    dailyCeilingUsd: Object.fromEntries((Object.keys(d.dailyCeilingUsd) as PlanId[]).map((p) => [p, num(ceil[p], d.dailyCeilingUsd[p], 1, 100_000)])) as Record<PlanId, number>,
    warnAtPct: num(s.warnAtPct, d.warnAtPct, 50, 99),
    emergencyStop: bool(s.emergencyStop, false),
    pauseFreeAi: bool(s.pauseFreeAi, false),
    allowlist: {
      ips: strings(al.ips, 500, isIpOrCidr),
      emailDomains: strings(al.emailDomains, 500, (x) => DOMAIN.test(x)).map((x) => x.toLowerCase()),
      subs: strings(al.subs, 1000, (x) => /^[\w-]{6,64}$/.test(x)),
    },
    ai: {
      enabled: bool(ai.enabled, d.ai.enabled),
      modelId: typeof ai.modelId === "string" && /^[\w.:/-]{3,120}$/.test(ai.modelId) ? ai.modelId : d.ai.modelId,
      maxPerDay: Math.round(num(ai.maxPerDay, d.ai.maxPerDay, 0, 10_000)),
      maxDailyUsd: num(ai.maxDailyUsd, d.ai.maxDailyUsd, 0, 100),
      batchSize: Math.round(num(ai.batchSize, d.ai.batchSize, 1, 25)),
      perSubjectCooldownHours: num(ai.perSubjectCooldownHours, d.ai.perSubjectCooldownHours, 1, 24 * 7),
      timeoutMs: Math.round(num(ai.timeoutMs, d.ai.timeoutMs, 1000, 20_000)),
      breakerFailures: Math.round(num(ai.breakerFailures, d.ai.breakerFailures, 1, 20)),
      breakerMinutes: num(ai.breakerMinutes, d.ai.breakerMinutes, 1, 24 * 60),
    },
    alerts: {
      notifyAtSeverity: RISK_SEVERITIES.includes(at.notifyAtSeverity as RiskSeverity) ? (at.notifyAtSeverity as RiskSeverity) : d.alerts.notifyAtSeverity,
      dedupMinutes: num(at.dedupMinutes, d.alerts.dedupMinutes, 1, 24 * 60),
      burstPer10Min: Math.round(num(at.burstPer10Min, d.alerts.burstPer10Min, 5, 1_000_000)),
    },
    retention: {
      eventDays: Math.round(num(re.eventDays, d.retention.eventDays, 7, 400)),
      riskStateDays: Math.round(num(re.riskStateDays, d.retention.riskStateDays, 7, 400)),
    },
    ...(typeof s.updatedAt === "string" ? { updatedAt: s.updatedAt } : {}),
    ...(typeof s.updatedBy === "string" ? { updatedBy: s.updatedBy } : {}),
  };
}
