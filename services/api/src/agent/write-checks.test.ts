import { describe, expect, it } from "vitest";
import { buildCheckNote, checkAfterWrite, MAX_FILE_ATTEMPTS, outline, placeholderIssues, repoMap, unfinishedFiles } from "./write-checks.js";
import { runTool, toolSpecs, type ToolContext } from "./tools.js";

const APP = {
  "index.html": '<div id="root"></div>',
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
  "src/App.jsx": 'import Header from "./Header";\nexport default function App() { return <main><Header /></main>; }\n',
  "src/Header.jsx": "export default function Header() { return <h1>Hi</h1>; }\n",
};

const ctxFor = (files: Record<string, string>, strict = true): ToolContext =>
  ({
    files: { ...files },
    changed: new Set(),
    deleted: new Set(),
    read: new Set(Object.keys(files)),
    evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] },
    log: () => undefined,
    workspace: async () => {
      throw new Error("no");
    },
    browser: async () => {
      throw new Error("no");
    },
    ...(strict ? { strict: { attempts: new Map(), failingFiles: new Set() } } : {}),
  }) as unknown as ToolContext;

describe("placeholder detection", () => {
  it("flags code left out, in any comment style", () => {
    for (const line of ["// ... rest of the code", "  // rest of the component here", "{/* ...existing code... */}", "# ... other functions", "// ...", "/* ... */", "...", "// TODO: implement the checkout", "<!-- rest of the page -->", "// existing code here"]) {
      expect(placeholderIssues("src/a.jsx", `const a = 1;\n${line}\nexport default a;`).length, line).toBe(1);
    }
  });
  it("leaves real code, real comments, spreads and pre-existing lines alone", () => {
    const ok = 'const items = [...a, ...b];\n// Fetch the rest of the page lazily\n// TODO: add analytics later\nconst s = "...";\n{...props}\n';
    expect(placeholderIssues("src/a.jsx", ok)).toEqual([]);
    expect(placeholderIssues("README.md", "// ... rest of the code")).toEqual([]);
    const before = "// ... rest of the code\n";
    expect(placeholderIssues("src/a.jsx", `${before}const x = 1;`, before)).toEqual([]);
  });
});

describe("build check after each write", () => {
  it("passes a good write, and tolerates imports of files not written yet", () => {
    expect(checkAfterWrite(APP, "src/App.jsx", new Map())).toMatchObject({ ok: true });
    const partial = { ...APP, "src/App.jsx": 'import Footer from "./Footer";\nexport default function App() { return <Footer />; }\n' };
    expect(checkAfterWrite(partial, "src/App.jsx", new Map())?.ok).toBe(true);
  });

  it("returns the exact errors for the written file and stops after the ceiling", () => {
    const attempts = new Map<string, number>();
    const broken = { ...APP, "src/Header.jsx": "export default function Header() { return <h1>Hi</h1>; " };
    let c = checkAfterWrite(broken, "src/Header.jsx", attempts)!;
    expect(c.ok).toBe(false);
    expect(c.errors[0]).toMatch(/^src\/Header\.jsx: /);
    expect(buildCheckNote("src/Header.jsx", c)).toMatch(/FAILED \(attempt 1 of 4/);
    for (let i = 2; i <= MAX_FILE_ATTEMPTS; i++) c = checkAfterWrite(broken, "src/Header.jsx", attempts)!;
    expect(c.stop).toBe(true);
    expect(buildCheckNote("src/Header.jsx", c)).toMatch(/Stop changing src\/Header\.jsx/);
    expect(checkAfterWrite(APP, "src/Header.jsx", attempts)?.ok).toBe(true);
    expect(attempts.has("src/Header.jsx")).toBe(false);
  });

  it("skips backends and projects without a web entry", () => {
    expect(checkAfterWrite({ ...APP, "server/index.js": "x(" }, "server/index.js", new Map())).toBeNull();
    expect(checkAfterWrite({ "main.py": "print(1)" }, "main.py", new Map())).toBeNull();
  });
});

describe("tools with strictWrites", () => {
  it("write_file refuses placeholders and reports the build; edit_file too", async () => {
    const ctx = ctxFor(APP);
    const bad = await runTool("write_file", { path: "src/Header.jsx", content: "export default function Header() {\n  // ... rest of the component\n}\n" }, ctx);
    expect(bad.ok).toBe(false);
    expect(String(bad.result.error)).toMatch(/Not written: .*placeholder/);
    expect(ctx.files["src/Header.jsx"]).toBe(APP["src/Header.jsx"]);

    const broke = await runTool("edit_file", { path: "src/Header.jsx", oldText: "<h1>Hi</h1>; }", newText: "<h1>Hi</h1>; " }, ctx);
    expect(broke.ok).toBe(true);
    expect(broke.result.buildCheck).toMatchObject({ ok: false, attempt: 1 });

    const fixed = await runTool("edit_file", { path: "src/Header.jsx", oldText: "<h1>Hi</h1>; ", newText: "<h1>Hi</h1>; }" }, ctx);
    expect(fixed.result.buildCheck).toMatchObject({ ok: true });
  });

  it("without the capability, tools behave as before", async () => {
    const ctx = ctxFor(APP, false);
    const r = await runTool("write_file", { path: "src/Header.jsx", content: "export default function Header() {\n  // ... rest of the component\n}\n" }, ctx);
    expect(r.ok).toBe(true);
    expect(r.result.buildCheck).toBeUndefined();
    expect(toolSpecs(ctx).some((t) => t.toolSpec?.name === "repo_map")).toBe(false);
  });

  it("repo_map lists files with their symbols", async () => {
    const ctx = ctxFor({ ...APP, "server/index.js": 'app.get("/api/items", (req, res) => res.json([]));\n' });
    expect(toolSpecs(ctx).some((t) => t.toolSpec?.name === "repo_map")).toBe(true);
    const r = await runTool("repo_map", {}, ctx);
    expect(String(r.result.map)).toContain("src/App.jsx (3 lines): App");
    expect(String(r.result.map)).toContain("server/index.js (2 lines): GET /api/items");
    expect(outline("export const useCart = () => 1;\nconst Card = ({a}) => <div/>;\ndef handler(event):\n")).toEqual(["useCart", "Card", "handler()"]);
    expect(repoMap({ "a.txt": "x" })).toBe("a.txt (1 lines)");
  });

  it("finds files left unfinished with the chunking marker", () => {
    expect(unfinishedFiles({ "a.jsx": "x\n// codaq:more\n", "b.jsx": "y" }, ["a.jsx", "b.jsx"])).toEqual(["a.jsx"]);
  });
});
