/**
 * Console → Security: risk overview, events, account cases, restrictions, notes and the policy.
 * Every change needs a written reason and is audited. Reads need fraud:read; lifting / throttling
 * and notes need fraud:write (support handles appeals); restricting an account, clearing a score,
 * on-demand AI analysis and policy changes need security:write.
 */
import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { currentScore, keys, normalizeSecurityPolicy, SIGNAL_KINDS, subnetOf } from "@codaq/core";
import { z } from "zod";
import { ddb, newId, nowIso, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/http.js";
import { aiGate, analyseSubject, applyAssessment } from "../lib/security-ai.js";
import { clearRisk, getRestriction, getRisk, liftRestriction, restrictAccount, saveSecurityPolicy, securityPolicy, subjectEvents } from "../lib/security.js";
import { Reason, staffAudit } from "./common.js";
import { requirePermission, type Staff } from "./rbac.js";

const SUBJECT = /^(user:[\w-]{6,64}|ip:[0-9a-fA-F:.]{3,45}|net:[0-9a-fA-F:.]{3,45}\/\d{1,3})$/;
export function parseSubject(raw: string): string {
  const s = decodeURIComponent(raw ?? "");
  if (!SUBJECT.test(s)) throw new HttpError(400, "INVALID_SUBJECT", "Expected user:<sub>, ip:<address> or net:<cidr>.");
  return s;
}

const query = async (input: Omit<ConstructorParameters<typeof QueryCommand>[0], "TableName">) => (await ddb.send(new QueryCommand({ TableName: env.tableName, ...input }))).Items ?? [];

export async function securityOverview() {
  const policy = await securityPolicy();
  const day = nowIso().slice(0, 10);
  const [risky, restricted, events, usage, breaker, gate] = await Promise.all([
    query({ IndexName: "GSI2", KeyConditionExpression: "GSI2PK = :pk", ExpressionAttributeValues: { ":pk": "RISK" }, ScanIndexForward: false, Limit: 100 }),
    query({ IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :pk", ExpressionAttributeValues: { ":pk": "RESTRICTED" }, ScanIndexForward: false, Limit: 100 }),
    query({ KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `SECEVT#${day}` }, ScanIndexForward: false, Limit: 300 }),
    ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: "SECAI", SK: `USAGE#${day}` } })).then((r) => r.Item ?? {}),
    ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: "SECAI", SK: "BREAKER" } })).then((r) => r.Item ?? {}),
    aiGate(policy).catch(() => ({ ok: false, reason: "unavailable" })),
  ]);
  const now = Date.now();
  const byKind: Record<string, number> = {};
  for (const e of events) byKind[String(e.kind)] = (byKind[String(e.kind)] ?? 0) + 1;
  return {
    mode: policy.mode,
    emergencyStop: policy.emergencyStop,
    pauseFreeAi: policy.pauseFreeAi,
    today: { events: events.length, byKind, challenged: events.filter((e) => e.outcome === "challenge").length, throttled: events.filter((e) => e.outcome === "throttle").length, restricted: events.filter((e) => e.outcome === "restrict").length, shadow: events.filter((e) => e.shadowOutcome).length },
    riskySubjects: risky
      .map((r) => ({ subject: String(r.subject), score: Math.round(currentScore(r as never, policy, now)), kinds: r.kinds, updatedAt: r.updatedAt, ai: r.ai ? { riskLevel: r.ai.riskLevel, confidence: r.ai.confidence, summary: r.ai.summary, recommendedAction: r.ai.recommendedAction, at: r.ai.at } : null }))
      .filter((r) => r.score >= policy.thresholds.monitor)
      .sort((a, b) => b.score - a.score)
      .slice(0, 50),
    restrictions: restricted.filter((r) => Date.parse(String(r.until)) > now).map((r) => ({ sub: r.sub, level: r.level, until: r.until, reason: r.reason, by: r.by, auto: r.auto, createdAt: r.createdAt, appeal: r.appeal ?? null })),
    recentEvents: events.slice(0, 100).map(eventView),
    ai: { enabled: policy.ai.enabled, model: policy.ai.modelId, available: gate.ok, unavailableReason: gate.ok ? null : gate.reason, today: { analyses: Number(usage.count ?? 0), usd: Number(usage.usdMicro ?? 0) / 1e6, maxPerDay: policy.ai.maxPerDay, maxDailyUsd: policy.ai.maxDailyUsd }, breakerOpenUntil: breaker.openUntil ?? null },
    signals: SIGNAL_KINDS,
  };
}

const eventView = (e: Record<string, unknown>) => ({ at: e.createdAt, kind: e.kind, label: e.label, subject: e.subject, sub: e.sub, ip: e.ip, note: e.note, outcome: e.outcome, shadowOutcome: e.shadowOutcome, score: e.score, severity: e.severity, details: e.details, allowlisted: e.allowlisted });

export async function securityEvents(day: string | undefined, cursor?: string) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(day ?? "") ? day! : nowIso().slice(0, 10);
  const res = await ddb.send(
    new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `SECEVT#${d}` }, ScanIndexForward: false, Limit: 200, ...(cursor ? { ExclusiveStartKey: JSON.parse(Buffer.from(cursor, "base64url").toString()) } : {}) }),
  );
  return { day: d, events: (res.Items ?? []).map(eventView), cursor: res.LastEvaluatedKey ? Buffer.from(JSON.stringify(res.LastEvaluatedKey)).toString("base64url") : null };
}

export async function subjectDetail(subject: string) {
  const policy = await securityPolicy();
  const [risk, events] = await Promise.all([getRisk(subject), subjectEvents(subject, 100)]);
  const sub = subject.startsWith("user:") ? subject.slice(5) : null;
  const [restriction, notes, profile] = sub
    ? await Promise.all([
        getRestriction(sub),
        query({ KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)", ExpressionAttributeValues: { ":pk": `USER#${sub}`, ":p": "SECNOTE#" }, ScanIndexForward: false, Limit: 50 }),
        ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.user(sub), ProjectionExpression: "email, #s, #p, createdAt, signupIp, customerId", ExpressionAttributeNames: { "#s": "status", "#p": "plan" } })).then((r) => r.Item ?? null),
      ])
    : [null, [], null];
  const r = risk as typeof risk & { ai?: unknown };
  return {
    subject,
    score: Math.round(currentScore(risk, policy)),
    thresholds: policy.thresholds,
    kinds: risk.kinds,
    recent: risk.recent,
    ai: r.ai ?? null,
    account: profile ? { sub, email: profile.email, status: profile.status, plan: profile.plan, createdAt: profile.createdAt, customerId: profile.customerId, signupNetwork: profile.signupIp ? subnetOf(String(profile.signupIp)) : null } : null,
    restriction,
    notes: (notes as Record<string, unknown>[]).map((n) => ({ at: n.createdAt, by: n.by, note: n.note })),
    events: events.map(eventView),
  };
}

export const RestrictionBody = z.object({
  action: z.enum(["restrict", "throttle", "lift"]),
  hours: z.number().min(1).max(24 * 30).optional(),
  reason: Reason,
});

export async function restrictionDecision(staff: Staff, sub: string, body: z.infer<typeof RestrictionBody>) {
  if (body.action === "restrict") requirePermission(staff, "security:write");
  const before = await getRestriction(sub);
  if (body.action === "lift") await liftRestriction(sub, `staff:${staff.email}`, body.reason);
  else {
    const ok = await restrictAccount(sub, { level: body.action === "restrict" ? "restricted" : "throttled", hours: body.hours ?? (body.action === "restrict" ? 72 : 1), reason: `Staff: ${body.reason}`, by: `staff:${staff.email}`, auto: false });
    if (!ok) throw new HttpError(404, "USER_NOT_FOUND");
  }
  await staffAudit(staff, `SECURITY_${body.action.toUpperCase()}`, sub, { reason: body.reason, hours: body.hours, before });
  return { restriction: await getRestriction(sub) };
}

export const NoteBody = z.object({ note: z.string().trim().min(3).max(2000) });
export async function addSecurityNote(staff: Staff, sub: string, note: string) {
  const iso = nowIso();
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...keys.securityNote(sub, iso, newId()), type: "SECNOTE", by: staff.email, note, createdAt: iso, ttl: ttlIn(400 * 86400) } }));
  await staffAudit(staff, "SECURITY_NOTE", sub, { note: note.slice(0, 200) });
  return { ok: true };
}

export async function clearSubjectScore(staff: Staff, subject: string, reason: string) {
  const before = await getRisk(subject);
  await clearRisk(subject);
  await staffAudit(staff, "SECURITY_CLEAR_SCORE", subject, { reason, scoreBefore: before.score, kinds: before.kinds });
  return { ok: true };
}

export async function analyseNow(staff: Staff, subject: string, reason: string) {
  const policy = await securityPolicy();
  // Staff-requested: bypasses the per-subject cooldown by analysing with a 0-hour cooldown copy,
  // but never the daily count / budget / breaker.
  const r = await analyseSubject(subject, { policy: { ...policy, ai: { ...policy.ai, perSubjectCooldownHours: 0 } } });
  if (r.status !== "analysed") throw new HttpError(503, "AI_UNAVAILABLE", `AI analysis is unavailable (${r.reason}). Deterministic protections are unaffected.`);
  const applied = await applyAssessment(subject, r.assessment, policy);
  await staffAudit(staff, "SECURITY_AI_ANALYSE", subject, { reason, riskLevel: r.assessment.riskLevel, recommended: r.assessment.recommendedAction, outcome: applied.outcome });
  return { assessment: r.assessment, ...applied };
}

export async function getPolicy() {
  return { policy: await securityPolicy() };
}

export const PolicyBody = z.object({ policy: z.record(z.string(), z.unknown()), reason: Reason });
export async function updatePolicy(staff: Staff, body: z.infer<typeof PolicyBody>) {
  const before = await securityPolicy();
  const merged = normalizeSecurityPolicy({ ...before, ...body.policy });
  const saved = await saveSecurityPolicy(merged, staff.email);
  const changed = Object.keys(body.policy).filter((k) => JSON.stringify((before as unknown as Record<string, unknown>)[k]) !== JSON.stringify((saved as unknown as Record<string, unknown>)[k]));
  await staffAudit(staff, "SECURITY_POLICY_UPDATE", "CONFIG/SECURITY", { reason: body.reason, changed, before: Object.fromEntries(changed.map((k) => [k, (before as unknown as Record<string, unknown>)[k]])) });
  return { policy: saved, changed };
}
