import { describe, expect, it } from "vitest";
import { copyFigmaImages, fetchFigmaFrame, figmaGet, FigmaError, FIGMA_MAX_BYTES, sniffImage, verifyFigmaToken, waitText } from "./figma.js";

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

  it("without a node id, reads the file once and picks the first visible frame of the first page", async () => {
    const f = fake(() => json({ name: "Site", document: { children: [{ type: "CANVAS", children: [{ id: "9:9", type: "TEXT" }, { id: "5:1", type: "FRAME", visible: false }, { id: "5:2", type: "FRAME", name: "Home" }] }] } }));
    const r = await fetchFigmaFrame("t", { fileKey: "AbCdEf1234567890", nodeId: null }, f.deps);
    expect(r.node.id).toBe("5:2");
    expect(r.fileName).toBe("Site");
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe("https://api.figma.com/v1/files/AbCdEf1234567890?geometry=paths");
    const empty = fake(() => json({ document: { children: [{ type: "CANVAS", children: [] }] } }));
    expect(await code(fetchFigmaFrame("t", { fileKey: "AbCdEf1234567890", nodeId: null }, empty.deps))).toBe("FIGMA_NO_FRAME:400");
    const page = fake(() => json({ nodes: { "0:1": { document: { id: "0:1", name: "Page", type: "CANVAS" } } } }));
    expect(await code(fetchFigmaFrame("t", { fileKey: "AbCdEf1234567890", nodeId: "0:1" }, page.deps))).toBe("FIGMA_NO_FRAME:400");
  });

  it("explains Figma's rate limit with the wait from Retry-After", async () => {
    const days = fake(() => json({ err: "rate" }, 429, { "retry-after": String(4 * 86400) }));
    try {
      await figmaGet("t", "/files/x", days.deps);
      throw new Error("no");
    } catch (e) {
      expect(e).toBeInstanceOf(FigmaError);
      expect((e as FigmaError).retryAfterSec).toBe(4 * 86400);
      expect((e as FigmaError).message).toMatch(/about 4 days.*Starter plan.*screenshot/);
    }
    const mins = fake(() => json({}, 429, { "retry-after": "180" }));
    await expect(figmaGet("t", "/files/x", mins.deps)).rejects.toThrow(/about 3 minutes/);
    expect(waitText(30)).toBe("in about a minute");
  });

  it("copies image fills to Codaq's storage, only from Figma's hosts and only real images", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const stored: string[] = [];
    const f = fake((url) => {
      if (url.includes("/images")) return json({ meta: { images: { aaaaaaaaaaaaaaaaaaaaaaaa: "https://s3-alpha.figma.com/img/a", bbbbbbbbbbbbbbbbbbbbbbbb: "https://evil.example.com/b", cccccccccccccccccccccccc: "https://figma-alpha-api.s3.us-west-2.amazonaws.com/c", dddddddddddddddddddddddd: null } } });
      if (url.endsWith("/a")) return new Response(png);
      if (url.endsWith("/c")) return new Response("<svg onload=alert(1)>");
      return new Response("x");
    });
    const r = await copyFigmaImages("tok", "AbCdEf1234567890", ["aaaaaaaaaaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbbbbbbbbbb", "cccccccccccccccccccccccc", "dddddddddddddddddddddddd"], {
      ...f.deps,
      store: async (bytes, ext) => {
        stored.push(ext);
        return `https://cdn.codaq.test/p/1/${bytes.length}.${ext}`;
      },
    });
    expect(r.images).toEqual({ aaaaaaaaaaaaaaaaaaaaaaaa: "https://cdn.codaq.test/p/1/11.png" });
    expect(r.skipped).toBe(3);
    expect(stored).toEqual(["png"]);
    expect(f.calls.some((c) => c.url.includes("evil.example.com"))).toBe(false);
    expect(f.calls.filter((c) => c.url.startsWith("https://api.figma.com")).every((c) => (c.init!.headers as Record<string, string>)["X-Figma-Token"] === "tok")).toBe(true);
    expect(f.calls.filter((c) => !c.url.startsWith("https://api.figma.com")).every((c) => !c.init?.headers)).toBe(true);
    // a rate-limited image lookup never fails the import
    const limited = fake(() => json({}, 429, { "retry-after": "60" }));
    const l = await copyFigmaImages("tok", "AbCdEf1234567890", ["aaaaaaaaaaaaaaaaaaaaaaaa"], { ...limited.deps, store: async () => "x" });
    expect(l).toMatchObject({ images: {}, skipped: 1 });
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))?.ext).toBe("jpg");
    expect(sniffImage(new TextEncoder().encode("<svg"))).toBeNull();
  });

});
