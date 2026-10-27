/**
 * Enterprise RBAC for the Codaq Console: named admin roles mapped to fine-grained permissions.
 *
 * Authorisation is permission-based, never role-name based, so every protected action checks a
 * capability the caller's role(s) grant. A staff member may hold more than one Cognito group; the
 * effective permission set is the UNION of all their roles. This model is shared by the server
 * (enforcement), the console (per-role navigation) and infra (Cognito groups) so they can't drift.
 *
 * Least privilege: each role grants only the permissions its function needs. Only SUPER_ADMIN holds
 * `staff:manage` (invite, assign/revoke roles) — the privilege-escalation boundary. Super admins are
 * not created or changed from the console (see infra/scripts/grant-super-admin.ts).
 */

export const PERMISSIONS = [
  "analytics:read", // overview & business dashboards
  "users:read",
  "users:write", // suspend/reactivate, credit adjustments (within a per-role limit)
  "users:ban", // high-impact: permanent ban
  "users:setplan",
  "ai:read", // AI operations, agent monitoring, evals, generations
  "runtime:read",
  "runtime:write", // stop running containers
  "logs:read",
  "projects:read",
  "projects:write", // take published apps down
  "billing:read",
  "billing:write", // cancel subscriptions, stop renewals, refund
  "plans:write", // which models each plan includes; announces changes to customers
  "credit:request", // Four-Eyes: create a credit allocation request
  "credit:approve", // Four-Eyes: approve/reject/revoke an allocation
  "fraud:read",
  "fraud:write", // resolve fraud alerts
  "security:write", // block / unblock IPs
  "audit:read",
  "settings:read",
  "settings:write",
  "caps:lower", // lower the daily AI spend caps (an emergency brake many roles may pull)
  "caps:raise", // raise them, up to the deployed ceiling (owners and admins only)
  "support:read", // customer support inbox
  "support:write", // reply to customers, change ticket status/priority/assignee
  "cases:read", // investigation cases (bugs, incidents)
  "cases:write",
  "kb:write", // support knowledge base articles
  "staff:manage", // invite admins, assign/change roles, revoke access (SUPER_ADMIN only)
  "outreach:send", // send personal outreach emails to customers from the Console (Outreach)
  "email:send", // send Codaq's own emails to customers (Email: announcements and promotions; important notices need staff:manage too)
  "payments:keys", // connect the payment provider (paste the Bachs secret key): super admins only (it decides where every payment goes); every change alerts the owner
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** The seven enterprise admin roles, plus the three legacy roles kept for backward compatibility. */
export const ADMIN_ROLE_DESCRIPTIONS = {
  SUPER_ADMIN: "Full control, including inviting admins, assigning roles and revoking access",
  TECHNICAL_ADMIN: "Runtime, projects/deployments, logs and platform (technical) settings",
  AI_OPERATIONS_ADMIN: "AI operations, agent monitoring, evals and generation logs",
  BILLING_FINANCE_ADMIN: "Billing, plans, credit adjustments and Four-Eyes credit allocation",
  CUSTOMER_SUPPORT_ADMIN: "Customer accounts, runs, fraud resolution and support operations",
  SECURITY_COMPLIANCE_ADMIN: "FraudShield, IP blocking, audit log and compliance review",
  ANALYTICS_ADMIN: "Read-only dashboards across the platform",
  GROWTH_ADMIN: "Customer email: Codaq announcements and promotions (Email) and personal emails (Outreach), with read access to customers and dashboards",
  // Legacy roles (pre-RBAC). Mapped to permission sets so existing accounts keep working.
  VIEWER: "Legacy: read-only dashboards, users and fraud",
  SUPPORT: "Legacy: customer support operations",
  ADMIN: "Legacy: full access (treated as Super Admin)",
} as const;

export type AdminRole = keyof typeof ADMIN_ROLE_DESCRIPTIONS;

/** Roles that may be assigned from the console. Super admin and the legacy roles are not offered. */
export const ASSIGNABLE_ROLES: AdminRole[] = [
  "TECHNICAL_ADMIN",
  "AI_OPERATIONS_ADMIN",
  "BILLING_FINANCE_ADMIN",
  "CUSTOMER_SUPPORT_ADMIN",
  "SECURITY_COMPLIANCE_ADMIN",
  "ANALYTICS_ADMIN",
  "GROWTH_ADMIN",
];

const ALL: Permission[] = [...PERMISSIONS];

export const ROLE_PERMISSIONS: Record<AdminRole, Permission[]> = {
  SUPER_ADMIN: ALL,
  TECHNICAL_ADMIN: ["analytics:read", "ai:read", "runtime:read", "runtime:write", "logs:read", "projects:read", "projects:write", "settings:read", "settings:write", "support:read", "cases:read", "cases:write", "caps:lower"],
  AI_OPERATIONS_ADMIN: ["analytics:read", "ai:read", "logs:read", "settings:read", "plans:write", "support:read", "cases:read", "kb:write", "caps:lower"],
  BILLING_FINANCE_ADMIN: ["analytics:read", "users:read", "users:write", "users:setplan", "billing:read", "billing:write", "credit:request", "credit:approve", "settings:read", "support:read", "support:write", "cases:read", "caps:lower"],
  CUSTOMER_SUPPORT_ADMIN: ["analytics:read", "users:read", "users:write", "runtime:read", "runtime:write", "logs:read", "projects:read", "fraud:read", "fraud:write", "support:read", "support:write", "cases:read", "cases:write", "kb:write"],
  SECURITY_COMPLIANCE_ADMIN: ["analytics:read", "users:read", "projects:read", "projects:write", "fraud:read", "fraud:write", "security:write", "audit:read", "logs:read", "support:read", "cases:read", "cases:write"],
  ANALYTICS_ADMIN: ["analytics:read", "users:read", "ai:read", "billing:read", "projects:read"],
  GROWTH_ADMIN: ["analytics:read", "users:read", "support:read", "outreach:send", "email:send"],
  // Legacy mappings (reproduce the old VIEWER/SUPPORT/ADMIN behaviour, plus the support inbox).
  VIEWER: ["analytics:read", "users:read", "ai:read", "runtime:read", "projects:read", "billing:read", "fraud:read", "support:read"],
  SUPPORT: ["analytics:read", "users:read", "users:write", "ai:read", "runtime:read", "runtime:write", "logs:read", "projects:read", "billing:read", "fraud:read", "fraud:write", "support:read", "support:write"],
  ADMIN: ALL,
};

/** Super admins (and the legacy ADMIN role, its equivalent) can only be managed outside the console. */
export function isSuperAdmin(roles: string[]): boolean {
  return roles.includes("SUPER_ADMIN") || roles.includes("ADMIN");
}

export function isAdminRole(s: string): s is AdminRole {
  return s in ROLE_PERMISSIONS;
}

/** Effective permissions for a set of role names (union). Unknown roles contribute nothing. */
export function permissionsForRoles(roles: string[]): Set<Permission> {
  const out = new Set<Permission>();
  for (const r of roles) if (isAdminRole(r)) for (const p of ROLE_PERMISSIONS[r]) out.add(p);
  return out;
}

export function hasPermission(perms: Set<Permission>, needed: Permission | Permission[]): boolean {
  const list = Array.isArray(needed) ? needed : [needed];
  return list.some((p) => perms.has(p));
}

/**
 * Per-role ceiling on direct credit adjustments (USD). Larger movements must go through the
 * Four-Eyes allocation flow. Roles not listed cannot adjust credit directly.
 */
export function creditLimitUsdForRoles(roles: string[]): number {
  const perms = permissionsForRoles(roles);
  if (!perms.has("users:write")) return 0;
  // Finance/super admins get the full ceiling; support-level roles get the smaller one.
  const high = roles.some((r) => r === "SUPER_ADMIN" || r === "ADMIN" || r === "BILLING_FINANCE_ADMIN");
  return high ? 1000 : 50;
}

/** The highest-privilege display label for a set of roles (for the console). */
export function primaryRole(roles: string[]): AdminRole | null {
  const order: AdminRole[] = [
    "SUPER_ADMIN",
    "ADMIN",
    "TECHNICAL_ADMIN",
    "BILLING_FINANCE_ADMIN",
    "SECURITY_COMPLIANCE_ADMIN",
    "AI_OPERATIONS_ADMIN",
    "CUSTOMER_SUPPORT_ADMIN",
    "SUPPORT",
    "ANALYTICS_ADMIN",
    "VIEWER",
  ];
  return order.find((r) => roles.includes(r)) ?? null;
}

// ───────────────────────── Departments ─────────────────────────
/**
 * Which team a staff member works in (separate from their role, which decides what they may do).
 * Support tickets belong to a department and can be handed to it, or to a person in it, with a note.
 */
export const DEPARTMENTS = ["support", "billing", "technical", "security", "trust_safety", "operations"] as const;
export type Department = (typeof DEPARTMENTS)[number];
export const DEPARTMENT_LABELS: Record<Department, string> = {
  support: "Customer support",
  billing: "Billing & payments",
  technical: "Technical / engineering",
  security: "Security",
  trust_safety: "Trust & safety",
  operations: "Operations & management",
};
export const DEPARTMENT_DESCRIPTIONS: Record<Department, string> = {
  support: "First line: questions, accounts, how-to, live chat.",
  billing: "Payments, refunds, invoices, plans and credits.",
  technical: "Bugs, broken builds, deploys, integrations, outages.",
  security: "Vulnerabilities, compromised accounts, data requests.",
  trust_safety: "Fraud, abuse reports, appeals and bans.",
  operations: "Escalations, approvals and anything the other teams can't close.",
};
/** The department a new ticket starts in, from its category. */
export function departmentForCategory(category: string): Department {
  if (category === "billing") return "billing";
  if (category === "bug" || category === "build" || category === "deploy" || category === "technical") return "technical";
  if (category === "security") return "security";
  if (category === "abuse" || category === "appeal") return "trust_safety";
  return "support";
}
export const isDepartment = (v: unknown): v is Department => (DEPARTMENTS as readonly unknown[]).includes(v);
