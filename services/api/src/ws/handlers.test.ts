import type { APIGatewayProxyWebsocketEventV2 } from "aws-lambda";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  sent: [] as Record<string, unknown>[],
  pending: null as null | { sub: string; ownerSub: string; projectId: string; name: string; status: "pending" },
  saved: [] as unknown[][],
  resolved: [] as unknown[][],
  hits: 0,
}));
vi.mock("../lib/db.js", async (orig) => ({ ...(await orig<typeof import("../lib/db.js")>()), ddb: { send: async () => ({ Item: { sub: "user-1" } }) } }));
vi.mock("../lib/ws.js", () => ({ send: async (_c: string, msg: Record<string, unknown>) => (m.sent.push(msg), true) }));
vi.mock("../lib/rate.js", () => ({ MINUTE: 60_000, HOUR: 3_600_000, hit: async () => ++m.hits, slidingHit: async () => 1 }));
vi.mock("../lib/audit.js", () => ({ audit: async () => undefined, fraudAlert: async () => undefined }));
vi.mock("../lib/interaction.js", () => ({
  putSteer: async () => undefined,
  putDecision: async () => undefined,
  // The real one returns the record only if it is the caller's and still pending.
  pendingSecretRequest: async (sub: string) => (m.pending?.sub === sub ? m.pending : null),
  resolveSecretRequest: async (...a: unknown[]) => void m.resolved.push(a),
}));
vi.mock("../lib/project-env.js", async (orig) => ({ ...(await orig<typeof import("../lib/project-env.js")>()), setProjectVar: async (...a: unknown[]) => void m.saved.push(a) }));

process.env.TABLE_NAME = "test";
const { message, Secret } = await import("./handlers.js");

const event = (body: unknown) => ({ requestContext: { connectionId: "conn-1" }, body: JSON.stringify(body) }) as unknown as APIGatewayProxyWebsocketEventV2;
const msg = (value: string | null) => ({ action: "secret", generationId: "gen-1", requestId: "req-0001", value });

beforeEach(() => {
  m.sent = [];
  m.saved = [];
  m.resolved = [];
  m.hits = 0;
  m.pending = { sub: "user-1", ownerSub: "owner-1", projectId: "proj-1", name: "STRIPE_SECRET_KEY", status: "pending" };
});

describe("secret message validation", () => {
  it("accepts a value or null (skip), nothing else", () => {
    expect(Secret.safeParse(msg("sk_test_123")).success).toBe(true);
    expect(Secret.safeParse(msg(null)).success).toBe(true);
    expect(Secret.safeParse(msg("")).success).toBe(false);
    expect(Secret.safeParse(msg("x".repeat(8001))).success).toBe(false);
    expect(Secret.safeParse({ ...msg("v"), requestId: "../x" }).success).toBe(false);
    expect(Secret.safeParse({ action: "secret", generationId: "gen-1", requestId: "req-0001" }).success).toBe(false);
  });
});

describe("secret message handling", () => {
  it("stores the value in the owner's project env, then marks the request saved", async () => {
    await message(event(msg("sk_test_abcdefghijklmnop")));
    expect(m.saved).toEqual([["owner-1", "proj-1", "STRIPE_SECRET_KEY", "sk_test_abcdefghijklmnop"]]);
    expect(m.resolved).toEqual([["user-1", "gen-1", "req-0001", "saved"]]);
    expect(m.sent).toEqual([]);
  });

  it("skip stores nothing", async () => {
    await message(event(msg(null)));
    expect(m.saved).toEqual([]);
    expect(m.resolved).toEqual([["user-1", "gen-1", "req-0001", "skipped"]]);
  });

  it("does nothing for someone else's (or an answered) request", async () => {
    m.pending = { ...m.pending!, sub: "someone-else" };
    await message(event(msg("sk_test_abcdefghijklmnop")));
    expect(m.saved).toEqual([]);
    expect(m.resolved).toEqual([]);
    expect(m.sent[0]).toMatchObject({ type: "notice", requestId: "req-0001" });
  });

  it("rejects an invalid value without echoing it back", async () => {
    await message(event(msg("x".repeat(8001))));
    expect(m.saved).toEqual([]);
    expect(m.sent[0]?.type).toBe("notice");
    expect(JSON.stringify(m.sent)).not.toContain("xxxx");
  });

  it("is rate limited", async () => {
    m.hits = 20;
    await message(event(msg("sk_test_abcdefghijklmnop")));
    expect(m.saved).toEqual([]);
    expect(String(m.sent[0]?.message)).toMatch(/Too many/);
  });
});
