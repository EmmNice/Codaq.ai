import { describe, expect, it } from "vitest";
import { applyEdit } from "./edit.js";
import { assessRisk } from "./permissions.js";
import { localImports, projectMap } from "./project-map.js";
import { runTool, type ToolContext } from "./tools.js";

const ctx = (files: Record<string, string>): ToolContext => ({
  files,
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
});

const APP = `export default function App() {
  return (
    <main>
      <h1>Hello</h1>
      <p>Welcome</p>
    </main>
  );
}
`;

describe("applyEdit", () => {
  it("replaces an exact unique snippet", () => {
    const r = applyEdit(APP, "<h1>Hello</h1>", "<h1>Hi</h1>");
    expect(r).toMatchObject({ ok: true, how: "exact" });
    expect(r.ok && r.after).toContain("<h1>Hi</h1>");
  });

  it("finds a snippet copied with different indentation and keeps the file's indentation", () => {
    const r = applyEdit(APP, "<h1>Hello</h1>\n<p>Welcome</p>", "<h1>Hi</h1>\n<p>Welcome back</p>");
    expect(r).toMatchObject({ ok: true, how: "whitespace" });
    if (r.ok) expect(r.after.split("\n").slice(3, 5)).toEqual(["      <h1>Hi</h1>", "      <p>Welcome back</p>"]);
  });

  it("re-indents the replacement by the same shift as the copied snippet", () => {
    const r = applyEdit(APP, "  <h1>Hello</h1>\n  <p>Welcome</p>", "  <h1>Hi</h1>\n  <p>Welcome back</p>");
    expect(r.ok && r.after.split("\n").slice(3, 5)).toEqual(["      <h1>Hi</h1>", "      <p>Welcome back</p>"]);
  });

  it("refuses ambiguous snippets and shows where the text is when it doesn't match", () => {
    expect(applyEdit("a\nx\na\nx\n", "a\nx", "b")).toMatchObject({ ok: false });
    const miss = applyEdit(APP, "<h1>Hello world</h1>", "<h1>Hi</h1>");
    expect(miss.ok).toBe(false);
    if (!miss.ok) expect(miss.near).toContain("4|       <h1>Hello</h1>");
  });
});

describe("edit_file tool", () => {
  it("applies several edits in one call, all or nothing", async () => {
    const c = ctx({ "src/App.jsx": APP });
    await runTool("read_file", { path: "src/App.jsx" }, c);
    const ok = await runTool("edit_file", { path: "src/App.jsx", edits: [{ oldText: "<h1>Hello</h1>", newText: "<h1>Hi</h1>" }, { oldText: "<p>Welcome</p>", newText: "<p>Welcome back</p>" }] }, c);
    expect(ok.ok).toBe(true);
    expect(c.files["src/App.jsx"]).toContain("<h1>Hi</h1>");
    expect(c.files["src/App.jsx"]).toContain("Welcome back");
    const bad = await runTool("edit_file", { path: "src/App.jsx", edits: [{ oldText: "<h1>Hi</h1>", newText: "<h1>Yo</h1>" }, { oldText: "<nav>", newText: "" }] }, c);
    expect(bad.ok).toBe(false);
    expect(String(bad.result.error)).toMatch(/Edit 2 of 2.*No change was made/);
    expect(c.files["src/App.jsx"]).toContain("<h1>Hi</h1>"); // first edit not applied either
  });

  it("still accepts the single oldText/newText form, and refuses neither", async () => {
    const c = ctx({ "a.js": "const x = 1;\n" });
    await runTool("read_file", { path: "a.js" }, c);
    expect((await runTool("edit_file", { path: "a.js", oldText: "1", newText: "2" }, c)).ok).toBe(true);
    expect((await runTool("edit_file", { path: "a.js" }, c)).ok).toBe(false);
  });

  it("refuses to edit or overwrite a file that changed after it was read (command or user)", async () => {
    const c = ctx({ "src/App.jsx": APP });
    await runTool("read_file", { path: "src/App.jsx" }, c);
    c.files["src/App.jsx"] = APP.replace("Welcome", "Welcome!"); // e.g. a formatter or the user's save
    const e = await runTool("edit_file", { path: "src/App.jsx", oldText: "<h1>Hello</h1>", newText: "<h1>Hi</h1>" }, c);
    expect(e.ok).toBe(false);
    expect(String(e.result.error)).toMatch(/changed since you last read it/);
    const w = await runTool("write_file", { path: "src/App.jsx", content: "x" }, c);
    expect(w.ok).toBe(false);
    await runTool("read_file", { path: "src/App.jsx" }, c);
    expect((await runTool("edit_file", { path: "src/App.jsx", oldText: "<h1>Hello</h1>", newText: "<h1>Hi</h1>" }, c)).ok).toBe(true);
  });

  it("its own writes don't make a file stale", async () => {
    const c = ctx({ "a.js": "let a = 1;\nlet b = 2;\n" });
    await runTool("read_file", { path: "a.js" }, c);
    expect((await runTool("edit_file", { path: "a.js", oldText: "let a = 1;", newText: "let a = 3;" }, c)).ok).toBe(true);
    expect((await runTool("edit_file", { path: "a.js", oldText: "let b = 2;", newText: "let b = 4;" }, c)).ok).toBe(true);
  });

  it("permission checks see every change of a multi-edit (a risky dependency in the second edit)", async () => {
    const pkg = JSON.stringify({ dependencies: { react: "^18.3.1" } }, null, 2);
    const r = await assessRisk(
      "edit_file",
      { path: "package.json", edits: [{ oldText: '"react": "^18.3.1"', newText: '"react": "^18.3.1",\n    "reqeusts-helper-xyz": "1.0.0"' }] },
      { startFiles: { "package.json": pkg }, files: { "package.json": pkg }, popularity: async () => 3 },
    );
    expect(r?.kind).toBe("dependency");
  });
});

describe("project map", () => {
  const files = {
    "index.html": "<div id=root></div>",
    "package.json": JSON.stringify({ dependencies: { react: "^18.3.1", "react-router-dom": "^6.30.1" }, scripts: { dev: "vite" } }),
    "src/main.jsx": 'import App from "./App.jsx";\nimport "./index.css";',
    "src/App.jsx": 'import { Routes, Route } from "react-router-dom";\nimport Home from "./pages/Home";\nimport { api } from "@/lib/api";\nexport default function App() { return <Routes><Route path="/" element={<Home />} /><Route path="/menu" element={<Home />} /></Routes>; }',
    "src/pages/Home.jsx": "export default function Home() { return null }",
    "src/lib/api.js": "export const api = {};\nexport function getMenu() {}",
    "src/index.css": "body{}",
    "server/index.js": "const app = express();\napp.get('/api/menu', h);\napp.post(\"/api/orders\", h);",
    "package-lock.json": "{}",
  };

  it("resolves relative and @/ imports to project files", () => {
    expect(localImports("src/App.jsx", files["src/App.jsx"], files).sort()).toEqual(["src/lib/api.js", "src/pages/Home.jsx"]);
  });

  it("summarizes stack, exports, routes, endpoints and links, skipping lockfiles", () => {
    const m = projectMap(files);
    expect(m).toContain("package.json: react@^18.3.1, react-router-dom@^6.30.1 · scripts: dev");
    expect(m).toContain("src/App.jsx (4 lines; exports App; routes / /menu; imports src/pages/Home.jsx, src/lib/api.js; used by 1)");
    expect(m).toContain("src/lib/api.js (2 lines; exports api, getMenu; used by 1)");
    expect(m).toContain("endpoints GET /api/menu, POST /api/orders");
    expect(m).not.toContain("package-lock.json");
  });

  it("is empty for tiny projects", () => {
    expect(projectMap({ "src/App.jsx": "x" })).toBe("");
  });
});

describe("design review scope", () => {
  it("counts only new or changed lines", async () => {
    const { changedLines } = await import("../worker/agent-run.js");
    const before = { "src/App.jsx": "a\nb\n<footer>© 2025</footer>\n" };
    expect(changedLines(before, { "src/App.jsx": "a\nb\n<footer>© 2026 Lagos</footer>\n" })).toBe(1);
    expect(changedLines(before, { ...before, "src/New.jsx": "x\ny\n\nz" })).toBe(3);
    expect(changedLines(before, before)).toBe(0);
  });
});

describe("re-reading unchanged files", () => {
  it("doesn't send a whole unchanged file twice, but does after a change or with again", async () => {
    const c = ctx({ "src/App.jsx": APP });
    const first = await runTool("read_file", { path: "src/App.jsx" }, c);
    expect(String(first.result.content)).toContain("Hello");
    const second = await runTool("read_file", { path: "src/App.jsx" }, c);
    expect(second.result).toMatchObject({ ok: true, unchanged: true });
    expect(second.result.content).toBeUndefined();
    const forced = await runTool("read_file", { path: "src/App.jsx", again: true }, c);
    expect(String(forced.result.content)).toContain("Hello");
    c.files["src/App.jsx"] = APP.replace("Hello", "Hi"); // a command changed it
    const changed = await runTool("read_file", { path: "src/App.jsx" }, c);
    expect(String(changed.result.content)).toContain("Hi");
    const range = await runTool("read_file", { path: "src/App.jsx", startLine: 1, endLine: 2 }, c);
    expect(range.result.content).toBeDefined(); // ranges are always served
  });
});

describe("read_files", () => {
  it("reads several files in one call and skips unchanged repeats", async () => {
    const c = ctx({ "a.js": "export const a = 1;", "b.js": "export const b = 2;" });
    const r = await runTool("read_files", { paths: ["a.js", "b.js", "missing.js"] }, c);
    const files = r.result.files as Record<string, unknown>[];
    expect(files.map((f) => f.path ?? f.error)).toEqual(["a.js", "b.js", "No such file: missing.js"]);
    expect(String(files[0]!.content)).toContain("const a = 1");
    const again = await runTool("read_files", { paths: ["a.js"] }, c);
    expect((again.result.files as Record<string, unknown>[])[0]).toMatchObject({ unchanged: true });
    // a read through read_files counts as read, so edits are allowed
    expect((await runTool("edit_file", { path: "b.js", oldText: "2", newText: "3" }, c)).ok).toBe(true);
  });
});
