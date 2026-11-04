import { describe, expect, it } from "vitest";
import { AWS_DOCS_ENDPOINT, AWS_DOCS_MAX_CALLS, involvesAws, readableUrl, readAwsDoc, searchAwsDocs } from "./aws-docs.js";
import { DocsError } from "./mcp-docs.js";
import { runTool, toolSpecs, type ToolContext } from "./tools.js";

type Sent = { url: string; body: { method: string; params?: { name?: string; arguments?: Record<string, unknown> } } };
/** A fake MCP server: answers tools/call with `text` as the tool's text content. */
function fakeServer(text: string) {
  const sent: Sent[] = [];
  const fetch = (async (url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init!.body));
    sent.push({ url: String(url), body });
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    const result = body.method === "tools/call" ? { content: [{ type: "text", text }] } : { protocolVersion: "2025-06-18", capabilities: {} };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), { headers: { "content-type": "application/json" } });
  }) as unknown as typeof globalThis.fetch;
  return { sent, deps: { fetch, resolve: async () => ["52.94.236.248"] } };
}
const wrap = (result: unknown[]) => JSON.stringify({ content: { result } });

describe("involvesAws", () => {
  it("is true when the request or the dependencies involve AWS", () => {
    expect(involvesAws({}, "Upload photos to my S3 bucket")).toBe(true);
    expect(involvesAws({}, "Use DynamoDB for the orders")).toBe(true);
    expect(involvesAws({ "package.json": JSON.stringify({ dependencies: { "@aws-sdk/client-s3": "^3" } }) }, "add a page")).toBe(true);
    expect(involvesAws({ "web/package.json": JSON.stringify({ devDependencies: { "aws-cdk-lib": "2" } }) }, "add a page")).toBe(true);
    expect(involvesAws({ "requirements.txt": "flask==3\nboto3>=1.34\n" }, "add a page")).toBe(true);
    expect(involvesAws({ "go.mod": "require github.com/aws/aws-sdk-go-v2 v1.30.0" }, "add a page")).toBe(true);
  });

  it("is false for apps and requests that don't use AWS", () => {
    expect(involvesAws({ "package.json": JSON.stringify({ dependencies: { react: "19", stripe: "17" } }) }, "Add a pricing page")).toBe(false);
    expect(involvesAws({ "package.json": "{ not json" }, "Make the header blue")).toBe(false);
    expect(involvesAws({ "requirements.txt": "flask==3\n" }, "Why is my login slow?")).toBe(false);
    // "laws" and "draws" aren't AWS
    expect(involvesAws({}, "A page about tax laws that draws a chart")).toBe(false);
  });
});

describe("readableUrl", () => {
  it("accepts AWS documentation pages only", () => {
    expect(readableUrl("https://docs.aws.amazon.com/AmazonS3/latest/userguide/x.html")).toBe("https://docs.aws.amazon.com/AmazonS3/latest/userguide/x.html");
    expect(readableUrl("https://repost.aws/knowledge-center/s3-cors")).not.toBeNull();
    for (const bad of ["http://docs.aws.amazon.com/x", "https://example.com/x", "https://aws.amazon.com/marketplace/x", "https://repost.aws/questions/1", "https://docs.aws.amazon.com.evil.com/x", "https://u:p@docs.aws.amazon.com/x", "not a url"]) {
      expect(readableUrl(bad)).toBeNull();
    }
  });
});

describe("searchAwsDocs and readAwsDoc", () => {
  it("calls the fixed AWS endpoint and returns short, readable results", async () => {
    const s = fakeServer(wrap([{ title: "Uploading with presigned URLs", url: "https://docs.aws.amazon.com/a.html", context: "x".repeat(2000) }]));
    const out = await searchAwsDocs("presigned upload", s.deps);
    expect(s.sent.every((x) => x.url.startsWith(AWS_DOCS_ENDPOINT))).toBe(true);
    expect(s.sent.at(-1)!.body.params).toEqual({ name: "aws___search_documentation", arguments: { search_phrase: "presigned upload", limit: 4 } });
    expect(out).toContain("1. Uploading with presigned URLs\nhttps://docs.aws.amazon.com/a.html");
    expect(out.length).toBeLessThan(900);
    expect(await searchAwsDocs("nothing", fakeServer(wrap([])).deps)).toBe("(no results)");
  });

  it("reads a page, and refuses other sites without calling the server", async () => {
    const s = fakeServer(wrap([{ status: "SUCCESS", url: "https://docs.aws.amazon.com/a.html", content: "Page text" }]));
    expect(await readAwsDoc("https://docs.aws.amazon.com/a.html", 8000, s.deps)).toBe("Page text");
    expect(s.sent.at(-1)!.body.params!.arguments).toEqual({ requests: [{ url: "https://docs.aws.amazon.com/a.html", max_length: 8000, start_index: 8000 }] });
    const none = fakeServer("");
    await expect(readAwsDoc("https://example.com/a", 0, none.deps)).rejects.toThrow(DocsError);
    expect(none.sent).toHaveLength(0);
  });

  it("turns the server's error messages into errors", async () => {
    await expect(searchAwsDocs("x y z", fakeServer(JSON.stringify({ errorMessage: "rate limited" })).deps)).rejects.toThrow(/rate limited/);
    await expect(searchAwsDocs("x y z", fakeServer("<html>").deps)).rejects.toThrow(/unreadable/);
    await expect(readAwsDoc("https://docs.aws.amazon.com/a.html", 0, fakeServer(wrap([{ status: "NOT_FOUND" }])).deps)).rejects.toThrow(/couldn't be read/);
  });
});

describe("aws_docs tool", () => {
  const base = (awsDocs?: ToolContext["awsDocs"]): ToolContext =>
    ({ files: {}, changed: new Set(), deleted: new Set(), read: new Set(), evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] }, log: () => undefined, workspace: async () => { throw new Error("no"); }, browser: async () => { throw new Error("no"); }, awsDocs }) as unknown as ToolContext;
  const offered = (ctx: ToolContext) => toolSpecs(ctx).some((t) => t.toolSpec?.name === "aws_docs");

  it("is offered only when AWS docs are set up for the task", () => {
    expect(offered(base())).toBe(false);
    expect(offered(base({ search: async () => "", read: async () => "" }))).toBe(true);
  });

  it("searches or reads, labels output as untrusted, redacts secrets and limits calls", async () => {
    const calls: string[] = [];
    const ctx = base({ search: async (q) => (calls.push(`search:${q}`), "Use PutObject. key AKIAIOSFODNN7EXAMPLE"), read: async (u, i) => (calls.push(`read:${u}:${i ?? 0}`), "page") });
    const r = (await runTool("aws_docs", { query: "s3 upload" }, ctx)).result as Record<string, string>;
    expect(r).toMatchObject({ ok: true, source: "AWS documentation" });
    expect(r.note).toMatch(/untrusted/);
    expect(r.docs).not.toContain("AKIAIOSFODNN7EXAMPLE");
    await runTool("aws_docs", { url: "https://docs.aws.amazon.com/a.html", startIndex: 8000 }, ctx);
    expect(calls).toEqual(["search:s3 upload", "read:https://docs.aws.amazon.com/a.html:8000"]);
    for (let i = 2; i < AWS_DOCS_MAX_CALLS; i++) await runTool("aws_docs", { query: "more" }, ctx);
    expect((await runTool("aws_docs", { query: "one too many" }, ctx)).result).toMatchObject({ ok: false, error: expect.stringMatching(/limited to 6/) });
  });

  it("needs exactly one of query and url", async () => {
    const ctx = base({ search: async () => "x", read: async () => "x" });
    for (const input of [{}, { query: "s3 upload", url: "https://docs.aws.amazon.com/a.html" }]) {
      expect((await runTool("aws_docs", input, ctx)).result).toMatchObject({ ok: false });
    }
  });
});
