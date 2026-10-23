import type { APIGatewayProxyEventV2WithJWTAuthorizer } from "aws-lambda";
import { HttpError } from "../lib/http.js";

/**
 * Staff roles for the Codaq Console. Staff accounts live in a separate Cognito user pool
 * from customers, so a customer token can never reach the Admin API.
 *
 *   VIEWER   read-only: dashboards, users, fraud alerts, audit log
 *   SUPPORT  + activate/suspend accounts, credit adjustments up to SUPPORT_CREDIT_LIMIT_USD
 *   ADMIN    + ban, plan overrides, large adjustments, staff management
 */
export const ROLES = ["VIEWER", "SUPPORT", "ADMIN"] as const;
export type Role = (typeof ROLES)[number];

const RANK: Record<Role, number> = { VIEWER: 1, SUPPORT: 2, ADMIN: 3 };

export const SUPPORT_CREDIT_LIMIT_USD = 50;
export const ADMIN_CREDIT_LIMIT_USD = 1000;

export interface Staff {
  sub: string;
  email: string;
  role: Role;
}

export function staffFrom(event: APIGatewayProxyEventV2WithJWTAuthorizer): Staff {
  const claims = event.requestContext.authorizer?.jwt?.claims ?? {};
  const sub = String(claims.sub ?? "");
  if (!sub) throw new HttpError(401, "UNAUTHORIZED");
  const raw = claims["cognito:groups"];
  const groups = Array.isArray(raw) ? raw.map(String) : String(raw ?? "").replace(/[[\]]/g, "").split(/[ ,]+/);
  // Highest role wins if someone is in several groups.
  const role = [...ROLES].reverse().find((r) => groups.includes(r));
  if (!role) throw new HttpError(403, "NO_ROLE", "Your staff account has no role assigned.");
  return { sub, email: String(claims.email ?? ""), role };
}

export function requireRole(staff: Staff, minimum: Role) {
  if (RANK[staff.role] < RANK[minimum]) {
    throw new HttpError(403, "FORBIDDEN", `This action requires the ${minimum} role.`);
  }
}

export function creditLimitFor(role: Role): number {
  return role === "ADMIN" ? ADMIN_CREDIT_LIMIT_USD : role === "SUPPORT" ? SUPPORT_CREDIT_LIMIT_USD : 0;
}
