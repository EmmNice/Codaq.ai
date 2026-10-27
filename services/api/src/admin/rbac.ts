import type { APIGatewayProxyEventV2WithJWTAuthorizer } from "aws-lambda";
import { creditLimitUsdForRoles, hasPermission, permissionsForRoles, primaryRole, type Permission } from "@codaq/core";
import { HttpError } from "../lib/http.js";

/**
 * Permission-based authorisation for the Codaq Console. Staff accounts live in a separate Cognito
 * user pool from customers, and each account holds one or more role groups. The effective
 * permission set is the union of those roles (see @codaq/core/admin-roles). Every protected action
 * checks a PERMISSION, never a role name, so adding/retiring a role never weakens a check.
 *
 * Staff tokens are short-lived (30 min) with token revocation enabled; revoking an admin disables
 * the Cognito user and globally signs them out, so existing sessions stop working immediately.
 */
export interface Staff {
  sub: string;
  email: string;
  /** All role groups the account belongs to. */
  roles: string[];
  /** Highest-privilege role, for display and the audit log. */
  role: string;
  /** Effective permissions (union of all roles). */
  perms: Set<Permission>;
  /** Full name from their staff profile (required before they can act). */
  name?: string;
  /** When the token was issued (seconds), for role-change revocation. */
  issuedAt?: number;
}

export function staffFrom(event: APIGatewayProxyEventV2WithJWTAuthorizer): Staff {
  const claims = event.requestContext.authorizer?.jwt?.claims ?? {};
  const sub = String(claims.sub ?? "");
  if (!sub) throw new HttpError(401, "UNAUTHORIZED");
  const raw = claims["cognito:groups"];
  const roles = (Array.isArray(raw) ? raw.map(String) : String(raw ?? "").replace(/[[\]]/g, "").split(/[ ,]+/)).filter(Boolean);
  const perms = permissionsForRoles(roles);
  if (perms.size === 0) throw new HttpError(403, "NO_ROLE", "Your staff account has no role assigned.");
  return { sub, email: String(claims.email ?? ""), roles, role: primaryRole(roles) ?? roles[0] ?? "", perms, issuedAt: Number(claims.iat) || undefined };
}

/** Throws 403 unless the staff member holds (one of) the required permission(s). */
export function requirePermission(staff: Staff, needed: Permission | Permission[]) {
  if (!hasPermission(staff.perms, needed)) {
    const label = Array.isArray(needed) ? needed.join(" or ") : needed;
    throw new HttpError(403, "FORBIDDEN", `This action requires the "${label}" permission.`);
  }
}

export function can(staff: Staff, needed: Permission | Permission[]): boolean {
  return hasPermission(staff.perms, needed);
}

/** Per-role ceiling on direct credit adjustments; larger amounts use the Four-Eyes flow. */
export function creditLimitFor(staff: Staff): number {
  return creditLimitUsdForRoles(staff.roles);
}
