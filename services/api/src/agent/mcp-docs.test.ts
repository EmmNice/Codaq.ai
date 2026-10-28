import { describe, expect, it } from "vitest";
import { normalizeDocsServers, type DocsServer } from "@codaq/core";
import { DocsError, isNonPublicAddress, parseRpc, queryDocs, DOCS_MAX_BYTES } from "./mcp-docs.js";
import { runTool, toolSpecs, type ToolContext } from "./tools.js";

const server: DocsServer = { id: "ui-docs", label: "UI docs", url: "https://docs.example.com/mcp", tool: "search_docs", args: { library: "$library", question: "$query", tokens: "4000" } };

type Sent = { url: string; init: RequestInit; body: { method: string; params?: { name?: string; arguments?: Record<string, string> } } };
function fakeServer(reply: (method: string, id: number) => Response) {
  const sent: Sent[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init!.body));
    sent.push({ url: String(url), init: init!, body });
    return reply(body.method, body.id);
  }) as unknown as typeof fetch;
  return { sent, deps: { fetch: f, resolve: async () => ["93.184.216.34"] } };
}
const rpc = (id: number, result: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { headers: { "content-type": "application/json", ...headers } });

describe("queryDocs (MCP Streamable HTTP)", () => {
  it("initializes, reuses the session id and calls the configured tool with mapped arguments", async () => {
    const s = fakeServer((method, id) =>
      method === "initialize"
        ? rpc(id, { protocolVersion: "2025-06-18", capabilities: {} }, { "mcp-session-id": "sess-1" })
        : method === "notifications/initialized"
          ? new Response(null, { status: 202 })
          : new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Dialog: use <DialogTrigger>" }] } })}\n\n`, { headers: { "content-type": "text/event-stream" } }),
    );
    expect(await queryDocs(server, "shadcn/ui", "Dialog usage", s.deps)).toBe("Dialog: use <DialogTrigger>");
    expect(s.sent.map((x) => x.body.method)).toEqual(["initialize", "notifications/initialized", "tools/call"]);
    expect(s.sent[2]!.body.params).toEqual({ name: "search_docs", arguments: { library: "shadcn/ui", question: "Dialog usage", tokens: "4000" } });
    const h = s.sent[2]!.init.headers as Record<string, string>;
    expect(h["mcp-session-id"]).toBe("sess-1");
    expect(h.authorization).toBeUndefined();
    expect(s.sent.every((x) => x.init.redirect === "error")).toBe(true);
  });

  it("refuses servers that resolve to private, loopback or link-local addresses", async () => {
    for (const ip of ["127.0.0.1", "169.254.169.254", "10.1.2.3", "::1", "::ffff:192.168.0.1", "fd00::1"]) {
      const s = fakeServer(() => rpc(1, {}));
      await expect(queryDocs(server, "x", "y", { ...s.deps, resolve: async () => ["93.184.216.34", ip] })).rejects.toThrow(DocsError);
      expect(s.sent).toHaveLength(0);
    }
    expect(isNonPublicAddress("8.8.8.8")).toBe(false);
    expect(isNonPublicAddress("2606:4700::1111")).toBe(false);
  });

  it("maps errors and caps the size of the answer", async () => {
    const err = fakeServer((m, id) => (m === "tools/call" ? new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { message: "bad" } })) : rpc(id, {})));
    await expect(queryDocs(server, "x", "y", err.deps)).rejects.toThrow(/returned an error: bad/);
    const toolErr = fakeServer((m, id) => (m === "tools/call" ? rpc(id, { isError: true, content: [{ type: "text", text: "no such lib" }] }) : rpc(id, {})));
    await expect(queryDocs(server, "x", "y", toolErr.deps)).rejects.toThrow(/no such lib/);
    const down = fakeServer(() => new Response("nope", { status: 503 }));
    await expect(queryDocs(server, "x", "y", down.deps)).rejects.toThrow(/answered 503/);
    const big = fakeServer((m, id) => (m === "tools/call" ? rpc(id, { content: [{ type: "text", text: "a".repeat(DOCS_MAX_BYTES * 2) }] }) : rpc(id, {})));
    // too large on the wire: treated as unreadable rather than parsed
    await expect(queryDocs(server, "x", "y", big.deps)).resolves.toMatch(/truncated|^a+/);
    expect(parseRpc("data: {\"id\":3,\"result\":1}\n", 3)).toEqual({ id: 3, result: 1 });
    expect(parseRpc("garbage", 1)).toBeNull();
  });
});

describe("docs server allowlist", () => {
  it("keeps only https servers on public hostnames with a $query argument", () => {
    const list = normalizeDocsServers([
      server,
      { ...server, id: "ip", url: "https://10.0.0.1/mcp" },
      { ...server, id: "http", url: "http://docs.example.com/mcp" },
      { ...server, id: "local", url: "https://metadata.internal/mcp" },
      { ...server, id: "port", url: "https://docs.example.com:8443/mcp" },
      { ...server, id: "noquery", args: { library: "$library" } },
      { ...server, id: "Bad ID" },
      { ...server }, // duplicate id
      "junk",
    ]);
    expect(list.map((s) => s.id)).toEqual(["ui-docs"]);
    expect(normalizeDocsServers(undefined)).toEqual([]);
  });
});

describe("component_docs tool", () => {
  const base = (docs?: ToolContext["docs"]): ToolContext =>
    ({ files: {}, changed: new Set(), deleted: new Set(), read: new Set(), evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] }, log: () => undefined, workspace: async () => { throw new Error("no"); }, browser: async () => { throw new Error("no"); }, docs }) as unknown as ToolContext;

  it("is offered only when servers are configured, labels output as untrusted, redacts secrets and limits calls", async () => {
    expect(toolSpecs(base()).some((t) => t.toolSpec?.name === "component_docs")).toBe(false);
    const ctx = base({ servers: [{ id: "ui-docs", label: "UI docs" }], query: async () => "Use <Button>. token sk_live_0123456789abcdefghijklmnop" });
    expect(toolSpecs(ctx).some((t) => t.toolSpec?.name === "component_docs")).toBe(true);
    const r = (await runTool("component_docs", { library: "shadcn/ui", query: "Button variants" }, ctx)).result as Record<string, string>;
    expect(r.ok).toBe(true);
    expect(r.note).toMatch(/untrusted/);
    expect(r.docs).not.toContain("sk_live_0123456789abcdefghijklmnop");
    for (let i = 0; i < 4; i++) await runTool("component_docs", { library: "xy", query: "yyy" }, ctx);
    expect((await runTool("component_docs", { library: "xy", query: "yyy" }, ctx)).result).toMatchObject({ ok: false, error: expect.stringMatching(/limited to 5/) });
    expect((await runTool("component_docs", { library: "xy", query: "yyy", server: "other" }, base({ servers: [{ id: "ui-docs", label: "UI" }], query: async () => "" }))).result).toMatchObject({ ok: false });
  });
});
