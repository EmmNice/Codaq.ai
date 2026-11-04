import { afterEach, describe, expect, it, vi } from "vitest";
import { requiredEnvVars } from "./env-vars.js";
import { PROVIDERS, ProviderError } from "./providers.js";

afterEach(() => vi.unstubAllGlobals());

describe("required environment variables", () => {
  it("reads .env.example with comments and finds variables used in code", () => {
    const vars = requiredEnvVars({
      ".env.example": "# Stripe secret key from dashboard.stripe.com\nSTRIPE_SECRET_KEY=\nDATABASE_URL=postgres://user:pass@host/db\n",
      "server/index.js": "const k = process.env.STRIPE_SECRET_KEY; const r = process.env.RESEND_API_KEY; const p = process.env.PORT;",
      "src/api.js": "fetch(import.meta.env.VITE_API_URL)",
      "app/main.py": 'os.environ["OPENAI_API_KEY"]',
    });
    expect(vars.map((v) => v.key)).toEqual(["DATABASE_URL", "OPENAI_API_KEY", "RESEND_API_KEY", "STRIPE_SECRET_KEY", "VITE_API_URL"]);
    expect(vars.find((v) => v.key === "STRIPE_SECRET_KEY")).toMatchObject({ source: ".env.example", hint: "Stripe secret key from dashboard.stripe.com" });
    expect(vars.find((v) => v.key === "RESEND_API_KEY")?.source).toBe("code");
  });
});

/** Records every provider API call and answers from a route table. */
function mockApi(routes: Record<string, (body: unknown) => unknown>) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
      calls.push({ method, url, body });
      const key = Object.keys(routes).find((k) => `${method} ${url}`.startsWith(k));
      if (!key) return new Response(JSON.stringify({ error: { message: "not found" } }), { status: 404 });
      return new Response(JSON.stringify(routes[key]!(body)), { status: 200 });
    }),
  );
  return calls;
}

const input = {
  token: "tok_1234567890",
  name: "coffee-shop-abc123",
  files: { "package.json": JSON.stringify({ scripts: { build: "vite build" } }), "src/main.jsx": "x" },
  staticHtml: "<!doctype html><html><body>hi</body></html>",
  env: { STRIPE_SECRET_KEY: "sk_test_1" },
};

describe("Vercel", () => {
  it("creates the project, sets env vars, then deploys the source", async () => {
    const calls = mockApi({
      "POST https://api.vercel.com/v11/projects": () => ({ id: "prj_1" }),
      "POST https://api.vercel.com/v10/projects/prj_1/env": () => ({}),
      "POST https://api.vercel.com/v13/deployments": () => ({ id: "dpl_1", alias: ["coffee-shop-abc123.vercel.app"] }),
    });
    const r = await PROVIDERS.vercel.deploy(input);
    expect(r).toMatchObject({ url: "https://coffee-shop-abc123.vercel.app", providerProjectId: "prj_1", mode: "source" });
    expect(calls.map((c) => c.url.replace("https://api.vercel.com", ""))).toEqual(["/v11/projects", "/v10/projects/prj_1/env?upsert=true", "/v13/deployments"]);
    expect((calls[1]!.body as { key: string; type: string }[])[0]).toMatchObject({ key: "STRIPE_SECRET_KEY", type: "encrypted" });
    expect((calls[2]!.body as { files: unknown[] }).files).toHaveLength(2);
  });

  it("deploys the static build when there is no build script", async () => {
    const calls = mockApi({
      "POST https://api.vercel.com/v13/deployments": () => ({ id: "dpl_2" }),
    });
    const r = await PROVIDERS.vercel.deploy({ ...input, files: { "src/App.jsx": "x" }, env: {}, existingId: "prj_9" });
    expect(r.mode).toBe("static");
    expect((calls[0]!.body as { files: { file: string }[] }).files.map((f) => f.file)).toEqual(["index.html"]);
  });

  it("turns a 401 into a clear token error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    await expect(PROVIDERS.vercel.verify("bad")).rejects.toBeInstanceOf(ProviderError);
    await expect(PROVIDERS.vercel.verify("bad")).rejects.toThrow(/^Vercel rejected the token/);
  });

  it("accepts a personal token via /v2/user", async () => {
    const calls = mockApi({ "GET https://api.vercel.com/v2/user": () => ({ user: { username: "ada" } }) });
    expect(await PROVIDERS.vercel.verify("tok")).toEqual({ account: "ada" });
    expect(calls).toHaveLength(1);
  });

  it("falls back to /v2/teams for a team-scoped token", async () => {
    // /v2/user is unrouted, so it answers 404 "not found" like Vercel's "User not found".
    const calls = mockApi({ "GET https://api.vercel.com/v2/teams": () => ({ teams: [{ id: "team_1", slug: "acme", name: "Acme" }] }) });
    expect(await PROVIDERS.vercel.verify("tok")).toEqual({ account: "acme", teamId: "team_1" });
    expect(calls.map((c) => c.url)).toEqual(["https://api.vercel.com/v2/user", "https://api.vercel.com/v2/teams"]);
  });

  it("rejects the token when the team fallback is refused too", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response("{}", { status: url.endsWith("/v2/user") ? 404 : 403 })));
    await expect(PROVIDERS.vercel.verify("bad")).rejects.toThrow(/^Vercel rejected the token/);
  });

  it("appends teamId to every deploy call for a team token", async () => {
    // Project creation conflicts, so the name lookup (GET /v9/projects) is covered too.
    const calls: { method: string; url: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method ?? "GET";
        calls.push({ method, url });
        if (method === "POST" && url.includes("/v11/projects")) return new Response(JSON.stringify({ error: { message: "exists" } }), { status: 409 });
        if (url.includes("/v9/projects/")) return Response.json({ id: "prj_1" });
        if (url.includes("/v13/deployments")) return Response.json({ id: "dpl_1" });
        return Response.json({});
      }),
    );
    await PROVIDERS.vercel.deploy({ ...input, teamId: "team_1" });
    expect(calls.map((c) => `${c.method} ${c.url.replace("https://api.vercel.com", "")}`)).toEqual([
      "POST /v11/projects?teamId=team_1",
      "GET /v9/projects/coffee-shop-abc123?teamId=team_1",
      "POST /v10/projects/prj_1/env?upsert=true&teamId=team_1",
      "POST /v13/deployments?teamId=team_1",
    ]);
  });
});

describe("Railway", () => {
  it("creates project, service and variables", async () => {
    const queries: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const { query } = JSON.parse(String(init.body));
        queries.push(query);
        if (query.includes("projectCreate")) return Response.json({ data: { projectCreate: { id: "p1", environments: { edges: [{ node: { id: "e1", name: "production" } }] } } } });
        if (query.includes("serviceCreate")) return Response.json({ data: { serviceCreate: { id: "s1" } } });
        return Response.json({ data: { variableCollectionUpsert: true } });
      }),
    );
    const r = await PROVIDERS.railway.deploy(input);
    expect(r).toMatchObject({ providerProjectId: "p1", mode: "setup-only" });
    expect(queries).toHaveLength(3);
    expect(queries[2]).toContain("variableCollectionUpsert");
  });

  it("creates the project in the token's workspace", async () => {
    const inputs: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const { query, variables } = JSON.parse(String(init.body));
        if (query.includes("projectCreate")) {
          inputs.push(variables.input);
          return Response.json({ data: { projectCreate: { id: "p1", environments: { edges: [{ node: { id: "e1", name: "production" } }] } } } });
        }
        return Response.json({ data: { serviceCreate: { id: "s1" } } });
      }),
    );
    await PROVIDERS.railway.deploy({ ...input, env: {}, teamId: "ws_1" });
    expect(inputs).toEqual([{ name: input.name, workspaceId: "ws_1" }]);
  });
});

/** Answers Railway GraphQL by the first matching query fragment; unmatched queries are Not Authorized. */
function mockRailway(answers: Record<string, unknown>, projectTokenAnswer?: unknown) {
  const seen: { query: string; projectHeader: boolean }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const { query } = JSON.parse(String(init.body));
      const headers = init.headers as Record<string, string>;
      const projectHeader = "project-access-token" in headers;
      seen.push({ query, projectHeader });
      const notAuthorized = Response.json({ data: null, errors: [{ message: "Not Authorized", extensions: { code: "INTERNAL_SERVER_ERROR" } }] });
      if (projectHeader) return projectTokenAnswer ? Response.json({ data: projectTokenAnswer }) : notAuthorized;
      const key = Object.keys(answers).find((k) => query.includes(k));
      return key ? Response.json({ data: answers[key] }) : notAuthorized;
    }),
  );
  return seen;
}

describe("Railway token verification", () => {
  it("accepts an account token via me", async () => {
    const seen = mockRailway({ "me {": { me: { email: "ada@example.com", name: "Ada" } } });
    expect(await PROVIDERS.railway.verify("tok")).toEqual({ account: "ada@example.com" });
    expect(seen).toHaveLength(1);
  });

  it("falls back to the token's workspace for a workspace token", async () => {
    const seen = mockRailway({ "apiToken {": { apiToken: { workspaces: [{ id: "ws_1", name: "Acme" }] } } });
    expect(await PROVIDERS.railway.verify("tok")).toEqual({ account: "Acme", teamId: "ws_1" });
    expect(seen.map((s) => s.query)).toEqual(["query { me { email name } }", "query { apiToken { workspaces { id name } } }"]);
  });

  it("explains that a project token can't be used", async () => {
    const seen = mockRailway({}, { projectToken: { projectId: "p1", environmentId: "e1" } });
    const err = await PROVIDERS.railway.verify("tok").catch((e: ProviderError) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ status: 401, message: "That's a project token. Create an account or workspace token at railway.com/account/tokens." });
    expect(seen.at(-1)).toMatchObject({ projectHeader: true });
  });

  it("rejects a token that works nowhere", async () => {
    mockRailway({});
    await expect(PROVIDERS.railway.verify("bad")).rejects.toThrow(/^Railway rejected the token/);
  });
});
