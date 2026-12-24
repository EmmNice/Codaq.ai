import { beforeEach, describe, expect, it, vi } from "vitest";

// Bachs and Secrets Manager are mocked: these tests cover who may connect, what is stored and what is returned.
const stored: { value: Record<string, unknown> } = { value: { signupHmacKey: "k", githubClientId: "gh" } };
const endpoints: { endpoint_id: string; url: string; enabled: boolean; event_types: string[] }[] = [];
const bachsCalls: string[] = [];
let listError: Error | null = null;

vi.mock("@aws-sdk/client-secrets-manager", () => {
  class GetSecretValueCommand {
    constructor(readonly input: unknown) {}
  }
  class PutSecretValueCommand {
    constructor(readonly input: { SecretString: string }) {}
  }
  class SecretsManagerClient {
    async send(cmd: unknown) {
      if (cmd instanceof PutSecretValueCommand) stored.value = JSON.parse(cmd.input.SecretString);
      return { SecretString: JSON.stringify(stored.value) };
    }
  }
  return { GetSecretValueCommand, PutSecretValueCommand, SecretsManagerClient };
});
vi.mock("../lib/bachs.js", async (orig) => {
  const real = await orig<typeof import("../lib/bachs.js")>();
  class Bachs {
    constructor(private readonly key: string) {}
    get mode() {
      return this.key.startsWith("sk_live_") ? "live" : "sandbox";
    }
    async listWebhookEndpoints() {
      bachsCalls.push("list");
      if (listError) throw listError;
      return { items: endpoints };
    }
    async createWebhookEndpoint(input: { url: string }) {
      bachsCalls.push(`create ${input.url}`);
      return { endpoint_id: "we_new", signing_secret: "whsec_new" };
    }
    async rotateWebhookSecret(id: string) {
      bachsCalls.push(`rotate ${id}`);
      return { endpoint_id: id, signing_secret: "whsec_rotated" };
    }
  }
  return { ...real, Bachs };
});
vi.mock("../lib/audit.js", () => ({ audit: vi.fn(async () => undefined), setAuditStaff: vi.fn() }));
vi.mock("../lib/notify.js", () => ({ notifyStaff: vi.fn(async () => undefined) }));
vi.mock("./session.js", () => ({ assertSessionActive: vi.fn(async () => undefined), markSessionRevoked: vi.fn(), clearSessionRevoked: vi.fn() }));
vi.mock("./staff-profile.js", async (orig) => ({ ...(await orig<typeof import("./staff-profile.js")>()), getStaffProfile: async (sub: string) => ({ sub, email: "staff@example.com", fullName: "Test Admin", departments: ["support"], createdAt: "", updatedAt: "" }) }));

process.env.PUBLIC_API_URL = "https://api.example.test/";
process.env.APP_SECRET_ARN = "arn:secret";
const { main } = await import("./handler.js");
const { audit } = await import("../lib/audit.js");
const { BachsError } = await import("../lib/bachs.js");
const { notifyStaff } = await import("../lib/notify.js");

function call(role: string, body: unknown) {
  const event = {
    routeKey: "PUT /v1/settings/payments",
    rawPath: "/v1/settings/payments",
    headers: {},
    pathParameters: {},
    queryStringParameters: {},
    body: JSON.stringify(body),
    isBase64Encoded: false,
    requestContext: { http: { method: "PUT", path: "/v1/settings/payments" }, authorizer: { jwt: { claims: { sub: "s1", email: "owner@codaq.test", "cognito:groups": `[${role}]` } } } },
  } as never;
  return (main(event) as Promise<{ statusCode: number; body: string }>).then((r) => ({ status: r.statusCode, body: JSON.parse(r.body || "{}") as Record<string, any> }));
}

const KEY = "sk_sandbox_abcdefgh1234";

describe("PUT /v1/settings/payments (connect Bachs)", () => {
  beforeEach(() => {
    stored.value = { signupHmacKey: "k", githubClientId: "gh" };
    endpoints.length = 0;
    bachsCalls.length = 0;
    listError = null;
    process.env.STAGE = "dev";
  });

  it("only super admins may connect (the key decides where every payment goes)", async () => {
    for (const role of ["TECHNICAL_ADMIN", "BILLING_FINANCE_ADMIN", "CUSTOMER_SUPPORT_ADMIN", "AI_OPERATIONS_ADMIN", "SECURITY_COMPLIANCE_ADMIN", "ANALYTICS_ADMIN", "VIEWER", "SUPPORT"]) {
      expect((await call(role, { secretKey: KEY, reason: "connect payments" })).status).toBe(403);
    }
    expect(bachsCalls).toEqual([]);
  });

  it("stores the key and a new webhook secret, keeps other secrets, and never returns the key", async () => {
    const res = await call("SUPER_ADMIN", { secretKey: KEY, reason: "connect payments" });
    expect(res.status).toBe(200);
    expect(bachsCalls).toEqual(["list", "create https://api.example.test/billing/webhook"]);
    expect(stored.value).toEqual({ signupHmacKey: "k", githubClientId: "gh", bachsSecretKey: KEY, bachsWebhookSecret: "whsec_new" });
    expect(JSON.stringify(res.body)).not.toContain(KEY);
    expect(JSON.stringify(res.body)).not.toContain("whsec_");
    expect(res.body).toMatchObject({ mode: "sandbox", keyEnding: "1234", webhook: { action: "created" } });
    const details = JSON.stringify(vi.mocked(audit).mock.calls.at(-1));
    expect(details).not.toContain(KEY);
    expect(details).toContain("CONNECT_BACHS");
  });

  it("a super admin can connect, and on-call staff are alerted with who did it (never the key)", async () => {
    vi.mocked(notifyStaff).mockClear();
    expect((await call("SUPER_ADMIN", { secretKey: KEY, reason: "set up payments" })).status).toBe(200);
    const [subject, message] = vi.mocked(notifyStaff).mock.calls[0]!;
    expect(subject).toContain("Bachs payment key connected");
    expect(message).toContain("owner@codaq.test (SUPER_ADMIN)");
    expect(message).toContain("ending 1234");
    expect(`${subject}${message}`).not.toContain(KEY);
  });

  it("rotates an existing endpoint instead of adding a second one, and reports missing events", async () => {
    endpoints.push({ endpoint_id: "we_1", url: "https://api.example.test/billing/webhook", enabled: true, event_types: ["checkout.completed"] });
    const res = await call("SUPER_ADMIN", { secretKey: KEY, reason: "rotate" });
    expect(bachsCalls).toEqual(["list", "rotate we_1"]);
    expect(stored.value.bachsWebhookSecret).toBe("whsec_rotated");
    expect(res.body.webhook.missingEvents).toContain("collection.succeeded");
  });

  it("refuses a sandbox key on production", async () => {
    process.env.STAGE = "prod";
    const res = await call("SUPER_ADMIN", { secretKey: KEY, reason: "connect payments" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("LIVE_KEY_REQUIRED");
    expect(stored.value.bachsSecretKey).toBeUndefined();
  });

  it("explains a key Bachs rejects and stores nothing", async () => {
    listError = new BachsError("Unauthorized", 401, "UNAUTHORIZED");
    const res = await call("SUPER_ADMIN", { secretKey: KEY, reason: "connect payments" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("BACHS_KEY_REJECTED");
    expect(stored.value.bachsSecretKey).toBeUndefined();
  });

  it("rejects something that isn't a secret key", async () => {
    expect((await call("SUPER_ADMIN", { secretKey: "pk_live_abcdefgh1234", reason: "oops" })).status).toBe(400);
    expect(bachsCalls).toEqual([]);
  });
});
