/**
 * Security and abuse prevention: the server side of the central risk engine (@codaq/core risk.ts).
 *
 *   signal(kind, subject)  → event log (TTL) + decaying risk score per subject
 *                          → decide() → proportionate response (monitor / throttle / restrict)
 *                          → alert staff (deduplicated) / queue an optional AI analysis
 *
 * Every function here is best-effort for the CALLER: a DynamoDB hiccup while recording a signal
 * never fails the customer's request (it is logged). Enforcement that protects money (spend
 * ceilings, payment checks) lives in its own atomic writes (ledger.ts), not here.
 *
 * Subjects: "user:<sub>", "ip:<ip>", "net:<cidr>" (IPv4 /24, IPv6 /64).
 */
import { GetCommand, PutCommand, QueryCommand, UpdateCommand, DeleteCommand } from "@aws-sdk/lib-dynamodb";
import {
  applySignal,
  decide,
  EMPTY_RISK,
  ipAllowed,
  keys,
  normalizeSecurityPolicy,
  RISK_SEVERITIES,
  SIGNAL_KINDS,
  subnetOf,
  currentScore,
  type AiAssessment,
  type Decision,
  type Outcome,
  type RestrictionLevel,
  type RiskAction,
  type RiskSeverity,
  type RiskState,
  type SecurityPolicy,
  type SignalKind,
} from "@codaq/core";
import { audit, fraudAlert } from "./audit.js";
import { ddb, isConditionalFailure, newId, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";
import { notifyStaff } from "./notify.js";
import { hit, MINUTE } from "./rate.js";
import { sharded } from "./shards.js";

// ───────────────────────── Policy ─────────────────────────

export const SECURITY_CONFIG_KEY = { PK: "CONFIG", SK: "SECURITY" } as const;
const CACHE_MS = 15_000;
let cached: { at: number; value: SecurityPolicy } | null = null;

/**
 * Mode used until staff save a policy, and when it can't be read: per stage (infra sets
 * SECURITY_DEFAULT_MODE; production starts in "monitor"), so a fresh deploy or a read failure
 * never starts enforcing new rules nobody has reviewed yet. Money limits (ledger) don't depend on it.
 */
function stageDefaults(): SecurityPolicy {
  const d = normalizeSecurityPolicy(null);
  return { ...d, mode: process.env.SECURITY_DEFAULT_MODE === "enforce" ? "enforce" : "monitor" };
}

/** Current policy (15 s cache). Read errors fall back to the last known value or the stage defaults. */
export async function securityPolicy(): Promise<SecurityPolicy> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  try {
    const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: SECURITY_CONFIG_KEY }));
    cached = { at: Date.now(), value: res.Item ? normalizeSecurityPolicy(res.Item) : stageDefaults() };
  } catch (e) {
    console.warn("security policy unavailable, using last known/stage defaults", e);
    cached = { at: Date.now(), value: cached?.value ?? stageDefaults() };
  }
  return cached.value;
}

export async function saveSecurityPolicy(next: unknown, by: string): Promise<SecurityPolicy> {
  const value = normalizeSecurityPolicy({ ...(next as object), updatedAt: nowIso(), updatedBy: by });
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...SECURITY_CONFIG_KEY, type: "CONFIG", ...value } }));
  cached = { at: Date.now(), value };
  return value;
}

/** For tests. */
export function resetSecurityCache() {
  cached = null;
}

// ───────────────────────── Subjects ─────────────────────────

export const userSubject = (sub: string) => `user:${sub}`;
export const ipSubject = (ip: string) => `ip:${ip}`;
export const netSubject = (ip: string) => `net:${subnetOf(ip)}`;

export function isAllowlisted(policy: SecurityPolicy, s: { sub?: string; ip?: string; email?: string }): boolean {
  if (s.sub && policy.allowlist.subs.includes(s.sub)) return true;
  if (s.ip && ipAllowed(s.ip, policy.allowlist.ips)) return true;
  const domain = s.email?.split("@")[1]?.toLowerCase();
  return Boolean(domain && policy.allowlist.emailDomains.includes(domain));
}

// ───────────────────────── Risk state ─────────────────────────

interface StoredRisk extends RiskState {
  subject: string;
  ai?: AiAssessment;
  aiAt?: string;
}

export async function getRisk(subject: string, consistent = false): Promise<StoredRisk> {
  const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.riskState(subject), ConsistentRead: consistent }));
  const i = res.Item as StoredRisk | undefined;
  return i ? { ...EMPTY_RISK, ...i, subject } : { ...EMPTY_RISK, subject };
}

/** Optimistic-concurrency update of a subject's risk state (retries with jitter; concurrent signals all count). */
export async function bumpRisk(subject: string, kind: SignalKind, policy: SecurityPolicy, opts: { note?: string; times?: number } = {}): Promise<StoredRisk> {
  for (let attempt = 0; ; attempt++) {
    const cur = await getRisk(subject, true);
    const next = applySignal(cur, kind, policy, opts);
    const elevated = next.score >= policy.thresholds.monitor;
    try {
      await ddb.send(
        new PutCommand({
          TableName: env.tableName,
          Item: {
            ...keys.riskState(subject),
            type: "RISK",
            ...cur,
            ...next,
            subject,
            ...(elevated ? { GSI2PK: sharded("RISK", subject), GSI2SK: next.updatedAt } : {}),
            ttl: ttlIn(policy.retention.riskStateDays * 86400),
          },
          ConditionExpression: cur.version ? "version = :v" : "attribute_not_exists(PK)",
          ...(cur.version ? { ExpressionAttributeValues: { ":v": cur.version } } : {}),
        }),
      );
      return { ...cur, ...next, subject };
    } catch (e) {
      if (!isConditionalFailure(e) || attempt >= 7) throw e;
      await new Promise((r) => setTimeout(r, 10 + Math.random() * 40 * (attempt + 1)));
    }
  }
}

/** Stores a validated AI assessment on the subject (used by decide() for the next decisions). */
export async function storeAiAssessment(subject: string, ai: AiAssessment): Promise<void> {
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.riskState(subject),
      UpdateExpression: "SET #ai = :ai, aiAt = :at",
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeNames: { "#ai": "ai" },
      ExpressionAttributeValues: { ":ai": ai, ":at": ai.at },
    }),
  ).catch((e) => console.warn("storeAiAssessment failed", e));
}

/** Staff "clear score": resets the state (kept in the audit log). */
export async function clearRisk(subject: string): Promise<void> {
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: keys.riskState(subject) }));
}

// ───────────────────────── Events ─────────────────────────

export interface SignalInput {
  kind: SignalKind;
  sub?: string;
  ip?: string;
  email?: string;
  /** Short evidence line (no secrets, no prompt text beyond 200 chars). */
  note?: string;
  details?: Record<string, unknown>;
  times?: number;
  /** What the subject was doing (for the decision). Default "api". */
  action?: RiskAction;
  /** Deterministic floor from the calling rule (e.g. block_action when a limit was hit). */
  floor?: Outcome;
  /** Don't apply automated account-level responses (just record + score). */
  recordOnly?: boolean;
}

async function writeEvent(s: SignalInput, policy: SecurityPolicy, decision: Decision | null, allowlisted: boolean) {
  const iso = nowIso();
  const subject = s.sub ? userSubject(s.sub) : s.ip ? ipSubject(s.ip) : "platform";
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: {
        ...keys.securityEvent(iso, newId()),
        type: "SECURITY_EVENT",
        GSI1PK: `SUBJ#${subject}`,
        GSI1SK: `SEC#${iso}`,
        kind: s.kind,
        label: SIGNAL_KINDS[s.kind],
        subject,
        ...(s.sub ? { sub: s.sub } : {}),
        ...(s.ip ? { ip: s.ip } : {}),
        ...(s.note ? { note: s.note.slice(0, 200) } : {}),
        ...(s.details ? { details: s.details } : {}),
        ...(decision ? { outcome: decision.outcome, score: Math.round(decision.score), severity: decision.severity, ...(decision.shadowOutcome ? { shadowOutcome: decision.shadowOutcome } : {}) } : {}),
        allowlisted,
        createdAt: iso,
        ttl: ttlIn(policy.retention.eventDays * 86400),
      },
    }),
  );
}

/** One structured log line per security event (CloudWatch metric filter → alarm). */
function logEvent(s: SignalInput, d: Decision | null) {
  console.log(JSON.stringify({ SECURITY_EVENT: s.kind, sub: s.sub, ip: s.ip, outcome: d?.outcome, severity: d?.severity ?? "info", score: d ? Math.round(d.score) : undefined, shadow: d?.shadowOutcome }));
}

/**
 * Records one signal, updates risk and applies the proportionate automated response.
 * Never throws (security bookkeeping must not break the customer's request).
 */
export async function signal(s: SignalInput): Promise<Decision | null> {
  try {
    const policy = await securityPolicy();
    const allowlisted = isAllowlisted(policy, s);
    const tasks: Promise<StoredRisk>[] = [];
    if (s.sub) tasks.push(bumpRisk(userSubject(s.sub), s.kind, policy, { note: s.note, times: s.times }));
    // IP signals only for unauthenticated activity (sign-up) and never for allowlisted networks.
    if (s.ip && !s.sub && !allowlisted) tasks.push(bumpRisk(ipSubject(s.ip), s.kind, policy, { note: s.note, times: s.times }));
    const [primary] = await Promise.all(tasks);
    let decision: Decision | null = null;
    if (primary) {
      decision = decide({ action: s.action ?? "api", state: primary, policy, allowlisted, floor: s.floor, ai: freshAi(primary, policy) });
      if (s.sub && !s.recordOnly) await respond(s.sub, decision, policy, s.kind);
      if (decision.wantsAiReview && policy.ai.enabled) await enqueueAiReview(primary.subject, s.kind);
    }
    await writeEvent(s, policy, decision, allowlisted);
    logEvent(s, decision);
    await burstCheck(policy);
    return decision;
  } catch (e) {
    console.warn("security signal failed", { kind: s.kind, e });
    return null;
  }
}

function freshAi(r: StoredRisk, policy: SecurityPolicy): AiAssessment | null {
  if (!r.ai || !r.aiAt) return null;
  return Date.now() - Date.parse(r.aiAt) < policy.ai.perSubjectCooldownHours * 3_600_000 * 4 ? r.ai : null;
}

/**
 * Decision for an action WITHOUT recording a signal (e.g. "should this sign-up be challenged?").
 * Looks at the user, the IP and its network; the riskiest wins.
 */
export async function evaluate(input: { action: RiskAction; sub?: string; ip?: string; email?: string; floor?: Outcome; floorReason?: string }): Promise<Decision> {
  const policy = await securityPolicy();
  const subjects = [input.sub && userSubject(input.sub), input.ip && ipSubject(input.ip), input.ip && netSubject(input.ip)].filter(Boolean) as string[];
  let states: StoredRisk[] = [];
  try {
    states = await Promise.all(subjects.map((s) => getRisk(s)));
  } catch (e) {
    console.warn("risk read failed; deciding on rules only", e);
  }
  const worst = states.sort((a, b) => currentScore(b, policy) - currentScore(a, policy))[0] ?? { ...EMPTY_RISK, subject: "none" };
  return decide({ action: input.action, state: worst, policy, allowlisted: isAllowlisted(policy, input), floor: input.floor, floorReason: input.floorReason, ai: freshAi(worst, policy) });
}

// ───────────────────────── Responses ─────────────────────────

async function respond(sub: string, d: Decision, policy: SecurityPolicy, kind: SignalKind) {
  if (d.outcome === "restrict") {
    await restrictAccount(sub, { level: "restricted", hours: policy.autoRestrictHours, reason: `Automatic: ${d.reasons[0] ?? kind}`, by: "SecurityEngine", auto: true });
  } else if (d.outcome === "throttle") {
    await restrictAccount(sub, { level: "throttled", hours: policy.throttleMinutes / 60, reason: `Automatic: ${SIGNAL_KINDS[kind]}`, by: "SecurityEngine", auto: true });
  }
  if (d.needsReview) {
    await securityAlert({
      kind: d.outcome === "restrict" ? "account_restricted" : "review_needed",
      severity: d.severity === "info" || d.severity === "low" ? "medium" : d.severity,
      subject: userSubject(sub),
      summary: `${d.outcome === "restrict" ? "Account automatically restricted (temporary)" : "Account needs a security review"}: ${d.reasons.join("; ")}`.slice(0, 600),
      sub,
      review: true,
    });
  }
}

export interface Restriction {
  level: RestrictionLevel;
  until: string;
  reason: string;
  by: string;
  auto: boolean;
  createdAt: string;
  appeal?: { message: string; at: string };
}

/**
 * Applies a temporary restriction. Never downgrades: an automatic throttle doesn't replace an
 * active restriction, and automatic actions never replace a staff decision.
 */
export async function restrictAccount(sub: string, r: { level: RestrictionLevel; hours: number; reason: string; by: string; auto: boolean }): Promise<boolean> {
  const now = nowIso();
  const until = new Date(Date.now() + r.hours * 3_600_000).toISOString();
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: keys.user(sub),
        UpdateExpression: "SET restrictionLevel = :l, restrictedUntil = :u, restrictionReason = :r, restrictionAuto = :a, updatedAt = :now",
        // Staff decisions always apply. Automatic ones apply when nothing is in force, or to
        // escalate an automatic throttle (never over a staff decision, never a downgrade).
        ConditionExpression: r.auto
          ? `attribute_exists(PK) AND (attribute_not_exists(restrictedUntil) OR restrictedUntil < :now OR (restrictionAuto = :true AND ${r.level === "restricted" ? "restrictionLevel <> :x" : "restrictionLevel = :throttled"}))`
          : "attribute_exists(PK)",
        ExpressionAttributeValues: {
          ":l": r.level,
          ":u": until,
          ":r": r.reason.slice(0, 300),
          ":a": r.auto,
          ":now": now,
          ...(r.auto ? { ":true": true, ...(r.level === "restricted" ? { ":x": "__none__" } : { ":throttled": "throttled" }) } : {}),
        },
      }),
    );
  } catch (e) {
    if (isConditionalFailure(e)) return false; // already at least as restricted, or a staff decision is in force
    throw e;
  }
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: { ...keys.restriction(sub), type: "RESTRICTION", GSI1PK: "RESTRICTED", GSI1SK: now, sub, level: r.level, until, reason: r.reason.slice(0, 300), by: r.by, auto: r.auto, createdAt: now, ttl: Math.floor(Date.parse(until) / 1000) + 30 * 86400 },
    }),
  );
  await audit({ actor: r.by, action: r.level === "restricted" ? "ACCOUNT_RESTRICTED" : "ACCOUNT_THROTTLED", target: sub, details: { until, reason: r.reason, auto: r.auto } });
  return true;
}

export async function liftRestriction(sub: string, by: string, reason: string): Promise<void> {
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.user(sub),
      UpdateExpression: "REMOVE restrictionLevel, restrictedUntil, restrictionReason, restrictionAuto SET updatedAt = :now",
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeValues: { ":now": nowIso() },
    }),
  );
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: keys.restriction(sub) }));
  // Staff decided the account is fine: start its score again, or the next weak signal would
  // restrict it straight back (the events stay in the audit log and the event history).
  await clearRisk(userSubject(sub));
  await audit({ actor: by, action: "ACCOUNT_RESTRICTION_LIFTED", target: sub, details: { reason, scoreCleared: true } });
}

export async function getRestriction(sub: string): Promise<Restriction | null> {
  const i = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.restriction(sub) }))).Item;
  if (!i || Date.parse(String(i.until)) <= Date.now()) return null;
  return { level: i.level, until: i.until, reason: i.reason, by: i.by, auto: Boolean(i.auto), createdAt: i.createdAt, ...(i.appeal ? { appeal: i.appeal } : {}) };
}

/** Customer appeal: stored on the restriction and opened as a review case for staff. */
export async function appeal(sub: string, message: string): Promise<void> {
  const at = nowIso();
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: keys.restriction(sub),
        UpdateExpression: "SET appeal = :a",
        ConditionExpression: "attribute_exists(PK)",
        ExpressionAttributeValues: { ":a": { message: message.slice(0, 2000), at } },
      }),
    );
  } catch (e) {
    if (isConditionalFailure(e)) {
      const { HttpError } = await import("./http.js");
      throw new HttpError(404, "NO_RESTRICTION", "There's no restriction on your account to appeal.");
    }
    throw e;
  }
  await fraudAlert({ sub, kind: "SECURITY_APPEAL", details: { message: message.slice(0, 2000) } });
  await securityAlert({ kind: "appeal", severity: "medium", subject: userSubject(sub), summary: "A customer appealed an account restriction", sub, force: true });
}

// ───────────────────────── Alerts ─────────────────────────

const sevRank = (s: RiskSeverity) => RISK_SEVERITIES.indexOf(s);

/**
 * Staff alert, deduplicated per (kind, subject) for `alerts.dedupMinutes`. `review` also opens a
 * case in the console's review queue (Fraud & abuse).
 */
export async function securityAlert(a: { kind: string; severity: RiskSeverity; subject: string; summary: string; sub?: string; ip?: string; review?: boolean; force?: boolean; details?: Record<string, unknown> }): Promise<boolean> {
  const policy = await securityPolicy();
  const windowMs = policy.alerts.dedupMinutes * MINUTE;
  const bucket = Math.floor(Date.now() / windowMs);
  try {
    await ddb.send(
      new PutCommand({
        TableName: env.tableName,
        Item: { PK: `SECALERT#${a.kind}#${a.subject}`, SK: String(bucket), type: "SECURITY_ALERT_DEDUP", ttl: ttlIn(Math.ceil(windowMs / 1000) + 300) },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );
  } catch (e) {
    if (isConditionalFailure(e)) return false;
    console.warn("alert dedup failed", e);
  }
  console.log(JSON.stringify({ SECURITY_ALERT: a.kind, severity: a.severity, subject: a.subject, summary: a.summary }));
  if (sevRank(a.severity) >= sevRank("high")) {
    // CloudWatch Embedded Metric (alarm "SecurityHighAlerts"): no metric filter needed.
    console.log(JSON.stringify({ _aws: { Timestamp: Date.now(), CloudWatchMetrics: [{ Namespace: `Codaq/${env.stage}`, Dimensions: [[]], Metrics: [{ Name: "SecurityAlertsHigh", Unit: "Count" }] }] }, SecurityAlertsHigh: 1, kind: a.kind }));
  }
  if (a.review) await fraudAlert({ sub: a.sub, ip: a.ip, kind: "SECURITY_REVIEW", details: { alert: a.kind, severity: a.severity, summary: a.summary, ...(a.details ?? {}) } }).catch((e) => console.warn("review case failed", e));
  if (a.force || sevRank(a.severity) >= sevRank(policy.alerts.notifyAtSeverity)) {
    // ASCII only: SNS rejects some non-ASCII characters in email subjects.
    await notifyStaff(`[Codaq security - ${a.severity}] ${a.kind.replace(/_/g, " ")}`, `${a.summary}\n\nSubject: ${a.subject}\nStage: ${process.env.STAGE ?? "?"}\nReview: Console → Security.`);
  }
  return true;
}

/** Many security events platform-wide in 10 minutes → one "widespread abuse" alert. */
async function burstCheck(policy: SecurityPolicy) {
  const n = await hit("SEC_BURST", "all", 10 * MINUTE);
  if (n === policy.alerts.burstPer10Min) {
    await securityAlert({ kind: "event_burst", severity: "high", subject: "platform", summary: `${n} security events in 10 minutes across the platform. Possible coordinated abuse: check Console → Security.` });
  }
}

// ───────────────────────── AI review queue ─────────────────────────

export async function enqueueAiReview(subject: string, reason: string): Promise<void> {
  await ddb
    .send(
      new PutCommand({
        TableName: env.tableName,
        Item: { ...keys.aiReviewQueue(subject), type: "SECQ", subject, reason, queuedAt: nowIso(), ttl: ttlIn(86400) },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    )
    .catch((e) => {
      if (!isConditionalFailure(e)) console.warn("enqueueAiReview failed", e);
    });
}

export async function listAiQueue(limit: number): Promise<{ subject: string; reason: string }[]> {
  const res = await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": "SECQ" }, Limit: limit }));
  return (res.Items ?? []).map((i) => ({ subject: String(i.subject), reason: String(i.reason ?? "") }));
}

export async function dequeueAiReview(subject: string): Promise<void> {
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: keys.aiReviewQueue(subject) }));
}

/** Recent security events for one subject (newest first). */
export async function subjectEvents(subject: string, limit = 50): Promise<Record<string, unknown>[]> {
  const res = await ddb.send(
    new QueryCommand({ TableName: env.tableName, IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :p)", ExpressionAttributeValues: { ":pk": `SUBJ#${subject}`, ":p": "SEC#" }, ScanIndexForward: false, Limit: limit }),
  );
  return res.Items ?? [];
}

// ───────────────────────── Publishing gate ─────────────────────────

/**
 * Refuses to publish / deploy an app whose code contains a clearly malicious payload (miner,
 * credential exfiltration, reverse shell, hidden eval). Blocks the action only; the account is
 * scored like any other signal and staff get a review case.
 */
export async function assertNoMaliciousCode(sub: string, projectId: string, files: Record<string, string>, action: "publish" | "deploy"): Promise<void> {
  const { scanMaliciousCode } = await import("@codaq/core");
  const all = scanMaliciousCode(Object.entries(files).map(([path, content]) => ({ path, content })));
  // Review-only patterns (keystroke handlers that also call fetch: autosave, shortcuts) are
  // recorded for staff and never block.
  const review = all.filter((f) => f.reviewOnly);
  if (review.length) void signal({ kind: "acceptable_use_review", sub, note: review.map((f) => `${f.rule}@${f.file}:${f.line}`).join(", ").slice(0, 200), details: { projectId, action }, action, recordOnly: true });
  const findings = all.filter((f) => !f.reviewOnly);
  if (!findings.length) return;
  await signal({ kind: "malicious_code", sub, note: findings.map((f) => `${f.rule}@${f.file}:${f.line}`).join(", ").slice(0, 200), details: { projectId, action, findings: findings.slice(0, 5) }, action, floor: "block_action" });
  const { HttpError } = await import("./http.js");
  const first = findings[0]!;
  throw new HttpError(
    422,
    "UNSAFE_CODE",
    `This app wasn't ${action === "publish" ? "published" : "deployed"} because ${first.file} (line ${first.line}) contains code that could harm visitors: ${first.message.toLowerCase()}. Remove it and try again, or contact support if this is a mistake.`,
    { findings: findings.map((f) => ({ file: f.file, line: f.line, rule: f.rule, message: f.message })) },
  );
}
