import { beforeEach, describe, expect, it, vi } from "vitest";

// The data layer is mocked: these tests cover routing, role checks and the account-separation rule.
const profiles = new Map<string, Record<string, unknown>>();
vi.mock("../lib/ledger.js", () => ({
  getProfile: vi.fn(async (sub: string) => profiles.get(sub) ?? null),
  adminAdjust: vi.fn(async () => undefined),
  getDayStats: vi.fn(async () => ({})),
  addStats: vi.fn(async () => undefined),
}));
vi.mock("../lib/audit.js", () => ({ audit: vi.fn(async () => undefined), setAuditStaff: vi.fn() }));
// Counters (per-person write limit, daily credit totals), in memory for the test.
const counters = vi.hoisted(() => new Map<string, number>());
vi.mock("../lib/rate.js", () => ({
  MINUTE: 60_000,
  HOUR: 3_600_000,
  DAY: 86_400_000,
  hit: vi.fn(async (kind: string, key: string, _w: number, by = 1) => {
    const k = `${kind}#${key}`;
    const v = (counters.get(k) ?? 0) + by;
    counters.set(k, v);
    return v;
  }),
}));
vi.mock("./session.js", () => ({ assertSessionActive: vi.fn(async () => undefined), markSessionRevoked: vi.fn(async () => undefined), clearSessionRevoked: vi.fn(async () => undefined) }));
vi.mock("./staff-profile.js", async (orig) => ({ ...(await orig<typeof import("./staff-profile.js")>()), getStaffProfile: async (sub: string) => ({ sub, email: "staff@example.com", fullName: "Test Admin", departments: ["support"], createdAt: "", updatedAt: "" }) }));

const { main } = await import("./handler.js");
const { ADMIN_ROUTES } = await import("./routes.js");
const { adminAdjust } = await import("../lib/ledger.js");

type Role = string;

function event(routeKey: string, role: Role | null, body?: unknown, opts: { email?: string; params?: Record<string, string> } = {}) {
  const [method, path] = routeKey.split(" ");
  return {
    routeKey,
    rawPath: path,
    headers: {},
    pathParameters: opts.params ?? {},
    queryStringParameters: {},
    body: body ? JSON.stringify(body) : undefined,
    isBase64Encoded: false,
    requestContext: {
      http: { method, path },
      authorizer: { jwt: { claims: { sub: "staff-1", email: opts.email ?? "staff@codaq.test", ...(role ? { "cognito:groups": `[${role}]` } : {}) } } },
    },
  } as never;
}

async function call(routeKey: string, role: Role | null, body?: unknown, opts?: Parameters<typeof event>[3]) {
  const res = (await main(event(routeKey, role, body, opts))) as { statusCode: number; body: string };
  return { status: res.statusCode, body: JSON.parse(res.body || "{}") as Record<string, any> };
}

beforeEach(() => {
  profiles.clear();
  vi.mocked(adminAdjust).mockClear();
});

describe("Admin API routing and roles", () => {
  it("declares every route once", () => {
    const keys = ADMIN_ROUTES.map(([m, p]) => `${m} ${p}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("rejects staff tokens without a role", async () => {
    expect((await call("GET /v1/me", null)).status).toBe(403);
  });

  it.each([
    ["PUT /v1/settings", "SUPPORT"],
    ["GET /v1/settings", "SUPPORT"],
    ["GET /v1/audit", "SUPPORT"],
    ["POST /v1/security/block-ip", "SUPPORT"],
    ["POST /v1/security/unblock-ip", "SUPPORT"],
    ["POST /v1/projects/{sub}/{projectId}/unpublish", "SUPPORT"],
    ["POST /v1/runs/{sub}/{runId}/stop", "VIEWER"],
    ["GET /v1/logs", "VIEWER"],
    ["POST /v1/users/{sub}/actions", "VIEWER"],
    ["POST /v1/fraud/{alertId}/resolve", "VIEWER"],
    // Credit allocation (Four-Eyes): legacy SUPPORT lacks credit:request/approve.
    ["GET /v1/credit-requests", "SUPPORT"],
    ["POST /v1/credit-requests", "SUPPORT"],
    ["POST /v1/credit-requests/{id}/approve", "SUPPORT"],
    ["POST /v1/credit-requests/{id}/reject", "SUPPORT"],
    ["POST /v1/credit-requests/{id}/revoke", "SUPPORT"],
    // Staff & access management requires staff:manage (SUPER_ADMIN only).
    ["GET /v1/staff", "SUPPORT"],
    ["POST /v1/staff/invite", "SUPPORT"],
    ["POST /v1/staff/{sub}/role", "SUPPORT"],
    ["POST /v1/staff/{sub}/revoke", "SUPPORT"],
    // Enterprise roles are least-privilege: each is blocked from other roles' write actions.
    ["POST /v1/staff/invite", "BILLING_FINANCE_ADMIN"], // only Super Admin manages staff
    ["POST /v1/staff/invite", "SECURITY_COMPLIANCE_ADMIN"],
    ["PUT /v1/settings", "ANALYTICS_ADMIN"], // read-only role
    ["POST /v1/users/{sub}/actions", "ANALYTICS_ADMIN"],
    ["PUT /v1/settings", "AI_OPERATIONS_ADMIN"],
    ["POST /v1/credit-requests", "CUSTOMER_SUPPORT_ADMIN"], // not a finance role
    ["POST /v1/security/block-ip", "BILLING_FINANCE_ADMIN"],
    ["POST /v1/credit-requests/{id}/approve", "ANALYTICS_ADMIN"],
    ["PUT /v1/settings", "SECURITY_COMPLIANCE_ADMIN"],
  ] as const)("%s is forbidden for %s", async (route, role) => {
    const r = await call(route, role, { reason: "testing access" }, { params: { sub: "u1", projectId: "p1", runId: "r1", alertId: "a1", id: "cr1" } });
    expect(r.status).toBe(403);
  });

  it("returns 404 for unknown routes", async () => {
    expect((await call("GET /v1/nope", "ADMIN")).status).toBe(404);
  });

  it("requires a reason for changes", async () => {
    profiles.set("u1", { sub: "u1", email: "c@x.test", canonicalEmail: "c@x.test", status: "ACTIVE", plan: "FREE", balanceMicro: 0 });
    const r = await call("POST /v1/users/{sub}/actions", "ADMIN", { action: "ADJUST_CREDITS", amountUsd: 5, reason: "" }, { params: { sub: "u1" } });
    expect(r.status).toBe(400);
    expect(adminAdjust).not.toHaveBeenCalled();
  });
});

describe("staff and customer accounts are separate", () => {
  it("blocks staff from changing the customer account registered to their own email", async () => {
    profiles.set("cust-9", { sub: "cust-9", email: "Itz.Me+codaq@gmail.com", canonicalEmail: "itzme@gmail.com", status: "ACTIVE", plan: "FREE", balanceMicro: 0 });
    const r = await call(
      "POST /v1/users/{sub}/actions",
      "ADMIN",
      { action: "ADJUST_CREDITS", amountUsd: 100, reason: "giving myself credit" },
      { params: { sub: "cust-9" }, email: "itzme@gmail.com" },
    );
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("OWN_CUSTOMER_ACCOUNT");
    expect(adminAdjust).not.toHaveBeenCalled();
  });

  it("allows the same action on someone else's account", async () => {
    profiles.set("cust-2", { sub: "cust-2", email: "other@example.com", canonicalEmail: "other@example.com", status: "ACTIVE", plan: "FREE", balanceMicro: 0 });
    const r = await call("POST /v1/users/{sub}/actions", "ADMIN", { action: "ADJUST_CREDITS", amountUsd: 5, reason: "support ticket" }, { params: { sub: "cust-2" }, email: "itzme@gmail.com" });
    expect(r.status).toBe(200);
    expect(adminAdjust).toHaveBeenCalledOnce();
  });

  it("small adjustments can't be repeated past a daily total (Four-Eyes for more)", async () => {
    counters.clear();
    vi.mocked(adminAdjust).mockClear();
    profiles.set("cust-4", { sub: "cust-4", email: "c@d.test", canonicalEmail: "c@d.test", status: "ACTIVE", plan: "FREE", balanceMicro: 0 });
    const give = () => call("POST /v1/users/{sub}/actions", "SUPPORT", { action: "ADJUST_CREDITS", amountUsd: 40, reason: "goodwill" }, { params: { sub: "cust-4" } });
    expect((await give()).status).toBe(200);
    const second = await give();
    expect(second.status).toBe(403);
    expect(second.body.error).toBe("DAILY_LIMIT");
    expect(adminAdjust).toHaveBeenCalledOnce();
  });

  it("enforces SUPPORT's credit limit", async () => {
    profiles.set("cust-3", { sub: "cust-3", email: "a@b.test", canonicalEmail: "a@b.test", status: "ACTIVE", plan: "FREE", balanceMicro: 0 });
    const r = await call("POST /v1/users/{sub}/actions", "SUPPORT", { action: "ADJUST_CREDITS", amountUsd: 51, reason: "too much" }, { params: { sub: "cust-3" } });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("OVER_LIMIT");
  });
});
