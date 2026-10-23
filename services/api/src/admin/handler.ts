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
import { z } from "zod";
import { handler, HttpError, json, parseBody, type AuthedEvent } from "../lib/http.js";
import { Reason } from "./common.js";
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
  SettingsBody,
  unblockIpByStaff,
  unpublish,
  updateSettings,
} from "./platform.js";
import { requireRole, staffFrom, type Role, type Staff } from "./rbac.js";
import type { ADMIN_ROUTES } from "./routes.js";
import { listUsers, userAction, UserActionBody, userDetail } from "./users.js";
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

/** Route → minimum role + implementation. The type forces every declared route to be handled. */
const ROUTES: Record<RouteKey, [Role, (c: Ctx) => Promise<unknown>]> = {
  "GET /v1/me": ["VIEWER", async ({ staff }) => ({ staff })],
  "GET /v1/overview": ["VIEWER", () => overview()],

  "GET /v1/users": ["VIEWER", ({ q }) => listUsers(q.q?.trim(), q.status, q.plan, q.cursor)],
  "GET /v1/users/{sub}": ["VIEWER", ({ p }) => userDetail(p.sub!)],
  "POST /v1/users/{sub}/actions": [
    "SUPPORT",
    async ({ staff, event, p }) => ({ user: await userAction(staff, p.sub!, parseBody(event, UserActionBody), event.headers["idempotency-key"]) }),
  ],

  "GET /v1/ai": ["VIEWER", () => aiOperations()],
  "GET /v1/evals": ["VIEWER", () => evalRuns()],
  "GET /v1/generations": ["VIEWER", ({ q }) => listGenerations(q.day, q.cursor)],
  "GET /v1/generations/detail": ["VIEWER", ({ q }) => generationDetail(q.key ?? "")],
  "GET /v1/logs": ["SUPPORT", ({ q }) => recentLogs(q.fn, q.level, Number(q.hours ?? 24))],

  "GET /v1/runs": ["VIEWER", ({ q }) => listRuns(q.scope, q.cursor)],
  "GET /v1/runs/{sub}/{runId}/logs": ["SUPPORT", ({ p }) => runLogs(p.sub!, p.runId!)],
  "POST /v1/runs/{sub}/{runId}/stop": ["SUPPORT", ({ staff, event, p }) => stopRun(staff, p.sub!, p.runId!, parseBody(event, ReasonBody).reason)],

  "GET /v1/projects": ["VIEWER", ({ q }) => listProjects(q.cursor)],
  "GET /v1/projects/{sub}/{projectId}": ["VIEWER", ({ p }) => projectDetail(p.sub!, p.projectId!)],
  "POST /v1/projects/{sub}/{projectId}/unpublish": ["ADMIN", ({ staff, event, p }) => unpublish(staff, p.sub!, p.projectId!, parseBody(event, ReasonBody).reason)],
  "GET /v1/deployments": ["VIEWER", ({ q }) => listDeployments(q.cursor)],
  "GET /v1/published": ["VIEWER", ({ q }) => listPublished(q.cursor)],

  "GET /v1/billing": ["VIEWER", ({ q }) => billing(q.kind, q.cursor)],

  "GET /v1/fraud": ["VIEWER", ({ q }) => listFraud(q.status ?? "OPEN", q.cursor)],
  "POST /v1/fraud/{alertId}/resolve": [
    "SUPPORT",
    async ({ staff, event, p }) => {
      await resolveFraud(staff, decodeURIComponent(p.alertId!), parseBody(event, ReasonBody).reason);
      return { ok: true };
    },
  ],
  "GET /v1/security": ["VIEWER", () => security()],
  "POST /v1/security/block-ip": [
    "ADMIN",
    async ({ staff, event }) => {
      const { ip, reason } = parseBody(event, BlockIpBody);
      await blockIpByStaff(staff, ip, reason);
      return { ok: true };
    },
  ],
  "POST /v1/security/unblock-ip": [
    "ADMIN",
    async ({ staff, event }) => {
      const { ip, reason } = parseBody(event, BlockIpBody);
      await unblockIpByStaff(staff, ip, reason);
      return { ok: true };
    },
  ],

  // Credit allocation — Four-Eyes dual approval. Both request and approve require ADMIN, and the
  // approver must be a different admin from the requester (enforced in approveCreditRequest).
  "GET /v1/credit-requests": ["ADMIN", ({ q }) => listCreditRequests(q.status, q.cursor)],
  "POST /v1/credit-requests": ["ADMIN", ({ staff, event }) => createCreditRequest(staff, parseBody(event, CreateCreditRequestBody))],
  "GET /v1/credit-requests/{id}": ["ADMIN", ({ p }) => getCreditRequest(p.id!)],
  "POST /v1/credit-requests/{id}/approve": ["ADMIN", ({ staff, event, p }) => approveCreditRequest(staff, p.id!, parseBody(event, DecisionBody).reason)],
  "POST /v1/credit-requests/{id}/reject": ["ADMIN", ({ staff, event, p }) => rejectCreditRequest(staff, p.id!, parseBody(event, DecisionBody).reason)],
  "POST /v1/credit-requests/{id}/revoke": ["ADMIN", ({ staff, event, p }) => revokeCreditAllocation(staff, p.id!, parseBody(event, DecisionBody).reason)],

  "GET /v1/audit": ["ADMIN", ({ q }) => auditLog(q.day, q.actor, q.cursor)],
  "GET /v1/settings": ["ADMIN", () => settings()],
  "PUT /v1/settings": ["ADMIN", ({ staff, event }) => updateSettings(staff, parseBody(event, SettingsBody))],
};

export const main = handler(async (event: AuthedEvent) => {
  const staff = staffFrom(event);
  const route = ROUTES[event.routeKey as RouteKey];
  if (!route) throw new HttpError(404, "NOT_FOUND");
  const [role, run] = route;
  requireRole(staff, role);
  const result = await run({
    staff,
    event,
    p: (event.pathParameters ?? {}) as Record<string, string>,
    q: (event.queryStringParameters ?? {}) as Record<string, string>,
  });
  return json(200, result);
});
