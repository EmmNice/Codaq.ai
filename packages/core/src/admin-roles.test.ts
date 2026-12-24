import { describe, expect, it } from "vitest";
import {
  ASSIGNABLE_ROLES,
  creditLimitUsdForRoles,
  hasPermission,
  PERMISSIONS,
  permissionsForRoles,
  primaryRole,
  ROLE_PERMISSIONS,
  type AdminRole,
} from "./admin-roles.js";

describe("admin RBAC: role → permission matrix", () => {
  it("offers seven roles in the console; super admin is never assignable there", () => {
    expect(ASSIGNABLE_ROLES).toHaveLength(7);
    expect(ASSIGNABLE_ROLES).not.toContain("SUPER_ADMIN");
    expect(Object.keys(ROLE_PERMISSIONS)).toEqual(expect.arrayContaining([...ASSIGNABLE_ROLES, "SUPER_ADMIN", "VIEWER", "SUPPORT", "ADMIN"]));
  });

  it("only SUPER_ADMIN (and legacy ADMIN) can manage staff — the privilege-escalation boundary", () => {
    const canManage = (Object.keys(ROLE_PERMISSIONS) as AdminRole[]).filter((r) => ROLE_PERMISSIONS[r].includes("staff:manage"));
    expect(canManage.sort()).toEqual(["ADMIN", "SUPER_ADMIN"]);
  });

  it("every role grants only known permissions (least privilege, no typos)", () => {
    for (const [role, perms] of Object.entries(ROLE_PERMISSIONS)) {
      for (const p of perms) expect(PERMISSIONS, `${role} has unknown perm ${p}`).toContain(p);
    }
  });

  it("legacy roles reproduce the old access exactly", () => {
    const viewer = permissionsForRoles(["VIEWER"]);
    expect(hasPermission(viewer, "users:read")).toBe(true);
    expect(hasPermission(viewer, "users:write")).toBe(false); // viewer was read-only
    expect(hasPermission(viewer, "audit:read")).toBe(false); // audit was ADMIN-only
    const support = permissionsForRoles(["SUPPORT"]);
    expect(hasPermission(support, "users:write")).toBe(true);
    expect(hasPermission(support, "fraud:write")).toBe(true);
    expect(hasPermission(support, "settings:write")).toBe(false);
    expect(hasPermission(support, "users:ban")).toBe(false);
    const admin = permissionsForRoles(["ADMIN"]);
    expect(admin.size).toBe(PERMISSIONS.length); // full access
  });

  it("each new role is scoped to its function and cannot reach others' features", () => {
    const support = permissionsForRoles(["CUSTOMER_SUPPORT_ADMIN"]);
    expect(hasPermission(support, "users:write")).toBe(true);
    expect(hasPermission(support, "settings:write")).toBe(false);
    expect(hasPermission(support, "billing:read")).toBe(false);
    expect(hasPermission(support, "staff:manage")).toBe(false);

    const billing = permissionsForRoles(["BILLING_FINANCE_ADMIN"]);
    expect(hasPermission(billing, "credit:approve")).toBe(true);
    expect(hasPermission(billing, "billing:read")).toBe(true);
    expect(hasPermission(billing, "security:write")).toBe(false);
    expect(hasPermission(billing, "runtime:write")).toBe(false);

    const sec = permissionsForRoles(["SECURITY_COMPLIANCE_ADMIN"]);
    expect(hasPermission(sec, "security:write")).toBe(true);
    expect(hasPermission(sec, "audit:read")).toBe(true);
    expect(hasPermission(sec, "credit:approve")).toBe(false);
    expect(hasPermission(sec, "settings:write")).toBe(false);

    const analytics = permissionsForRoles(["ANALYTICS_ADMIN"]);
    expect(hasPermission(analytics, "analytics:read")).toBe(true);
    expect([...analytics].every((p) => p.endsWith(":read"))).toBe(true); // strictly read-only

    const tech = permissionsForRoles(["TECHNICAL_ADMIN"]);
    expect(hasPermission(tech, "settings:write")).toBe(true);
    expect(hasPermission(tech, "users:write")).toBe(false);
    expect(hasPermission(tech, "credit:approve")).toBe(false);

    const ai = permissionsForRoles(["AI_OPERATIONS_ADMIN"]);
    expect(hasPermission(ai, "ai:read")).toBe(true);
    expect(hasPermission(ai, "users:read")).toBe(false);
    expect(hasPermission(ai, "settings:write")).toBe(false);
  });

  it("no non-super role can escalate to staff management by combining with itself", () => {
    for (const r of ASSIGNABLE_ROLES) {
      if (r === "SUPER_ADMIN") continue;
      expect(hasPermission(permissionsForRoles([r]), "staff:manage"), r).toBe(false);
    }
  });

  it("unions permissions across multiple roles", () => {
    const combo = permissionsForRoles(["AI_OPERATIONS_ADMIN", "CUSTOMER_SUPPORT_ADMIN"]);
    expect(hasPermission(combo, "ai:read")).toBe(true);
    expect(hasPermission(combo, "users:write")).toBe(true);
    expect(hasPermission(combo, "staff:manage")).toBe(false); // still can't escalate
  });

  it("ignores unknown/garbage role names", () => {
    expect(permissionsForRoles(["NONSENSE", ""]).size).toBe(0);
  });

  it("credit adjustment ceilings follow the role", () => {
    expect(creditLimitUsdForRoles(["SUPER_ADMIN"])).toBe(1000);
    expect(creditLimitUsdForRoles(["BILLING_FINANCE_ADMIN"])).toBe(1000);
    expect(creditLimitUsdForRoles(["CUSTOMER_SUPPORT_ADMIN"])).toBe(50);
    expect(creditLimitUsdForRoles(["SUPPORT"])).toBe(50);
    expect(creditLimitUsdForRoles(["ANALYTICS_ADMIN"])).toBe(0); // read-only cannot adjust
    expect(creditLimitUsdForRoles(["AI_OPERATIONS_ADMIN"])).toBe(0);
  });

  it("primaryRole picks the highest-privilege label", () => {
    expect(primaryRole(["ANALYTICS_ADMIN", "SUPER_ADMIN"])).toBe("SUPER_ADMIN");
    expect(primaryRole(["CUSTOMER_SUPPORT_ADMIN", "AI_OPERATIONS_ADMIN"])).toBe("AI_OPERATIONS_ADMIN");
    expect(primaryRole([])).toBe(null);
  });
});
