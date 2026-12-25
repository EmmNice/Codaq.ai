import type { APIGatewayProxyWebsocketEventV2 } from "aws-lambda";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  process.env.TABLE_NAME = "test";
  return { role: "viewer", conns: ["conn-1"], writes: [] as Record<string, unknown>[], sent: [] as Record<string, unknown>[] };
});

vi.mock("../lib/db.js", async (orig) => ({
  ...(await orig<typeof import("../lib/db.js")>()),
  ddb: {
    send: async (c: { input: { Key?: { PK?: string }; Item?: Record<string, unknown> } }) => {
      if (c.input.Item) {
        m.writes.push(c.input.Item);
        return {};
      }
      if (c.input.Key?.PK?.startsWith("LIVE#")) return { Item: { sub: "owner-1", projectId: "p1", conns: m.conns } };
      return { Item: { sub: "user-1" } };
    },
  },
}));
vi.mock("../lib/ws.js", () => ({
  send: async (_c: string, msg: Record<string, unknown>) => (m.sent.push(msg), true),
  sendTo: async (_c: string, msg: Record<string, unknown>) => (m.sent.push(msg), true),
}));
vi.mock("../lib/workspaces.js", () => ({ projectAccess: async () => ({ role: m.role }) }));

const { message } = await import("./handlers.js");
const stop = () => message({ requestContext: { connectionId: "conn-1" }, body: JSON.stringify({ action: "stop", generationId: "gen-1" }) } as unknown as APIGatewayProxyWebsocketEventV2);

describe("stopping someone else's task", () => {
  beforeEach(() => {
    m.conns = ["conn-1"];
    m.writes.length = 0;
    m.sent.length = 0;
  });

  it("is allowed for a follower who can edit, on the owner's behalf", async () => {
    m.role = "developer";
    await stop();
    expect(m.writes).toEqual([expect.objectContaining({ sub: "owner-1", stoppedBy: "user-1" })]);
  });

  it("is refused for a viewer, and records nothing that could block the owner's Stop", async () => {
    m.role = "viewer";
    await stop();
    expect(m.writes).toEqual([]);
    expect(m.sent).toEqual([expect.objectContaining({ code: "ROLE_FORBIDDEN" })]);
  });

  it("is ignored from someone who isn't following the task", async () => {
    m.role = "developer";
    m.conns = [];
    await stop();
    expect(m.writes).toEqual([]);
    expect(m.sent).toEqual([]);
  });
});
