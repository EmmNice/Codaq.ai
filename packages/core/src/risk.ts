/**
 * The central risk and response engine (pure: no I/O, fully unit-tested).
 *
 *   signals ──► risk state (decaying score per subject) ──► decide() ──► outcome
 *                                                     ▲
 *                     optional AI assessment ─────────┘ (can explain / escalate, never grant)
 *
 * Callers record signals (lib/security.ts on the server) and ask decide() what to do for one
 * action (sign-up, AI task, checkout…). decide() is deterministic; the AI assessment is an
 * optional, bounded input: it may raise an outcome by at most one step and only up to "throttle"
 * or "escalate" (human review) — it can never restrict an account by itself, never lower a
 * deterministic outcome, and never touch billing or permissions.
 */
import { OUTCOMES, type Outcome, type SecurityPolicy, type RiskSeverity, type SignalKind } from "./security-policy.js";

export interface RiskState {
  /** Score at `updatedAt` (decays with the policy half-life). */
  score: number;
  updatedAt: string;
  /** Signal kind → times seen (lifetime of this state record). */
  kinds: Partial<Record<SignalKind, number>>;
  /** Most recent evidence lines (bounded). */
  recent: { kind: SignalKind; at: string; note?: string }[];
  version: number;
}

export const EMPTY_RISK: RiskState = { score: 0, updatedAt: new Date(0).toISOString(), kinds: {}, recent: [], version: 0 };

/** Score now, after exponential decay since the last update. */
export function currentScore(state: RiskState, policy: SecurityPolicy, now = Date.now()): number {
  const elapsedH = Math.max(0, now - Date.parse(state.updatedAt)) / 3_600_000;
  return state.score * Math.pow(0.5, elapsedH / policy.scoreHalfLifeHours);
}

/** Adds one signal (with decay applied first). `times` lets a burst count once per call. */
export function applySignal(state: RiskState, kind: SignalKind, policy: SecurityPolicy, opts: { now?: number; note?: string; times?: number } = {}): RiskState {
  const now = opts.now ?? Date.now();
  const times = Math.max(1, Math.min(10, Math.round(opts.times ?? 1)));
  const score = Math.min(10_000, currentScore(state, policy, now) + policy.signals[kind].weight * times);
  const iso = new Date(now).toISOString();
  return {
    score: Math.round(score * 100) / 100,
    updatedAt: iso,
    kinds: { ...state.kinds, [kind]: (state.kinds[kind] ?? 0) + times },
    recent: [{ kind, at: iso, ...(opts.note ? { note: opts.note.slice(0, 200) } : {}) }, ...state.recent].slice(0, 20),
    version: state.version + 1,
  };
}

export type RiskAction = "signup" | "login" | "ai_task" | "runner" | "publish" | "deploy" | "checkout" | "import" | "api";

/** What the AI analysis may contribute (validated in lib/security-ai.ts before it gets here). */
export interface AiAssessment {
  riskLevel: "low" | "medium" | "high" | "critical";
  confidence: number;
  categories: string[];
  summary: string;
  recommendedAction: "none" | "monitor" | "challenge" | "throttle" | "review" | "restrict";
  model: string;
  at: string;
}

export interface Decision {
  outcome: Outcome;
  /** RiskSeverity for logging / alerting. */
  severity: RiskSeverity;
  score: number;
  reasons: string[];
  /** A human must look (account-level action, or AI says high with weak deterministic evidence). */
  needsReview: boolean;
  /** Worth spending an AI analysis on (ambiguous band, not already decided by hard rules). */
  wantsAiReview: boolean;
  /** "monitor" policy mode: what WOULD have been enforced. */
  shadowOutcome?: Outcome;
}

const rank = (o: Outcome) => OUTCOMES.indexOf(o);
const max = (a: Outcome, b: Outcome) => (rank(a) >= rank(b) ? a : b);

/** Outcomes that are always enforced even in "monitor" mode (they never block a real person). */
const ALWAYS_ENFORCED: Outcome[] = ["allow", "monitor", "challenge"];

export function decide(input: {
  action: RiskAction;
  state: RiskState;
  policy: SecurityPolicy;
  /** Exempt subject (allowlisted): logged, never restricted or challenged. */
  allowlisted?: boolean;
  /** Hard, deterministic outcome from a rule (e.g. limit exceeded) — the floor. */
  floor?: Outcome;
  floorReason?: string;
  ai?: AiAssessment | null;
  now?: number;
}): Decision {
  const { policy, state } = input;
  const t = policy.thresholds;
  const score = currentScore(state, policy, input.now);
  const reasons: string[] = [];
  const kinds = (Object.keys(state.kinds) as SignalKind[]).filter((k) => (state.kinds[k] ?? 0) > 0);
  const strong = kinds.some((k) => policy.signals[k]?.strong);

  // 1. Deterministic score band.
  let outcome: Outcome = "allow";
  if (score >= t.monitor) outcome = "monitor";
  if (score >= t.challenge) outcome = input.action === "signup" || input.action === "login" ? "challenge" : "monitor";
  if (score >= t.throttle) outcome = "throttle";
  // An account-level restriction needs a high score from several independent signals, at least one strong.
  const restrictEligible = score >= t.restrict && kinds.length >= policy.restrictMinSignalKinds && strong;
  if (score >= t.restrict) {
    if (restrictEligible && input.action !== "signup") outcome = "restrict";
    else {
      outcome = max(outcome, "block_action");
      reasons.push("high score but not enough independent evidence for an account restriction");
    }
  }
  if (score >= t.escalate) reasons.push("score above the escalation threshold");
  if (score >= t.monitor) reasons.push(`risk score ${Math.round(score)} from ${kinds.map((k) => `${k}×${state.kinds[k]}`).join(", ") || "no signals"}`);

  // 2. Hard rule floor (e.g. a limit was exceeded): never lowered by anything below.
  if (input.floor) {
    outcome = max(outcome, input.floor);
    if (input.floorReason) reasons.push(input.floorReason);
  }

  // 3. Bounded AI input: may raise by ONE step, capped at throttle; "restrict"/"review" → human review.
  let needsReview = outcome === "restrict" || score >= t.escalate;
  if (input.ai && input.ai.confidence >= 0.6) {
    const ai = input.ai;
    reasons.push(`AI assessment (${ai.model}): ${ai.riskLevel}, ${Math.round(ai.confidence * 100)}% confident — ${ai.summary.slice(0, 160)}`);
    if (ai.riskLevel === "high" || ai.riskLevel === "critical" || ai.recommendedAction === "restrict" || ai.recommendedAction === "review") needsReview = true;
    const want: Outcome = ai.recommendedAction === "throttle" || ai.recommendedAction === "restrict" ? "throttle" : ai.recommendedAction === "challenge" ? "challenge" : ai.recommendedAction === "monitor" ? "monitor" : "allow";
    const oneStep = OUTCOMES[Math.min(rank(outcome) + 1, rank("throttle"))]!;
    if (rank(want) > rank(outcome)) outcome = max(outcome, rank(want) > rank(oneStep) ? oneStep : want);
  }

  // 4. Allowlisted subjects are never challenged or restricted automatically (still recorded).
  if (input.allowlisted && rank(outcome) > rank("monitor") && input.floor !== "block_action" && input.floor !== "throttle") {
    reasons.push(`allowlisted: ${outcome} not applied`);
    outcome = "monitor";
  }

  const severity: RiskSeverity = outcome === "restrict" || score >= t.escalate ? "high" : outcome === "block_action" || outcome === "throttle" ? "medium" : outcome === "challenge" ? "low" : score >= t.monitor ? "low" : "info";
  const wantsAiReview = score >= t.aiReview && score < t.escalate * 2 && !input.ai;

  // 5. Monitor mode: only the harmless outcomes are enforced. Rule floors (a prompt flood's
  //    throttle) are shadowed too, except block_action: that floor refuses one clearly malicious
  //    action (publishing a miner, a reverse shell) and never touches the account.
  if (policy.mode === "monitor" && !ALWAYS_ENFORCED.includes(outcome) && !(outcome === "block_action" && input.floor === "block_action")) {
    return { outcome: input.floor === "block_action" ? "block_action" : "monitor", severity, score, reasons: [...reasons, `monitor mode: would ${outcome}`], needsReview, wantsAiReview, shadowOutcome: outcome };
  }
  return { outcome, severity, score, reasons, needsReview, wantsAiReview };
}

// ───────────────────────── Network helpers ─────────────────────────

/** IPv4 → /24, IPv6 → /64: the "same network" for velocity signals. */
export function subnetOf(ip: string): string {
  if (ip.includes(":")) {
    const parts = expandIpv6(ip);
    return parts ? `${parts.slice(0, 4).join(":")}::/64` : ip;
  }
  const p = ip.split(".");
  return p.length === 4 ? `${p[0]}.${p[1]}.${p[2]}.0/24` : ip;
}

function expandIpv6(ip: string): string[] | null {
  const [head, tail] = ip.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined ? (tail ? tail.split(":") : []) : [];
  if (tail === undefined && h.length !== 8) return null;
  const fill = 8 - h.length - t.length;
  if (fill < 0) return null;
  const all = [...h, ...Array(tail !== undefined ? fill : 0).fill("0"), ...t];
  if (all.length !== 8 || all.some((x) => !/^[0-9a-f]{1,4}$/.test(x))) return null;
  return all.map((x) => x.padStart(4, "0"));
}

const v4 = (ip: string) => {
  const p = ip.split(".").map(Number);
  return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? ((p[0]! << 24) | (p[1]! << 16) | (p[2]! << 8) | p[3]!) >>> 0 : null;
};

/** True when `ip` is in any allowlisted IP or CIDR (IPv4 and IPv6). */
export function ipAllowed(ip: string, list: string[]): boolean {
  for (const entry of list) {
    const [base, bitsRaw] = entry.split("/");
    if (!base) continue;
    if (!ip.includes(":") && !base.includes(":")) {
      const a = v4(ip);
      const b = v4(base);
      const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
      if (a === null || b === null) continue;
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      if ((a & mask) === (b & mask)) return true;
    } else if (ip.includes(":") && base.includes(":")) {
      const a = expandIpv6(ip);
      const b = expandIpv6(base);
      if (!a || !b) continue;
      const bits = bitsRaw === undefined ? 128 : Number(bitsRaw);
      const bin = (x: string[]) => x.map((h) => parseInt(h, 16).toString(2).padStart(16, "0")).join("");
      if (bin(a).slice(0, bits) === bin(b).slice(0, bits)) return true;
    }
  }
  return false;
}

// ───────────────────────── Sign-up signals ─────────────────────────

/** Scripted clients (curl, python-requests, headless browsers…): a weak signal on its own. */
export function automationClient(userAgent: string | undefined): boolean {
  if (!userAgent || userAgent.length < 8) return true;
  return /\b(curl|wget|python-requests|python-urllib|aiohttp|httpx|go-http-client|okhttp\/[0-3]\.|java\/|libwww|scrapy|headlesschrome|phantomjs|puppeteer|playwright|selenium|node-fetch|axios\/|postmanruntime|insomnia)\b/i.test(userAgent);
}

/**
 * Account-farming shape: the same base with a counter (bob1, bob2, bob123…) or long random
 * strings, compared with recent sign-up local parts from the same network. Pure heuristic: it
 * only adds a weak signal, it never blocks by itself.
 */
export function farmedEmailPattern(localPart: string, recentLocalParts: string[]): boolean {
  const base = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
  const b = base(localPart);
  if (b.length < 3) return false;
  const similar = recentLocalParts.filter((r) => r !== localPart && base(r) === b).length;
  return similar >= 2;
}
