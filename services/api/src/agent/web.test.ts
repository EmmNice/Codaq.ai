import { describe, expect, it, vi } from "vitest";

// DNS answers for the rebinding test: a public-looking name that resolves to a private address.
vi.mock("node:dns", async (orig) => {
  const real = await orig<typeof import("node:dns")>();
  const fake: Record<string, { address: string; family: number }[]> = {
    "rebind.codaq-test.example": [{ address: "169.254.169.254", family: 4 }],
    "mixed.codaq-test.example": [
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.7", family: 4 },
    ],
  };
  const lookup = ((host: string, opts: unknown, cb: (e: Error | null, a?: unknown) => void) => {
    const hit = fake[host];
    if (hit) return cb(null, hit);
    return (real.lookup as unknown as (h: string, o: unknown, c: unknown) => void)(host, opts, cb);
  }) as unknown as typeof real.lookup;
  return { ...real, lookup, default: { ...real, lookup } };
});

const { fetchPage, FetchRefused, htmlToText, maxSearchChargeMicro, parseGrounded, readPage, refuseUrl, searchCharge } = await import("./web.js");
const { runTool, toolSpecs } = await import("./tools.js");
type ToolContext = import("./tools.js").ToolContext;

describe("fetch_url SSRF guard", () => {
  it("refuses non-https, odd ports, credentials and private or local hosts", () => {
    for (const u of [
      "http://example.com/",
      "ftp://example.com/x",
      "file:///etc/passwd",
      "https://example.com:8443/",
      "https://user:pw@example.com/",
      "https://localhost/",
      "https://127.0.0.1/",
      "https://169.254.169.254/latest/meta-data/",
      "https://169.254.170.2/v2/credentials",
      "https://10.1.2.3/",
      "https://192.168.0.1/",
      "https://[::1]/",
      "https://[::ffff:127.0.0.1]/",
      "https://metadata.google.internal/",
      "not a url",
    ]) {
      expect(refuseUrl(u), u).not.toBeNull();
    }
  });

  it("allows ordinary public https pages", () => {
    for (const u of ["https://vitejs.dev/guide/", "https://registry.npmjs.org/react/latest", "https://docs.python.org:443/3/"]) expect(refuseUrl(u), u).toBeNull();
  });

  it("refuses a public-looking name that resolves to a private address (checked in the socket's lookup)", async () => {
    await expect(fetchPage("https://rebind.codaq-test.example/")).rejects.toBeInstanceOf(FetchRefused);
    await expect(fetchPage("https://rebind.codaq-test.example/")).rejects.toThrow(/private or local/);
  });

  it("refuses a name when any of its addresses is private", async () => {
    await expect(fetchPage("https://mixed.codaq-test.example/")).rejects.toThrow(/private or local/);
  });
});

describe("htmlToText", () => {
  const html = `<!doctype html><html><head><title>Getting Started &amp; Setup</title><style>.x{}</style><script>alert(1)</script></head>
  <body><nav><a href="/">Home</a> <a href="/about">About</a></nav>
  <main><h1>Getting started</h1><p>Install with <code>npm i vite@7</code> &mdash; then run it.</p>
  <pre><code>import { defineConfig } from "vite";
export default defineConfig({ plugins: [] });</code></pre>
  <ul><li>Node <b>20.19+</b></li><li>See <a href="/guide/api">the API</a></li></ul>
  <p>${"Filler text for the main element. ".repeat(20)}</p></main><footer>© 2026</footer></body></html>`;

  it("keeps headings, code, lists and absolute links and drops scripts, styles and navigation", () => {
    const { title, text } = htmlToText(html, "https://vite.dev/guide/");
    expect(title).toBe("Getting Started & Setup");
    expect(text).toContain("# Getting started");
    expect(text).toContain("`npm i vite@7` — then run it.");
    expect(text).toContain('```\nimport { defineConfig } from "vite";\nexport default defineConfig({ plugins: [] });\n```');
    expect(text).toContain("- Node 20.19+");
    expect(text).toContain("[the API](https://vite.dev/guide/api)");
    expect(text).not.toContain("alert(1)");
    expect(text).not.toContain(".x{}");
    expect(text).not.toContain("About");
    expect(text).not.toContain("© 2026");
  });

  it("drops javascript: links but keeps their text", () => {
    const { text } = htmlToText(`<body><p>${"x ".repeat(300)}<a href="javascript:alert(1)">click me</a></p></body>`, "https://a.example/");
    expect(text).toContain("click me");
    expect(text).not.toContain("javascript:");
  });
});

describe("readPage windows", () => {
  it("returns one window at a time with nextOffset, from the per-task cache", async () => {
    const cache = new Map([["https://docs.example/long", { title: "Long", text: "a".repeat(30_000), status: 200, url: "https://docs.example/long" }]]);
    const first = await readPage("https://docs.example/long", 0, cache);
    expect(first.text.length).toBe(12_000);
    expect(first.nextOffset).toBe(12_000);
    const last = await readPage("https://docs.example/long", 24_000, cache);
    expect(last.text.length).toBe(6_000);
    expect(last.nextOffset).toBeUndefined();
    expect(last.totalChars).toBe(30_000);
  });
});

describe("web search parsing and cost", () => {
  it("collects the answer, unique sources and the searches it ran", () => {
    const parsed = parseGrounded([
      { toolUse: { toolUseId: "a", name: "nova_grounding", input: { query: "vite latest version" } } },
      { toolResult: { toolUseId: "a", content: [{ text: "[HIDDEN]" }] } },
      { text: "Vite 7.1 is the latest" },
      { citationsContent: { citations: [{ location: { web: { url: "https://www.npmjs.com/package/vite", domain: "npmjs.com" } } }] } as never },
      { text: ".\n\n\n\nIt needs Node 20.19+." },
      { citationsContent: { citations: [{ location: { web: { url: "https://www.npmjs.com/package/vite" } } }, { location: { web: { url: "https://vite.dev/guide/" } } }] } as never },
    ] as never);
    expect(parsed.answer).toBe("Vite 7.1 is the latest.\n\nIt needs Node 20.19+.");
    expect(parsed.sources.map((s) => s.url)).toEqual(["https://www.npmjs.com/package/vite", "https://vite.dev/guide/"]);
    expect(parsed.queries).toEqual(["vite latest version"]);
  });

  it("bills tokens plus $0.03 per grounding search, at the platform markup, in integer micro-USD", () => {
    // Measured live (2026-10-28): 143 input + 110 output tokens, one search.
    expect(searchCharge({ inputTokens: 143, outputTokens: 110 }, 1, { numerator: 1, denominator: 1 })).toEqual({ rawMicro: 30_350, chargeMicro: 30_350 });
    expect(searchCharge({ inputTokens: 143, outputTokens: 110 }, 1, { numerator: 3, denominator: 1 })).toEqual({ rawMicro: 30_350, chargeMicro: 91_050 });
    // The reservation covers the worst case: 4 searches and a large context.
    expect(maxSearchChargeMicro({ numerator: 3, denominator: 1 })).toBeGreaterThan(searchCharge({ inputTokens: 20_000, outputTokens: 1_200 }, 4, { numerator: 3, denominator: 1 }).chargeMicro);
  });
});

describe("web tools in the agent", () => {
  const ctx = (web?: ToolContext["web"]): ToolContext => ({
    files: {},
    workspace: async () => {
      throw new Error("no workspace in tests");
    },
    browser: async () => {
      throw new Error("no browser in tests");
    },
    changed: new Set(),
    deleted: new Set(),
    read: new Set(),
    evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] },
    log: () => undefined,
    web,
  });
  const names = (c: ToolContext) => toolSpecs(c).map((t) => t.toolSpec?.name);

  it("are not offered without the capability", () => {
    expect(names(ctx())).not.toEqual(expect.arrayContaining(["web_search"]));
    expect(names(ctx())).not.toContain("fetch_url");
    expect(names(ctx())).not.toContain("package_info");
  });

  it("offers reading without search when search isn't allowed (free plan, own key)", async () => {
    const c = ctx({ fetch: vi.fn(), packageInfo: vi.fn() });
    expect(names(c)).toContain("fetch_url");
    expect(names(c)).toContain("package_info");
    expect(names(c)).not.toContain("web_search");
    expect((await runTool("web_search", { query: "vite version" }, c)).ok).toBe(false);
  });

  it("returns search answers with a verification note and reports failures as data", async () => {
    const search = vi.fn().mockResolvedValueOnce({ answer: "Vite 7.1", sources: [{ url: "https://vite.dev" }] }).mockRejectedValueOnce(new Error("Web search limit for this task reached (6)."));
    const c = ctx({ search, fetch: vi.fn(), packageInfo: vi.fn() });
    const ok = await runTool("web_search", { query: "latest vite version" }, c);
    expect(ok.result).toMatchObject({ ok: true, answer: "Vite 7.1", sources: [{ url: "https://vite.dev" }] });
    expect(String(ok.result.note)).toMatch(/package_info or fetch_url/);
    const limited = await runTool("web_search", { query: "another search" }, c);
    expect(limited.result).toMatchObject({ ok: false, error: "Web search limit for this task reached (6)." });
  });

  it("works in read-only tasks (it never changes files)", async () => {
    const c = { ...ctx({ fetch: vi.fn().mockResolvedValue({ url: "https://vite.dev", title: "Vite", text: "hi", totalChars: 2 }), packageInfo: vi.fn() }), readOnly: true };
    const r = await runTool("fetch_url", { url: "https://vite.dev" }, c);
    expect(r.result).toMatchObject({ ok: true, title: "Vite" });
  });
});
