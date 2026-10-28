import { describe, expect, it } from "vitest";
import { fetchFigmaFrame, figmaGet, FigmaError, FIGMA_MAX_BYTES, verifyFigmaToken } from "./figma.js";

type Call = { url: string; init?: RequestInit };
function fake(responses: (url: string) => Response | Promise<Response>) {
  const calls: Call[] = [];
  return {
    calls,
    deps: {
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        return responses(String(url));
      }) as typeof fetch,
    },
  };
}
const json = (v: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json", ...headers } });

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof FigmaError ? `${e.code}:${e.status}` : `other:${(e as Error).message}`;
  }
}

describe("Figma adapter", () => {
  it("sends the token only to api.figma.com, refuses redirects, and verifies the account", async () => {
    const f = fake(() => json({ handle: "ada", email: "a@x.io" }));
    expect(await verifyFigmaToken("figd_secret", f.deps)).toEqual({ account: "ada" });
    expect(f.calls[0]!.url).toBe("https://api.figma.com/v1/me");
    expect((f.calls[0]!.init!.headers as Record<string, string>)["X-Figma-Token"]).toBe("figd_secret");
    expect(f.calls[0]!.init!.redirect).toBe("error");
  });

  it("maps Figma errors to user errors", async () => {
    for (const [status, expected] of [
      [403, "FIGMA_TOKEN_REJECTED:400"],
      [401, "FIGMA_TOKEN_REJECTED:400"],
      [404, "FIGMA_NOT_FOUND:404"],
      [429, "FIGMA_RATE_LIMITED:429"],
      [500, "FIGMA_UNAVAILABLE:502"],
    ] as const) {
      expect(await code(figmaGet("t", "/me", fake(() => json({}, status)).deps))).toBe(expected);
    }
    const down = { fetch: (async () => Promise.reject(new Error("timeout"))) as unknown as typeof fetch };
    expect(await code(figmaGet("t", "/me", down))).toBe("FIGMA_UNAVAILABLE:502");
    expect(await code(figmaGet("t", "/me", fake(() => new Response("not json")).deps))).toBe("FIGMA_UNAVAILABLE:502");
  });

  it("refuses oversized responses (declared or streamed) and odd paths", async () => {
    const declared = fake(() => json({}, 200, { "content-length": String(FIGMA_MAX_BYTES + 1) }));
    expect(await code(figmaGet("t", "/files/x", declared.deps))).toBe("FIGMA_TOO_LARGE:413");
    const big = new Uint8Array(1024 * 1024).fill(32);
    const stream = new ReadableStream({
      pull(c) {
        c.enqueue(big);
      },
    });
    expect(await code(figmaGet("t", "/files/x", fake(() => new Response(stream)).deps))).toBe("FIGMA_TOO_LARGE:413");
    expect(await code(figmaGet("t", "/../evil host", fake(() => json({})).deps))).toBe("FIGMA_NOT_FOUND:400");
  });

  it("imports the linked node with vector geometry", async () => {
    const f = fake((url) => json({ name: "App", nodes: { "1:2": { document: { id: "1:2", name: "Card", type: "FRAME" } } } }));
    const r = await fetchFigmaFrame("t", { fileKey: "AbCdEf1234567890", nodeId: "1:2" }, f.deps);
    expect(r).toEqual({ fileName: "App", node: { id: "1:2", name: "Card", type: "FRAME" } });
    expect(f.calls[0]!.url).toBe("https://api.figma.com/v1/files/AbCdEf1234567890/nodes?ids=1%3A2&geometry=paths");
  });

  it("without a node id, picks the first visible frame of the first page", async () => {
    const f = fake((url) =>
      url.includes("depth=2")
        ? json({ name: "Site", document: { children: [{ type: "CANVAS", children: [{ id: "9:9", type: "TEXT" }, { id: "5:1", type: "FRAME", visible: false }, { id: "5:2", type: "FRAME" }] }] } })
        : json({ nodes: { "5:2": { document: { id: "5:2", name: "Home", type: "FRAME" } } } }),
    );
    const r = await fetchFigmaFrame("t", { fileKey: "AbCdEf1234567890", nodeId: null }, f.deps);
    expect(r.node.id).toBe("5:2");
    expect(r.fileName).toBe("Site");
    const empty = fake(() => json({ document: { children: [{ type: "CANVAS", children: [] }] } }));
    expect(await code(fetchFigmaFrame("t", { fileKey: "AbCdEf1234567890", nodeId: null }, empty.deps))).toBe("FIGMA_NO_FRAME:400");
    const page = fake(() => json({ nodes: { "0:1": { document: { id: "0:1", name: "Page", type: "CANVAS" } } } }));
    expect(await code(fetchFigmaFrame("t", { fileKey: "AbCdEf1234567890", nodeId: "0:1" }, page.deps))).toBe("FIGMA_NO_FRAME:400");
  });
});
