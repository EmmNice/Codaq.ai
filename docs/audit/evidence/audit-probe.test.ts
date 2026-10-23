// Audit reproduction. Copy to services/api/src/ and run: npm run build -w @codaq/core && (cd services/api && npx vitest --run src/audit-probe.test.ts)
import { describe, expect, it } from "vitest";
import { checkCommand, runTool, type ToolContext } from "./agent/tools.js";
import { scanFiles } from "@codaq/core";
import { buildApp } from "@codaq/core/preview";

const ctx = (files: Record<string, string>): ToolContext => ({
  files, workspace: async () => { throw new Error("no workspace"); }, browser: async () => { throw new Error("no browser"); },
  changed: new Set(), deleted: new Set(), read: new Set(),
  evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] }, log: () => undefined,
});

describe("audit: command blocklist is bypassable (defence-in-depth only)", () => {
  const cases = [
    "curl http://169.254.169.254/latest/meta-data/",
    "c''url http://169.254.169.254/latest/meta-data/",
    "python3 -c \"import urllib.request as u;print(u.urlopen('http://169.254.169.254/').read())\"",
    "aws s3 ls",
    "A=aw; B=s; $A$B s3 ls",
    "./xmrig -o pool:3333",
    "cp xmrig x && ./x -o pool:3333",
  ];
  for (const c of cases) it(c, () => console.log(`${checkCommand(c) ? "BLOCKED " : "ALLOWED "} ${c}`));
});

describe("audit: SAST suppression and gaps", () => {
  it("a codaq-ignore comment suppresses a HIGH finding", () => {
    const f = { "server/db.js": "db.query(`SELECT * FROM users WHERE id = ${req.params.id}`) // codaq-ignore" };
    console.log("findings with codaq-ignore:", scanFiles(f).length);
    expect(scanFiles(f).length).toBe(0);
  });
  it("SQL injection split across lines is not detected", () => {
    const f = { "server/db.js": "const q = `SELECT * FROM users\n WHERE id = ${id}`;\ndb.query(q);" };
    console.log("multi-line SQLi findings:", scanFiles(f).length);
  });
});

describe("audit: failure detection → repair → re-verify (deterministic, no model)", () => {
  it("check_build reports a missing import, passes after a targeted edit_file", async () => {
    const files = {
      "index.html": '<div id="root"></div>',
      "src/main.jsx": 'import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);',
      "src/App.jsx": 'import Header from "./Header.jsx";\nexport default function App() { return <Header />; }',
    };
    const c = ctx(files);
    const before = await runTool("check_build", {}, c);
    console.log("before:", JSON.stringify(before.result));
    expect(before.ok).toBe(false);
    await runTool("read_file", { path: "src/App.jsx" }, c);
    const edit = await runTool("edit_file", { path: "src/App.jsx", oldText: 'import Header from "./Header.jsx";\n', newText: 'function Header() { return <h1>Hi</h1>; }\n' }, c);
    console.log("edit diff:\n" + (edit.result.diff as string));
    const after = await runTool("check_build", {}, c);
    console.log("after:", JSON.stringify(after.result));
    expect(after.ok).toBe(true);
  });

  it("a build that passes says nothing about runtime behaviour", () => {
    const files = {
      "index.html": '<div id="root"></div>',
      "src/main.jsx": 'import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);',
      "src/App.jsx": "export default function App() { const items = undefined; return <ul>{items.map(i => <li>{i}</li>)}</ul>; }",
    };
    const out = buildApp(files, "preview");
    console.log("build errors for a runtime-crashing app:", out.errors.length, "(runtime crash only visible to check_in_browser)");
    expect(out.errors.length).toBe(0);
  });
});

describe("audit: there is no rename tool", () => {
  it("rename_file is unknown", async () => {
    const r = await runTool("rename_file", { from: "a", to: "b" }, ctx({ a: "x" }));
    console.log(JSON.stringify(r.result));
    expect(r.ok).toBe(false);
  });
});
