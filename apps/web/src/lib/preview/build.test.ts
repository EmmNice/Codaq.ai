import { describe, expect, it } from "vitest";
import { buildApp, resolveLocal } from "./build";

const app = {
  "package.json": JSON.stringify({ dependencies: { react: "^18.3.1", "lucide-react": "^0.460.0" } }),
  "index.html": "<html><head><title>Counter</title></head><body><div id=root></div></body></html>",
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\nimport "./index.css";\ncreateRoot(document.getElementById("root")).render(<App />);',
  "src/App.jsx": 'import { useState } from "react";\nimport { Plus } from "lucide-react";\nimport Button from "./components/Button.jsx";\nexport default function App() { const [n, setN] = useState(0); return <Button onClick={() => setN(n + 1)}><Plus />{n}</Button>; }',
  "src/components/Button.jsx": "export default function Button(props) { return <button {...props} />; }",
  "src/index.css": "body { color: red }",
};

describe("preview builder", () => {
  it("transpiles JSX, rewrites local imports and maps packages", () => {
    const out = buildApp(app);
    expect(out.errors).toEqual([]);
    expect(out.entry).toBe("@app/src/main.jsx");
    expect(out.modules["@app/src/main.jsx"]).toContain('"@app/src/App.jsx"');
    expect(out.modules["@app/src/main.jsx"]).toContain('"@app/src/index.css"');
    expect(out.modules["@app/src/App.jsx"]).toContain('"@app/src/components/Button.jsx"');
    expect(out.modules["@app/src/App.jsx"]).not.toContain("<Button");
    expect(out.imports["lucide-react"]).toMatch(/^https:\/\/esm\.sh\/lucide-react@0\.460\.0\?deps=react@18\.3\.1/);
    expect(out.html.title).toBe("Counter");
  });

  it("reports syntax errors and missing modules", () => {
    const out = buildApp({ "src/main.jsx": 'import x from "./nope";\nconst a = <div>;' });
    expect(out.errors.length).toBeGreaterThan(0);
  });

  it("handles stylesheets imported from packages", () => {
    const out = buildApp({
      "package.json": JSON.stringify({ dependencies: { "react-toastify": "10.0.5" } }),
      "src/main.jsx": 'import "tailwindcss/tailwind.css";\nimport "react-toastify/dist/ReactToastify.css";\nexport default 1;',
    });
    expect(out.errors).toEqual([]);
    expect(out.modules["@pkgcss/tailwindcss/tailwind.css"]).toBe("export default {};");
    expect(out.modules["@pkgcss/react-toastify/dist/ReactToastify.css"]).toContain("https://esm.sh/react-toastify@10.0.5/dist/ReactToastify.css");
    expect(out.modules["@app/src/main.jsx"]).toContain('"@pkgcss/tailwindcss/tailwind.css"');
  });

  it("stubs a missing local stylesheet instead of failing", () => {
    const out = buildApp({ "src/main.jsx": 'import "./index.css";\nexport default 1;' });
    expect(out.errors).toEqual([]);
    expect(out.warnings).toHaveLength(1);
  });

  it("auto-mounts App.jsx when there is no main entry", () => {
    const out = buildApp({ "src/App.jsx": "export default function App() { return <h1>Hi</h1>; }" });
    expect(out.entry).toBe("@app/__mount__.js");
  });

  it("resolves extensions, index files and @/ alias", () => {
    const files = { "src/a/index.tsx": "", "src/b.ts": "" };
    expect(resolveLocal("src/main.jsx", "./a", files)).toBe("src/a/index.tsx");
    expect(resolveLocal("src/x/y.jsx", "../b", files)).toBe("src/b.ts");
    expect(resolveLocal("src/x/y.jsx", "@/b", files)).toBe("src/b.ts");
  });
});
