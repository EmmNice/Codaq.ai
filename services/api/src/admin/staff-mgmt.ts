/**
 * Staff & access management — SUPER_ADMIN only (the `staff:manage` permission).
 *
 * Invitations use Cognito's native admin-invite: AdminCreateUser emails a single-use, time-limited
 * temporary password to the verified address. The invitee must set a password AND enrol an
 * authenticator app (the staff pool mandates MFA) on first sign-in before any token is issued — so
 * "accept the invitation and complete MFA before accessing the panel" is enforced by the pool, not
 * by us. We additionally store an invitation record for audit, listing and expiry metadata.
 *
 * Only this module can assign/change roles or revoke access. Revoking disables the Cognito user and
 * globally signs them out, so short-lived sessions (30 min, revocation enabled) stop immediately.
 * Super admins can't be invited, changed or revoked here at all: that is done by the account owner
 * with infra/scripts/grant-super-admin.ts. Nobody can change or revoke their own account.
 */
import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminDisableUserCommand,
  AdminListGroupsForUserCommand,
  AdminRemoveUserFromGroupCommand,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
  type UserType,
} from "@aws-sdk/client-cognito-identity-provider";
import { PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ASSIGNABLE_ROLES, DEPARTMENTS, isAdminRole, isSuperAdmin, keys, primaryRole, type AdminRole, type Department } from "@codaq/core";
import { createPendingProfile, profilesFor } from "./staff-profile.js";
import { z } from "zod";
import { ddb, newId, nowIso, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/http.js";
import { notifyStaff } from "../lib/notify.js";
import { Reason, staffAudit } from "./common.js";
import { markSessionRevoked } from "./session.js";
import type { Staff } from "./rbac.js";

const cognito = new CognitoIdentityProviderClient({});
const INVITE_TTL_DAYS = 3; // matches the staff pool's temporary-password validity
const ALL_ROLE_GROUPS = ["SUPER_ADMIN", ...ASSIGNABLE_ROLES, "VIEWER", "SUPPORT", "ADMIN"];
const roleEnum = z.enum(ASSIGNABLE_ROLES as [AdminRole, ...AdminRole[]]);

export const InviteBody = z.object({
  email: z.string().trim().email().max(200),
  role: roleEnum,
  departments: z.array(z.enum(DEPARTMENTS as unknown as [Department, ...Department[]])).min(1, "Pick at least one department.").max(DEPARTMENTS.length),
  reason: Reason,
});
export const RoleChangeBody = z.object({ role: roleEnum, reason: Reason });
export const StaffActionBody = z.object({ reason: Reason });

function pool(): string {
  const id = process.env.STAFF_POOL_ID;
  if (!id) throw new HttpError(503, "STAFF_POOL_UNAVAILABLE", "Staff management is not configured on this stage.");
  return id;
}

function attr(user: { Attributes?: { Name?: string; Value?: string }[] }, name: string): string | undefined {
  return user.Attributes?.find((a) => a.Name === name)?.Value;
}

async function groupsOf(username: string): Promise<string[]> {
  const r = await cognito.send(new AdminListGroupsForUserCommand({ UserPoolId: pool(), Username: username, Limit: 30 }));
  return (r.Groups ?? []).map((g) => g.GroupName!).filter(Boolean);
}

/** Resolves a staff account by its immutable Cognito sub to the username (email). */
async function usernameForSub(sub: string): Promise<{ username: string; email: string }> {
  const r = await cognito.send(new ListUsersCommand({ UserPoolId: pool(), Filter: `sub = "${sub}"`, Limit: 1 }));
  const u = r.Users?.[0];
  if (!u?.Username) throw new HttpError(404, "STAFF_NOT_FOUND", "No staff account with that id.");
  return { username: u.Username, email: attr(u, "email") ?? u.Username };
}

const SUPER_ADMIN_LOCKED = "Super admin accounts are managed by the account owner, not from the console.";

// ───────────────────────── List ─────────────────────────

export async function listStaffAndInvites() {
  // Every staff account, page by page (Cognito returns at most 60 per call).
  const users: UserType[] = [];
  let token: string | undefined;
  for (let i = 0; i < 20; i++) {
    const page = await cognito.send(new ListUsersCommand({ UserPoolId: pool(), Limit: 60, PaginationToken: token }));
    users.push(...(page.Users ?? []));
    token = page.PaginationToken;
    if (!token) break;
  }
  const staff = await Promise.all(
    users.map(async (u) => {
      const roles = await groupsOf(u.Username!).catch(() => []);
      return {
        sub: attr(u, "sub") ?? u.Username,
        email: attr(u, "email") ?? u.Username,
        roles,
        primaryRole: primaryRole(roles),
        enabled: u.Enabled ?? true,
        status: u.UserStatus, // CONFIRMED = active; FORCE_CHANGE_PASSWORD = invited, not yet accepted
        createdAt: u.UserCreateDate?.toISOString() ?? null,
        name: "",
        title: "",
        departments: [] as Department[],
      };
    }),
  );
  const profiles = await profilesFor(staff.map((s) => String(s.sub)));
  for (const s of staff) {
    const p = profiles.get(String(s.sub));
    s.name = p?.fullName ?? "";
    s.title = p?.title ?? "";
    s.departments = p?.departments ?? [];
  }
  const invites = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI2",
      KeyConditionExpression: "GSI2PK = :pk",
      ExpressionAttributeValues: { ":pk": "STAFFINVITES" },
      ScanIndexForward: false,
      Limit: 50,
    }),
  );
  return {
    staff,
    invites: (invites.Items ?? []).map((i) => ({ id: i.id, email: i.email, role: i.role, departments: i.departments ?? [], status: i.status, invitedBy: i.invitedByName || i.invitedBy, expiresAt: i.expiresAt, createdAt: i.createdAt })),
    assignableRoles: ASSIGNABLE_ROLES,
    departments: DEPARTMENTS,
  };
}

// ───────────────────────── Invite ─────────────────────────

export async function inviteAdmin(staff: Staff, body: z.infer<typeof InviteBody>) {
  const email = body.email.toLowerCase();
  if (!isAdminRole(body.role) || !ASSIGNABLE_ROLES.includes(body.role)) throw new HttpError(400, "INVALID_ROLE", "Unknown role.");

  let sub: string | undefined;
  try {
    // Native Cognito invite: emails a single-use temporary password (valid ~3 days) to the
    // verified address. MessageAction defaults to sending the invitation message.
    const created = await cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: pool(),
        Username: email,
        DesiredDeliveryMediums: ["EMAIL"],
        UserAttributes: [
          { Name: "email", Value: email },
          { Name: "email_verified", Value: "true" },
        ],
      }),
    );
    sub = attr(created.User ?? {}, "sub");
  } catch (e) {
    if ((e as { name?: string }).name === "UsernameExistsException") {
      throw new HttpError(409, "ALREADY_STAFF", "An account with that email already exists. Change its role instead, or revoke it first.");
    }
    throw e;
  }
  await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: pool(), Username: email, GroupName: body.role }));

  const id = newId();
  const iso = nowIso();
  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000).toISOString();
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: {
        ...keys.staffInvite(id),
        type: "STAFF_INVITE",
        id,
        email,
        role: body.role,
        cognitoSub: sub,
        status: "invited",
        departments: body.departments,
        invitedBy: staff.email,
        invitedByName: staff.name ?? "",
        invitedBySub: staff.sub,
        createdAt: iso,
        expiresAt,
        GSI2PK: "STAFFINVITES",
        GSI2SK: `${iso}#${id}`,
        ttl: ttlIn(90 * 86_400),
      },
    }),
  );
  if (sub) await createPendingProfile(sub, email, body.departments);
  await staffAudit(staff, "STAFF_INVITE", email, { role: body.role, departments: body.departments, reason: body.reason, expiresAt });
  await notifyStaff("Codaq: admin invited", `${staff.name ?? staff.email} invited ${email} as ${body.role} (${body.departments.join(", ")}). They must set a password, enrol MFA and add their full name before access. Invitation expires ${expiresAt}.`);
  return { invite: { id, email, role: body.role, status: "invited", expiresAt }, note: "An invitation email with a single-use temporary password was sent. The invitee must set a password, enrol an authenticator app and add their full name before they can use the console." };
}

// ───────────────────────── Change role ─────────────────────────

export async function changeStaffRole(staff: Staff, targetSub: string, body: z.infer<typeof RoleChangeBody>) {
  if (targetSub === staff.sub) throw new HttpError(403, "SELF_ROLE_CHANGE", "You cannot change your own role (ask another super admin).");
  const { username, email } = await usernameForSub(targetSub);
  const current = await groupsOf(username);
  if (isSuperAdmin(current)) throw new HttpError(403, "SUPER_ADMIN_LOCKED", SUPER_ADMIN_LOCKED);

  // Set the account's role to exactly the new role (remove every other role group first).
  for (const g of current.filter((g) => ALL_ROLE_GROUPS.includes(g) && g !== body.role)) {
    await cognito.send(new AdminRemoveUserFromGroupCommand({ UserPoolId: pool(), Username: username, GroupName: g }));
  }
  if (!current.includes(body.role)) await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: pool(), Username: username, GroupName: body.role }));
  // Force re-auth so the new role takes effect immediately (and a reduced role can't keep elevated claims).
  await cognito.send(new AdminUserGlobalSignOutCommand({ UserPoolId: pool(), Username: username })).catch(() => undefined);
  // The sign-out above doesn't stop an ID token already issued (it's valid for 30 minutes and the
  // gateway doesn't ask Cognito): reject those now, so a downgrade takes effect immediately.
  await markSessionRevoked(targetSub, staff.email, "role-change");
  await staffAudit(staff, "STAFF_ROLE_CHANGE", email, { from: current, to: body.role, reason: body.reason });
  return { ok: true, email, role: body.role };
}

// ───────────────────────── Revoke ─────────────────────────

export async function revokeAdmin(staff: Staff, targetSub: string, body: z.infer<typeof StaffActionBody>) {
  if (targetSub === staff.sub) throw new HttpError(403, "SELF_REVOKE", "You cannot revoke your own access.");
  const { username, email } = await usernameForSub(targetSub);
  const current = await groupsOf(username);
  if (isSuperAdmin(current)) throw new HttpError(403, "SUPER_ADMIN_LOCKED", SUPER_ADMIN_LOCKED);
  // Disable the account and kill all sessions, then strip every role group.
  await cognito.send(new AdminUserGlobalSignOutCommand({ UserPoolId: pool(), Username: username })).catch(() => undefined);
  await cognito.send(new AdminDisableUserCommand({ UserPoolId: pool(), Username: username }));
  await markSessionRevoked(targetSub, staff.email); // reject any still-valid access token immediately
  for (const g of current.filter((g) => ALL_ROLE_GROUPS.includes(g))) {
    await cognito.send(new AdminRemoveUserFromGroupCommand({ UserPoolId: pool(), Username: username, GroupName: g })).catch(() => undefined);
  }
  // Mark any pending invitation for this account revoked.
  const invites = await ddb.send(
    new QueryCommand({ TableName: env.tableName, IndexName: "GSI2", KeyConditionExpression: "GSI2PK = :pk", FilterExpression: "email = :e AND #s = :inv", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":pk": "STAFFINVITES", ":e": email, ":inv": "invited" } }),
  );
  for (const inv of invites.Items ?? []) {
    await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: keys.staffInvite(String(inv.id)), UpdateExpression: "SET #s = :r", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":r": "revoked" } })).catch(() => undefined);
  }
  await staffAudit(staff, "STAFF_REVOKE", email, { removedRoles: current, reason: body.reason });
  await notifyStaff("Codaq: admin access revoked", `${staff.email} revoked ${email} (${current.join(", ") || "no roles"}). Sessions were terminated.`);
  return { ok: true, email };
}
