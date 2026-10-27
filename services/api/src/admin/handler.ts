// Server only: model endpoints and real prices (never shipped to clients).
import "@codaq/core/endpoints";
/**
 * Codaq Admin API (v1): the only interface the staff console uses.
 *
 * Runs as its own API Gateway with its own JWT authorizer bound to the STAFF user pool, so the
 * console can be hosted anywhere (another cloud, an internal network) and talk to the platform
 * over HTTPS. Staff and customer accounts live in separate user pools: the same email address
 * on both is two unrelated accounts.
 *
 * Every route declares the minimum role it needs. Every change requires a written reason and
 * is written to the audit log (see common.staffAudit).
 */
import { referralReviewQueue, staffReferralAction, staffReferralsFor } from "../lib/referrals.js";
import { z } from "zod";
import { HOUR, MINUTE, hit } from "../lib/rate.js";
import { handler, HttpError, json, parseBody, type AuthedEvent } from "../lib/http.js";
import { Reason, staffAudit } from "./common.js";
import { isInvestigationJob, runInvestigation, startInvestigation } from "./support-agent.js";
import { CampaignBody, PreviewBody, StaffOutreachBody, TemplateBody, TemplateDeleteBody, TestBody, campaignDetail, campaignInChannel, cancelCampaign, deleteTemplate, forChannel, outreachHome, outreachStaff, previewOutreach, retryCampaign, saveTemplate, setStaffOutreach, startCampaign, testOutreach } from "./outreach.js";
import { RunRegressionBody, StopRegressionBody, startRegression, stopRegression } from "./regression.js";
import { aiOperations, evalRuns, generationDetail, listGenerations, listRuns, overview, recentLogs, runLogs, stopRun } from "./operations.js";
import {
  auditLog,
  billing,
  BlockIpBody,
  blockIpByStaff,
  listDeployments,
  listFraud,
  listProjects,
  listPublished,
  projectDetail,
  resolveFraud,
  security,
  settings,
  updateCaps,
  CapsBody,
  SettingsBody,
  unblockIpByStaff,
  unpublish,
  updateSettings,
} from "./platform.js";
import { connectBachs, PaymentKeysBody } from "./payment-keys.js";
import { decide as decideAmbassador, DecisionBody as AmbassadorDecisionBody, listApplications } from "../lib/ambassadors.js";
import { requirePermission, staffFrom, type Staff } from "./rbac.js";
import { addSecurityNote, analyseNow, clearSubjectScore, getPolicy, NoteBody, parseSubject, PolicyBody, RestrictionBody, restrictionDecision, securityEvents, securityOverview, subjectDetail, updatePolicy } from "./security.js";
import type { Permission } from "@codaq/core";
import { ADMIN_ROUTES as ADMIN_ROUTE_LIST, type ADMIN_ROUTES } from "./routes.js";
import { changeStaffRole, inviteAdmin, InviteBody, listStaffAndInvites, revokeAdmin, RoleChangeBody, StaffActionBody } from "./staff-mgmt.js";
import { assertSessionActive } from "./session.js";
import { DepartmentsBody, getStaffProfile, ProfileBody, setDepartments, updateMyProfile } from "./staff-profile.js";
import { setAuditStaff } from "../lib/audit.js";
import { assignees, inbox as supportInbox, StaffReplyBody, staffReply, ticketDetail, transferTicket, TransferBody, TicketUpdateBody, updateTicket } from "./support.js";
import { listUsers, userAction, UserActionBody, userDetail } from "./users.js";
import { PlanModelsBody, planModelsOverview, updatePlanModels } from "./plans.js";
import { SubscriptionActionBody, subscriptionAction, subscriptionsList } from "./subscriptions.js";
import { addCaseNote, caseDetail, CaseNoteBody, CaseUpdateBody, createCase, CreateCaseBody, listCases, updateCase } from "./cases.js";
import { aiUsage } from "./ai-usage.js";
import { ArticleBody, createArticle, knowledgeOverview, removeArticle, TestQuestionBody, testQuestion, updateArticle } from "./knowledge.js";
import {
  approveCreditRequest,
  createCreditRequest,
  CreateCreditRequestBody,
  DecisionBody,
  getCreditRequest,
  listCreditRequests,
  rejectCreditRequest,
  revokeCreditAllocation,
} from "./credit-allocation.js";

type KeyOf<R> = R extends readonly [infer M extends string, infer P extends string] ? `${M} ${P}` : never;
type RouteKey = KeyOf<(typeof ADMIN_ROUTES)[number]>;
type Ctx = { staff: Staff; event: AuthedEvent; p: Record<string, string>; q: Record<string, string> };
const ReasonBody = z.object({ reason: Reason });

/**
 * Route → required permission + implementation. `null` means "any authenticated staff member with a
 * role" (e.g. /v1/me). The type forces every declared route to be handled. Authorisation is by
 * PERMISSION, so each role reaches only the features its permissions allow.
 */
const ReferralActionBody = z.object({ action: z.enum(["approve", "reject", "revoke"]), note: z.string().trim().min(3, "A reason is required").max(300), side: z.enum(["referrer", "referee"]).optional() });

const ROUTES: Record<RouteKey, [Permission | Permission[] | null, (c: Ctx) => Promise<unknown>]> = {
  "GET /v1/me": [null, async ({ staff }) => {
    const profile = await getStaffProfile(staff.sub);
    return { staff: { sub: staff.sub, email: staff.email, role: staff.role, roles: staff.roles, permissions: [...staff.perms], name: profile?.fullName ?? "", title: profile?.title ?? "", departments: profile?.departments ?? [], profileComplete: Boolean(profile?.fullName) } };
  }],
  "PUT /v1/me/profile": [null, async ({ staff, event }) => ({ profile: await updateMyProfile(staff, parseBody(event, ProfileBody)) })],
  "GET /v1/overview": ["analytics:read", () => overview()],

  "GET /v1/users": ["users:read", async ({ staff, q }) => maskCustomers(staff, await listUsers(q.q?.trim(), q.status, q.plan, q.cursor))],
  "GET /v1/users/{sub}": ["users:read", async ({ staff, p }) => maskCustomers(staff, await userDetail(p.sub!))],
  "POST /v1/users/{sub}/actions": [
    "users:write",
    async ({ staff, event, p }) => ({ user: await userAction(staff, p.sub!, parseBody(event, UserActionBody), event.headers["idempotency-key"]) }),
  ],

  "GET /v1/users/{sub}/referrals": ["users:read", ({ p }) => staffReferralsFor(p.sub!)],
  "GET /v1/referrals/review": ["fraud:read", () => referralReviewQueue()],
  "POST /v1/referrals/{sub}/actions": [
    "credit:approve",
    async ({ staff, event, p }) => {
      const b = parseBody(event, ReferralActionBody);
      const referral = await staffReferralAction(staff.sub, p.sub!, b.action, b.note, b.side, staff.email);
      await staffAudit(staff, `REFERRAL_${b.action.toUpperCase()}`, p.sub!, { side: b.side ?? "both", reason: b.note });
      return { referral };
    },
  ],

  "GET /v1/ai": ["ai:read", () => aiOperations()],
  "GET /v1/ai/usage": [["ai:read", "billing:read"], ({ q }) => aiUsage(Number(q.days ?? 30))],
  "GET /v1/evals": ["ai:read", () => evalRuns()],
  "POST /v1/evals/run": [["settings:write", "plans:write"], ({ staff, event }) => startRegression(staff, parseBody(event, RunRegressionBody))],
  // Outreach: personal notes from a staff member's own verified address. Email: Codaq's own branded
  // emails (announcements, promotions, important notices). Same delivery; each page sees only its own.
  "GET /v1/outreach": [["outreach:send", "staff:manage"], ({ staff }) => outreachHome(staff, "outreach")],
  "POST /v1/outreach/templates": ["outreach:send", ({ staff, event }) => saveTemplate(staff, forChannel("outreach", staff, parseBody(event, TemplateBody)))],
  "POST /v1/outreach/templates/delete": [["outreach:send", "email:send"], ({ staff, event }) => deleteTemplate(staff, parseBody(event, TemplateDeleteBody))],
  "POST /v1/outreach/preview": [
    "outreach:send",
    async ({ staff, event }) => {
      if ((await hit("OUTREACH_PREVIEW", staff.sub, HOUR)) > 120) throw new HttpError(429, "RATE_LIMITED", "That's a lot of previews this hour. Try again in a few minutes.");
      return previewOutreach(staff, forChannel("outreach", staff, parseBody(event, PreviewBody)));
    },
  ],
  "POST /v1/outreach/test": ["outreach:send", ({ staff, event }) => testOutreach(staff, forChannel("outreach", staff, parseBody(event, TestBody)))],
  "POST /v1/outreach/campaigns": ["outreach:send", ({ staff, event }) => startCampaign(staff, forChannel("outreach", staff, parseBody(event, CampaignBody)))],
  "GET /v1/outreach/campaigns/{id}": ["outreach:send", async ({ q, p }) => (await campaignInChannel("outreach", p.id!), campaignDetail(p.id!, q.status))],
  "POST /v1/outreach/campaigns/{id}/retry": ["outreach:send", async ({ staff, event, p }) => (await campaignInChannel("outreach", p.id!), retryCampaign(staff, p.id!, parseBody(event, ReasonBody).reason))],
  "POST /v1/outreach/campaigns/{id}/cancel": ["outreach:send", async ({ staff, event, p }) => (await campaignInChannel("outreach", p.id!), cancelCampaign(staff, p.id!, parseBody(event, ReasonBody).reason))],
  "GET /v1/email": [["email:send", "staff:manage"], ({ staff }) => outreachHome(staff, "email")],
  "POST /v1/email/templates": ["email:send", ({ staff, event }) => saveTemplate(staff, forChannel("email", staff, parseBody(event, TemplateBody)))],
  "POST /v1/email/preview": [
    "email:send",
    async ({ staff, event }) => {
      if ((await hit("OUTREACH_PREVIEW", staff.sub, HOUR)) > 120) throw new HttpError(429, "RATE_LIMITED", "That's a lot of previews this hour. Try again in a few minutes.");
      return previewOutreach(staff, forChannel("email", staff, parseBody(event, PreviewBody)));
    },
  ],
  "POST /v1/email/test": ["email:send", ({ staff, event }) => testOutreach(staff, forChannel("email", staff, parseBody(event, TestBody)))],
  "POST /v1/email/campaigns": ["email:send", ({ staff, event }) => startCampaign(staff, forChannel("email", staff, parseBody(event, CampaignBody)))],
  "GET /v1/email/campaigns/{id}": ["email:send", async ({ q, p }) => (await campaignInChannel("email", p.id!), campaignDetail(p.id!, q.status))],
  "POST /v1/email/campaigns/{id}/retry": ["email:send", async ({ staff, event, p }) => (await campaignInChannel("email", p.id!), retryCampaign(staff, p.id!, parseBody(event, ReasonBody).reason))],
  "POST /v1/email/campaigns/{id}/cancel": ["email:send", async ({ staff, event, p }) => (await campaignInChannel("email", p.id!), cancelCampaign(staff, p.id!, parseBody(event, ReasonBody).reason))],
  "GET /v1/outreach/staff": ["staff:manage", () => outreachStaff()],
  "POST /v1/outreach/staff/{sub}": ["staff:manage", ({ staff, event, p }) => setStaffOutreach(staff, p.sub!, parseBody(event, StaffOutreachBody))],
  "POST /v1/evals/stop": [["settings:write", "plans:write"], ({ staff, event }) => stopRegression(staff, parseBody(event, StopRegressionBody))],
  "GET /v1/generations": ["ai:read", ({ q }) => listGenerations(q.day, q.cursor)],
  "GET /v1/generations/detail": ["ai:read", ({ q }) => generationDetail(q.key ?? "")],
  "GET /v1/logs": ["logs:read", ({ q }) => recentLogs(q.fn, q.level, Number(q.hours ?? 24))],

  "GET /v1/runs": ["runtime:read", ({ q }) => listRuns(q.scope, q.cursor)],
  "GET /v1/runs/{sub}/{runId}/logs": ["logs:read", ({ p }) => runLogs(p.sub!, p.runId!)],
  "POST /v1/runs/{sub}/{runId}/stop": ["runtime:write", ({ staff, event, p }) => stopRun(staff, p.sub!, p.runId!, parseBody(event, ReasonBody).reason)],

  "GET /v1/projects": ["projects:read", ({ q }) => listProjects(q.cursor)],
  "GET /v1/projects/{sub}/{projectId}": ["projects:read", ({ p }) => projectDetail(p.sub!, p.projectId!)],
  "POST /v1/projects/{sub}/{projectId}/unpublish": ["projects:write", ({ staff, event, p }) => unpublish(staff, p.sub!, p.projectId!, parseBody(event, ReasonBody).reason)],
  "GET /v1/deployments": ["projects:read", ({ q }) => listDeployments(q.cursor)],
  "GET /v1/published": ["projects:read", ({ q }) => listPublished(q.cursor)],

  "GET /v1/billing": ["billing:read", ({ q }) => billing(q.kind, q.cursor)],
  "GET /v1/subscriptions": ["billing:read", ({ q }) => subscriptionsList(q.filter, q.cursor)],
  "POST /v1/subscriptions/{sub}/actions": ["billing:write", ({ staff, event, p }) => subscriptionAction(staff, p.sub!, parseBody(event, SubscriptionActionBody))],

  // Which models each plan includes; changing it emails every customer unless turned off.
  "GET /v1/plans": [["plans:write", "billing:read", "ai:read"], () => planModelsOverview()],
  "PUT /v1/plans/models": ["plans:write", ({ staff, event }) => updatePlanModels(staff, parseBody(event, PlanModelsBody))],

  "GET /v1/fraud": ["fraud:read", ({ q }) => listFraud(q.status ?? "OPEN", q.cursor)],
  "POST /v1/fraud/{alertId}/resolve": [
    "fraud:write",
    async ({ staff, event, p }) => {
      await resolveFraud(staff, decodeURIComponent(p.alertId!), parseBody(event, ReasonBody).reason);
      return { ok: true };
    },
  ],
  "GET /v1/security": ["fraud:read", () => security()],
  "POST /v1/security/block-ip": [
    "security:write",
    async ({ staff, event }) => {
      const { ip, reason } = parseBody(event, BlockIpBody);
      await blockIpByStaff(staff, ip, reason);
      return { ok: true };
    },
  ],
  "GET /v1/security/overview": ["fraud:read", () => securityOverview()],
  "GET /v1/security/events": ["fraud:read", ({ q }) => securityEvents(q.day, q.cursor)],
  "GET /v1/security/subjects/{subject}": ["fraud:read", ({ p }) => subjectDetail(parseSubject(p.subject!))],
  "POST /v1/security/subjects/{subject}/clear": ["security:write", ({ staff, event, p }) => clearSubjectScore(staff, parseSubject(p.subject!), parseBody(event, ReasonBody).reason)],
  "POST /v1/security/subjects/{subject}/analyse": ["security:write", ({ staff, event, p }) => analyseNow(staff, parseSubject(p.subject!), parseBody(event, ReasonBody).reason)],
  "POST /v1/security/accounts/{sub}/restriction": ["fraud:write", ({ staff, event, p }) => restrictionDecision(staff, p.sub!, parseBody(event, RestrictionBody))],
  "POST /v1/security/accounts/{sub}/notes": ["fraud:write", ({ staff, event, p }) => addSecurityNote(staff, p.sub!, parseBody(event, NoteBody).note)],
  "GET /v1/security/policy": ["fraud:read", () => getPolicy()],
  "PUT /v1/security/policy": ["security:write", ({ staff, event }) => updatePolicy(staff, parseBody(event, PolicyBody))],
  "POST /v1/security/unblock-ip": [
    "security:write",
    async ({ staff, event }) => {
      const { ip, reason } = parseBody(event, BlockIpBody);
      await unblockIpByStaff(staff, ip, reason);
      return { ok: true };
    },
  ],

  // Credit allocation — Four-Eyes dual approval. Requesting needs credit:request; approving,
  // rejecting and revoking need credit:approve. The approver must differ from the requester
  // (enforced in approveCreditRequest).
  "GET /v1/credit-requests": [["credit:request", "credit:approve"], ({ q }) => listCreditRequests(q.status, q.cursor)],
  "POST /v1/credit-requests": ["credit:request", ({ staff, event }) => createCreditRequest(staff, parseBody(event, CreateCreditRequestBody))],
  "GET /v1/credit-requests/{id}": [["credit:request", "credit:approve"], ({ p }) => getCreditRequest(p.id!)],
  "POST /v1/credit-requests/{id}/approve": ["credit:approve", ({ staff, event, p }) => approveCreditRequest(staff, p.id!, parseBody(event, DecisionBody).reason)],
  "POST /v1/credit-requests/{id}/reject": ["credit:approve", ({ staff, event, p }) => rejectCreditRequest(staff, p.id!, parseBody(event, DecisionBody).reason)],
  "POST /v1/credit-requests/{id}/revoke": ["credit:approve", ({ staff, event, p }) => revokeCreditAllocation(staff, p.id!, parseBody(event, DecisionBody).reason)],

  // Support inbox: customers' bug reports and questions.
  // Community: Ambassador applications (support team decides; every decision is audited).
  "GET /v1/ambassadors": ["support:read", ({ q }) => listApplications(q.status, q.cursor)],
  "POST /v1/ambassadors/{sub}/decision": [
    "support:write",
    async ({ staff, event, p }) => {
      const body = parseBody(event, AmbassadorDecisionBody);
      const application = await decideAmbassador(p.sub!, staff.email, body);
      await staffAudit(staff, `AMBASSADOR_${body.decision.toUpperCase()}`, p.sub!, { reason: body.reason, email: application.email });
      return { application };
    },
  ],
  "GET /v1/support/tickets": ["support:read", ({ q, staff }) => supportInbox(q.status, q.cursor, q.channel, q.department, q.mine, staff)],
  "GET /v1/support/assignees": ["support:read", () => assignees()],
  "POST /v1/support/tickets/{ticketId}/transfer": ["support:write", ({ staff, event, p }) => transferTicket(staff, p.ticketId!, parseBody(event, TransferBody))],
  "GET /v1/support/tickets/{ticketId}": ["support:read", ({ p }) => ticketDetail(p.ticketId!)],
  "POST /v1/support/tickets/{ticketId}/reply": ["support:write", ({ staff, event, p }) => staffReply(staff, p.ticketId!, parseBody(event, StaffReplyBody))],
  "POST /v1/support/tickets/{ticketId}/update": ["support:write", ({ staff, event, p }) => updateTicket(staff, p.ticketId!, parseBody(event, TicketUpdateBody))],
  // Support agent: an AI investigation of the customer's account and a draft reply (read-only; runs in the background).
  "POST /v1/support/tickets/{ticketId}/investigate": [
    "support:write",
    async ({ staff, p }) => {
      if ((await hit("SUPPORT_AGENT", staff.sub, HOUR)) > 30) throw new HttpError(429, "RATE_LIMITED", "That's a lot of investigations this hour. Try again later.");
      return startInvestigation(staff, p.ticketId!);
    },
  ],

  // Knowledge base: what the support assistant knows. Reading it is open to support staff.
  "GET /v1/knowledge": [["kb:write", "support:read"], () => knowledgeOverview()],
  "POST /v1/knowledge": ["kb:write", ({ staff, event }) => createArticle(staff, parseBody(event, ArticleBody))],
  "PUT /v1/knowledge/{articleId}": ["kb:write", ({ staff, event, p }) => updateArticle(staff, p.articleId!, parseBody(event, ArticleBody))],
  "DELETE /v1/knowledge/{articleId}": ["kb:write", ({ staff, p }) => removeArticle(staff, p.articleId!)],
  "POST /v1/knowledge/test": [
    "kb:write",
    async ({ staff, event }) => {
      // Each test is a real AI answer: bounded per person.
      if ((await hit("KB_TEST", staff.sub, HOUR)) > 60) throw new HttpError(429, "RATE_LIMITED", "That's a lot of test questions this hour. Try again later.");
      return testQuestion(parseBody(event, TestQuestionBody));
    },
  ],

  // Cases: investigate a problem, keep notes, mark it solved.
  "GET /v1/cases": ["cases:read", ({ q }) => listCases(q.status, q.cursor)],
  "POST /v1/cases": ["cases:write", ({ staff, event }) => createCase(staff, parseBody(event, CreateCaseBody))],
  "GET /v1/cases/{caseId}": ["cases:read", ({ p }) => caseDetail(p.caseId!)],
  "POST /v1/cases/{caseId}/notes": ["cases:write", ({ staff, event, p }) => addCaseNote(staff, p.caseId!, parseBody(event, CaseNoteBody))],
  "POST /v1/cases/{caseId}/update": ["cases:write", ({ staff, event, p }) => updateCase(staff, p.caseId!, parseBody(event, CaseUpdateBody))],

  // Staff & access management — SUPER_ADMIN only (staff:manage). Invite, assign/change roles,
  // enable/disable and revoke access. The privilege-escalation boundary.
  "GET /v1/staff": ["staff:manage", () => listStaffAndInvites()],
  "POST /v1/staff/invite": ["staff:manage", ({ staff, event }) => inviteAdmin(staff, parseBody(event, InviteBody))],
  "POST /v1/staff/{sub}/role": ["staff:manage", ({ staff, event, p }) => changeStaffRole(staff, p.sub!, parseBody(event, RoleChangeBody))],
  "POST /v1/staff/{sub}/revoke": ["staff:manage", ({ staff, event, p }) => revokeAdmin(staff, p.sub!, parseBody(event, StaffActionBody))],
  "POST /v1/staff/{sub}/departments": ["staff:manage", async ({ staff, event, p }) => ({ profile: await setDepartments(staff, p.sub!, parseBody(event, DepartmentsBody)) })],

  "GET /v1/audit": ["audit:read", ({ q }) => auditLog(q.day, q.actor, q.cursor)],
  "GET /v1/settings": ["settings:read", () => settings()],
  "PUT /v1/settings": ["settings:write", ({ staff, event }) => updateSettings(staff, parseBody(event, SettingsBody))],
  // Lowering or raising is checked inside (caps:lower / caps:raise); either permission gets in.
  "PUT /v1/settings/caps": [["caps:lower", "caps:raise"], ({ staff, event }) => updateCaps(staff, parseBody(event, CapsBody))],
  // Connect Bachs: the secret key is write-only (never returned or logged). Super and technical admins; alerts on-call staff.
  "PUT /v1/settings/payments": ["payments:keys", ({ staff, event }) => connectBachs(staff, parseBody(event, PaymentKeysBody))],
};

/**
 * API Gateway sends every /v1/* request through one catch-all route (a stack has a resource
 * limit, and a route plus a permission per endpoint used most of it), so the route is matched
 * here against the same ADMIN_ROUTES table. Explicit route keys (tests) still work.
 */
const MATCHERS = ADMIN_ROUTE_LIST.map(([method, path]) => {
  const names: string[] = [];
  const pattern = new RegExp(`^${path.replace(/\{(\w+)\}/g, (_m, n: string) => (names.push(n), "([^/]+)"))}$`);
  return { key: `${method} ${path}` as RouteKey, method, pattern, names };
});

export function resolveRoute(event: Pick<AuthedEvent, "routeKey" | "rawPath" | "pathParameters" | "requestContext">): { key: RouteKey; params: Record<string, string> } | null {
  if (event.routeKey in ROUTES) return { key: event.routeKey as RouteKey, params: (event.pathParameters ?? {}) as Record<string, string> };
  const method = event.requestContext.http.method;
  for (const m of MATCHERS) {
    if (m.method !== method) continue;
    const hit = m.pattern.exec(event.rawPath);
    if (hit) {
      // Path values go into table keys and directory lookups: decoded once, and only plain
      // id characters (no slashes, quotes or control characters). Anything else is a 400.
      let params: Record<string, string>;
      try {
        params = Object.fromEntries(m.names.map((n, i) => [n, decodeURIComponent(hit[i + 1]!)]));
      } catch {
        throw new HttpError(400, "BAD_PATH", "That address isn't valid.");
      }
      if (Object.values(params).some((v) => !SAFE_PARAM.test(v))) throw new HttpError(400, "BAD_PATH", "That address isn't valid.");
      return { key: m.key, params };
    }
  }
  return null;
}

const SAFE_PARAM = /^[\w.@+:#|=-]{1,200}$/;

/** Mutating requests per staff member per minute (one person's loop can't lock everyone out). */
const MAX_WRITES_PER_MINUTE = 60;

/** Roles that don't work with customers directly see masked contact details. */
const SEES_CUSTOMER_DETAILS = ["users:write", "fraud:read", "billing:read", "support:write"] as const;
function mask(v: unknown): unknown {
  if (typeof v !== "string" || !v) return v;
  if (v.includes("@")) {
    const [l, d] = v.split("@");
    return `${(l ?? "").slice(0, 1)}***@${d ?? ""}`;
  }
  return `${v.slice(0, 1)}***`;
}
function maskCustomers<T>(staff: Staff, data: T): T {
  if (SEES_CUSTOMER_DETAILS.some((p) => staff.perms.has(p))) return data;
  const walk = (o: unknown): unknown => {
    if (Array.isArray(o)) return o.map(walk);
    if (!o || typeof o !== "object") return o;
    return Object.fromEntries(
      Object.entries(o as Record<string, unknown>).map(([k, v]) => [k, /^(email|name|username|signupIp|ip|lastIp|phone|canonicalEmail)$/.test(k) ? mask(v) : walk(v)]),
    );
  };
  return walk(data) as T;
}

/** Routes a staff member can use before their profile has a name (to see who they are and add it). */
const BEFORE_PROFILE = new Set<RouteKey>(["GET /v1/me", "PUT /v1/me/profile"]);

const http = handler(async (event: AuthedEvent) => {
  const staff = staffFrom(event);
  await assertSessionActive(staff.sub, staff.issuedAt); // reject immediately if this session was revoked
  const resolved = resolveRoute(event);
  if (!resolved) throw new HttpError(404, "NOT_FOUND");
  // Accountability: nobody acts in the console without a full name on their profile.
  const profile = await getStaffProfile(staff.sub);
  staff.name = profile?.fullName || undefined;
  // Per-person grants on top of the roles (e.g. a support lead allowed to send outreach).
  if (profile?.outreachGrant) staff.perms.add("outreach:send");
  setAuditStaff(staff);
  if (!staff.name && !BEFORE_PROFILE.has(resolved.key)) throw new HttpError(403, "PROFILE_INCOMPLETE", "Add your full name to your profile before using the console.");
  const [permission, run] = ROUTES[resolved.key];
  if (permission) requirePermission(staff, permission);
  // A counter that can't be reached doesn't block the request (the write itself would fail then).
  if (event.requestContext.http.method !== "GET" && (await hit("ADMIN_WRITES", staff.sub, MINUTE).catch(() => 0)) > MAX_WRITES_PER_MINUTE) {
    throw new HttpError(429, "RATE_LIMITED", "Too many changes in a minute. Wait a moment and try again.");
  }
  const result = await run({
    staff,
    event,
    p: resolved.params,
    q: (event.queryStringParameters ?? {}) as Record<string, string>,
  });
  return json(200, result);
});

/**
 * API Gateway requests, and the support agent's background investigations (the function invokes
 * itself asynchronously; only IAM-authorized Lambda invokes can send that payload).
 */
export const main = async (event: AuthedEvent | Parameters<typeof runInvestigation>[0] | { supportInvestigation: unknown }) => {
  if (isInvestigationJob(event)) {
    await runInvestigation(event.supportInvestigation);
    return { ok: true };
  }
  return http(event as AuthedEvent);
};
