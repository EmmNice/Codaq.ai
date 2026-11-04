import { describe, expect, it } from "vitest";
import { buildApp, packageUrl, previewDocument, resolveLocal } from "./build.js";

const counter = {
  "package.json": JSON.stringify({ dependencies: { react: "^18.3.1", "lucide-react": "^0.460.0" } }),
  "index.html": "<html><head><title>Counter</title></head><body><div id=root></div></body></html>",
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\nimport "./index.css";\ncreateRoot(document.getElementById("root")).render(<App />);',
  "src/App.jsx": 'import { useState } from "react";\nimport { Plus } from "lucide-react";\nimport Button from "./components/Button.jsx";\nexport default function App() { const [n, setN] = useState(0); return <Button onClick={() => setN(n + 1)}><Plus />{n}</Button>; }',
  "src/components/Button.jsx": "export default function Button(props) { return <button {...props} />; }",
  "src/index.css": "@tailwind base;\nbody { color: red }",
};

describe("preview builder", () => {
  it("transpiles JSX, rewrites local imports and pins packages to one React", () => {
    const out = buildApp(counter);
    expect(out.errors).toEqual([]);
    expect(out.entry).toBe("@app/src/main.jsx");
    expect(out.modules["@app/src/main.jsx"]).toContain('"@app/src/App.jsx"');
    expect(out.modules["@app/src/App.jsx"]).toContain('"@app/src/components/Button.jsx"');
    expect(out.modules["@app/src/App.jsx"]).toContain('"https://esm.sh/lucide-react@0.460.0?deps=react@18.3.1,react-dom@18.3.1"');
    expect(out.modules["@app/src/App.jsx"]).not.toContain("<Button");
    expect(out.modules["@app/src/index.css"]).not.toContain("@tailwind");
    expect(out.html.title).toBe("Counter");
  });

  it("only builds files reachable from the entry (server code is ignored)", () => {
    const out = buildApp({ ...counter, "server/index.js": 'import express from "express";\nimport x from "./missing";' });
    expect(out.errors).toEqual([]);
    expect(Object.keys(out.modules).some((k) => k.includes("server/"))).toBe(false);
  });

  it("pins subpath imports to the shared React too", () => {
    expect(packageUrl("react-icons/fa", { "react-icons": "^5.2.1" })).toBe("https://esm.sh/react-icons@5.2.1/fa?deps=react@18.3.1,react-dom@18.3.1");
    expect(packageUrl("react", {})).toBeNull();
    expect(packageUrl("@tanstack/react-query", {})).toBe("https://esm.sh/@tanstack/react-query?deps=react@18.3.1,react-dom@18.3.1");
  });

  it("uses memory routing in the preview, hash routing when published, and shims import.meta.env", () => {
    const files = { "src/main.jsx": 'import { BrowserRouter, Routes } from "react-router-dom";\nconst k = import.meta.env.VITE_KEY;\nexport default BrowserRouter;' };
    expect(buildApp(files).modules["@app/src/main.jsx"]).toContain("MemoryRouter as BrowserRouter");
    expect(buildApp(files, "publish").modules["@app/src/main.jsx"]).toContain("HashRouter as BrowserRouter");
    expect(buildApp(files).modules["@app/src/main.jsx"]).toContain("window.__codaqEnv.VITE_KEY");
    const hash = { "src/main.jsx": 'import { HashRouter } from "react-router-dom";\nexport default HashRouter;' };
    expect(buildApp(hash, "publish").modules["@app/src/main.jsx"]).toContain("{ HashRouter }");
    // Renamed imports keep the app's local name.
    const aliased = { "src/main.jsx": 'import { HashRouter as Router, Route } from "react-router-dom";\nexport default Router;' };
    const code = buildApp(aliased).modules["@app/src/main.jsx"]!;
    expect(code).toContain("MemoryRouter as Router");
    expect(code).not.toContain("HashRouter");
    // No package.json: router is pinned to v6 rather than whatever is newest.
    expect(code).toContain("https://esm.sh/react-router-dom@6.30.6?");
  });

  it("reports <Route> used outside <Routes> instead of failing with a bare 'Error' in the browser", () => {
    const bad = {
      "src/App.jsx": 'import { HashRouter as Router, Route } from "react-router-dom";\nexport default function App() { return <Router><Route path="/" element={<p />} /></Router>; }',
    };
    expect(buildApp(bad).errors.map((e) => e.file)).toEqual(["src/App.jsx"]);
    // Correct v6 shapes pass, including routes split across files.
    const good = {
      "src/App.jsx": 'import { HashRouter, Routes } from "react-router-dom";\nimport { pages } from "./pages";\nexport default function App() { return <HashRouter><Routes>{pages}</Routes></HashRouter>; }',
      "src/pages.jsx": 'import { Route } from "react-router-dom";\nexport const pages = [<Route key="a" path="/" element={<p />} />];',
    };
    expect(buildApp(good).errors).toEqual([]);
    const objects = { "src/App.jsx": 'import { createHashRouter, createRoutesFromElements, Route } from "react-router-dom";\nexport default createHashRouter(createRoutesFromElements(<Route path="/" element={<p />} />));' };
    expect(buildApp(objects).errors).toEqual([]);
  });

  it("replaces missing images and stylesheets instead of failing", () => {
    const out = buildApp({ "src/main.jsx": 'import logo from "./logo.png";\nimport "./styles.css";\nexport default logo;' });
    expect(out.errors).toEqual([]);
    expect(out.warnings).toHaveLength(2);
  });

  it("stubs files the agent hasn't written yet while streaming", () => {
    const files = { "src/main.jsx": 'import App from "./App";\nimport { Footer, Nav as TopNav } from "./components/Layout";\nexport default [App, Footer, TopNav];' };
    const out = buildApp(files, "preview", { streaming: true });
    expect(out.errors).toEqual([]);
    expect(out.modules["@pending/src/App"]).toContain("export default Pending");
    expect(out.modules["@pending/src/components/Layout"]).toContain("export const Footer = Pending;");
    expect(out.modules["@pending/src/components/Layout"]).toContain("export const Nav = Pending;");
    expect(buildApp(files).errors.length).toBeGreaterThan(0); // not streaming → a real error
  });

  it("reports imports that don't match the other file's exports", () => {
    const out = buildApp({
      "src/main.jsx": 'import ContactForm from "./ContactForm";\nimport { Hero, Nope } from "./Hero";\nexport default [ContactForm, Hero, Nope];',
      "src/ContactForm.jsx": "export function ContactForm() { return null; }",
      "src/Hero.jsx": "export const Hero = () => null;\nexport default Hero;",
    });
    expect(out.errors.map((e) => e.message)).toEqual([
      '"src/ContactForm.jsx" has no default export, but it is imported as default. Add "export default" to src/ContactForm.jsx or import it by name.',
      '"src/Hero.jsx" does not export "Nope".',
    ]);
    expect(buildApp(counter).errors).toEqual([]);
  });

  it("reports syntax errors and missing code modules", () => {
    expect(buildApp({ "src/main.jsx": "const a = <div>;" }).errors).toHaveLength(1);
    expect(buildApp({ "src/main.jsx": 'import x from "./nope";' }).errors[0]!.message).toContain("./nope");
  });

  it("auto-mounts App when there is no main file, and follows index.html's script", () => {
    expect(buildApp({ "src/App.jsx": "export default function App() { return <h1>Hi</h1>; }" }).entry).toBe("@app/__mount__.js");
    const viaHtml = buildApp({ "index.html": '<script type="module" src="/src/start.tsx"></script>', "src/start.tsx": "export {};" });
    expect(viaHtml.entry).toBe("@app/src/start.tsx");
  });

  it("handles package stylesheets", () => {
    const out = buildApp({
      "package.json": JSON.stringify({ dependencies: { "react-toastify": "10.0.5" } }),
      "src/main.jsx": 'import "tailwindcss/tailwind.css";\nimport "react-toastify/dist/ReactToastify.css";\nexport default 1;',
    });
    expect(out.modules["@pkgcss/tailwindcss/tailwind.css"]).toBe("export default {};");
    expect(out.modules["@pkgcss/react-toastify/dist/ReactToastify.css"]).toContain("https://esm.sh/react-toastify@10.0.5/dist/ReactToastify.css");
  });

  it("resolves extensions, index files and aliases", () => {
    const files = { "src/a/index.tsx": "", "src/b.ts": "", "public/logo.svg": "" };
    expect(resolveLocal("src/main.jsx", "./a", files)).toBe("src/a/index.tsx");
    expect(resolveLocal("src/x/y.jsx", "../b", files)).toBe("src/b.ts");
    expect(resolveLocal("src/x/y.jsx", "@/b", files)).toBe("src/b.ts");
    expect(resolveLocal("src/x/y.jsx", "/logo.svg", files)).toBe("public/logo.svg");
  });
});

describe("plain HTML apps (no JS entry)", () => {
  const files = {
    "index.html": '<!doctype html><html><head><title>Counter</title><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="https://fonts.example/x.css"></head><body><h1>Hello from Android</h1><button id="b">0</button><script src="./app.js"></script></body></html>',
    "style.css": "h1 { color: hotpink }",
    "app.js": 'let n = 0; document.getElementById("b").onclick = (e) => (e.target.textContent = ++n); // "</script>" in a comment',
  };

  it("is shown as written instead of 'Nothing to preview yet' (preview and publish)", () => {
    for (const target of ["preview", "publish"] as const) {
      const build = buildApp(files, target);
      expect(build.entry).toBeNull();
      const html = previewDocument(build, { reportErrors: target === "preview" });
      expect(html).toContain("<h1>Hello from Android</h1>");
      expect(html).not.toContain("Nothing to preview yet");
      expect(html).toContain("<style>h1 { color: hotpink }</style>");
      expect(html).toContain('href="https://fonts.example/x.css"'); // remote stylesheet left alone
      expect(html).toContain("document.getElementById(\"b\").onclick");
      expect(html).toContain('"<\\/script>"'); // inlined code can't close its own tag
      expect(html.indexOf("codaq-preview")).toBeLessThan(html.indexOf("Hello from Android")); // runtime first
    }
  });

  it("a React project still uses its entry; an empty page still shows the placeholder", () => {
    expect(buildApp({ ...files, "src/main.jsx": "export {}" }).html.document).toBeUndefined();
    const empty = buildApp({ "index.html": '<html><body><div id="root"></div></body></html>' });
    expect(empty.html.document).toBeUndefined();
    expect(previewDocument(empty, { reportErrors: false })).toContain("Nothing to preview yet");
  });
});
