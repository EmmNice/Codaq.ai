import { describe, expect, it } from "vitest";

process.env.TABLE_NAME = "test";
const { resolveRoute } = await import("./handler.js");

const event = (method: string, rawPath: string, routeKey = "ANY /v1/{proxy+}") =>
  ({ routeKey, rawPath, pathParameters: { proxy: rawPath.slice(4) }, requestContext: { http: { method } } }) as unknown as Parameters<typeof resolveRoute>[0];

describe("admin routing behind the catch-all route", () => {
  it("matches fixed and parameterised paths", () => {
    expect(resolveRoute(event("GET", "/v1/overview"))).toEqual({ key: "GET /v1/overview", params: {} });
    expect(resolveRoute(event("POST", "/v1/subscriptions/abc-123/actions"))).toEqual({ key: "POST /v1/subscriptions/{sub}/actions", params: { sub: "abc-123" } });
    expect(resolveRoute(event("DELETE", "/v1/knowledge/a1b2"))).toEqual({ key: "DELETE /v1/knowledge/{articleId}", params: { articleId: "a1b2" } });
    expect(resolveRoute(event("GET", "/v1/runs/u1/r1/logs"))?.params).toEqual({ sub: "u1", runId: "r1" });
  });
  it("tells methods apart and refuses unknown paths", () => {
    expect(resolveRoute(event("PUT", "/v1/plans/models"))?.key).toBe("PUT /v1/plans/models");
    expect(resolveRoute(event("GET", "/v1/plans/models"))).toBeNull();
    expect(resolveRoute(event("GET", "/v1/nope"))).toBeNull();
    expect(resolveRoute(event("GET", "/v1/users/a/b"))).toBeNull();
  });
  it("decodes path parameters (alert ids contain #)", () => {
    expect(resolveRoute(event("POST", "/v1/fraud/2026-10-24T00%3A00%23x/resolve"))?.params).toEqual({ alertId: "2026-10-24T00:00#x" });
  });
});
