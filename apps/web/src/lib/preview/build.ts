import { transform } from "sucrase";

/**
 * In-browser app builder (no servers, no cost).
 *
 * Transpiles every JS/TS/JSX/CSS file with Sucrase into plain ES modules, rewrites local
 * imports to "@app/<path>" specifiers, and produces an import map. Third-party packages are
 * loaded from esm.sh with React kept as a single shared instance. The same output is used by
 * the sandboxed preview and by Publish (so what you preview is exactly what goes live).
 */

export type FileMap = Record<string, string>;

export interface BuildOutput {
  /** Transpiled modules keyed by "@app/<path>". */
  modules: Record<string, string>;
  /** Import map for bare package imports. */
  imports: Record<string, string>;
  entry: string | null;
  html: { title: string; head: string };
  errors: { file: string; message: string }[];
  /** Non-fatal issues (e.g. a missing stylesheet that was stubbed out). */
  warnings: { file: string; message: string }[];
}

const CODE_EXT = /\.(jsx?|tsx?|mjs)$/;
const RESOLVE_EXT = ["", ".jsx", ".js", ".tsx", ".ts", ".mjs", "/index.jsx", "/index.js", "/index.tsx", "/index.ts"];
const REACT_VERSION = "18.3.1";
const ENTRY_CANDIDATES = ["src/main.jsx", "src/main.tsx", "src/main.js", "src/index.jsx", "src/index.tsx", "src/index.js", "main.jsx", "index.jsx"];

function dirname(p: string) {
  const i = p.lastIndexOf("/");
  return i === -1 ? "" : p.slice(0, i);
}

function normalize(path: string): string {
  const out: string[] = [];
  for (const seg of path.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return out.join("/");
}

export function resolveLocal(from: string, spec: string, files: FileMap): string | null {
  const base = spec.startsWith("/") ? spec.slice(1) : normalize(`${dirname(from)}/${spec}`);
  const aliased = spec.startsWith("@/") ? `src/${spec.slice(2)}` : null;
  for (const candidate of [aliased, base].filter(Boolean) as string[]) {
    for (const ext of RESOLVE_EXT) {
      const p = normalize(candidate + ext);
      if (p in files) return p;
    }
  }
  return null;
}

/** "lucide-react/dist/x" → "lucide-react"; "@scope/pkg/sub" → "@scope/pkg". */
function packageName(spec: string): string {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

function versionFor(pkg: string, deps: Record<string, string>): string {
  const v = deps[pkg];
  const m = v?.match(/\d+(\.\d+){0,2}/);
  return m ? `@${m[0]}` : "";
}

const IMPORT_RE = /(\bimport\s*(?:[\w*{}\s,$]+?\s*from\s*)?|\bexport\s*(?:\*|\{[^}]*\})\s*from\s*|\bimport\s*\(\s*)(["'])([^"']+)\2/g;

export function buildApp(files: FileMap): BuildOutput {
  const errors: BuildOutput["errors"] = [];
  const warnings: BuildOutput["warnings"] = [];
  let deps: Record<string, string> = {};
  try {
    const pkg = files["package.json"] ? JSON.parse(files["package.json"]) : {};
    deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  } catch {
    errors.push({ file: "package.json", message: "package.json is not valid JSON" });
  }

  const imports: Record<string, string> = {
    react: `https://esm.sh/react@${REACT_VERSION}`,
    "react/": `https://esm.sh/react@${REACT_VERSION}/`,
    "react-dom": `https://esm.sh/react-dom@${REACT_VERSION}`,
    "react-dom/": `https://esm.sh/react-dom@${REACT_VERSION}/`,
  };
  const modules: Record<string, string> = {};

  for (const [path, source] of Object.entries(files)) {
    if (path.endsWith(".css")) {
      modules[`@app/${path}`] =
        `const s = document.createElement("style"); s.dataset.file = ${JSON.stringify(path)}; ` +
        `s.textContent = ${JSON.stringify(source)}; document.head.appendChild(s); export default {};`;
      continue;
    }
    if (path.endsWith(".json") && path !== "package.json") {
      modules[`@app/${path}`] = `export default ${source.trim() || "{}"};`;
      continue;
    }
    if (/\.(svg)$/.test(path)) {
      modules[`@app/${path}`] = `export default ${JSON.stringify(`data:image/svg+xml;utf8,${encodeURIComponent(source)}`)};`;
      continue;
    }
    if (!CODE_EXT.test(path)) continue;

    let code: string;
    try {
      code = transform(source, {
        transforms: path.match(/\.tsx?$/) ? ["typescript", "jsx"] : ["jsx"],
        jsxRuntime: "automatic",
        production: true,
        filePath: path,
      }).code;
    } catch (e) {
      errors.push({ file: path, message: (e as Error).message });
      continue;
    }

    code = code.replace(IMPORT_RE, (full, prefix: string, quote: string, spec: string) => {
      if (spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("@/")) {
        const target = resolveLocal(path, spec, files);
        if (!target && spec.endsWith(".css")) {
          // A missing stylesheet shouldn't break the whole app; stub it and warn.
          warnings.push({ file: path, message: `Stylesheet "${spec}" does not exist (ignored)` });
          modules["@app/__missing.css"] ??= "export default {};";
          return `${prefix}${quote}@app/__missing.css${quote}`;
        }
        if (!target) {
          errors.push({ file: path, message: `Cannot find module "${spec}"` });
          return full;
        }
        return `${prefix}${quote}@app/${target}${quote}`;
      }
      if (/^https?:\/\//.test(spec)) return full;
      if (spec.endsWith(".css")) {
        // Package stylesheets ("pkg/dist/styles.css"). Tailwind's own CSS is a no-op because
        // the runtime already loads Tailwind; anything else becomes a <link> to the CDN copy.
        const cssModule = `@pkgcss/${spec}`;
        if (!modules[cssModule]) {
          const pkg = packageName(spec);
          modules[cssModule] =
            pkg === "tailwindcss"
              ? "export default {};"
              : `const l = document.createElement("link"); l.rel = "stylesheet"; ` +
                `l.href = ${JSON.stringify(`https://esm.sh/${pkg}${versionFor(pkg, deps)}${spec.slice(pkg.length)}`)}; ` +
                `document.head.appendChild(l); export default {};`;
        }
        return `${prefix}${quote}${cssModule}${quote}`;
      }
      const pkgName = packageName(spec);
      if (!(pkgName in imports) && pkgName !== "react" && pkgName !== "react-dom") {
        const url = `https://esm.sh/${pkgName}${versionFor(pkgName, deps)}`;
        // Pinning react via ?deps makes esm.sh resolve React to the same module URL we
        // map "react" to, so the whole app shares ONE React instance (hooks work).
        imports[pkgName] = `${url}?deps=react@${REACT_VERSION},react-dom@${REACT_VERSION}`;
        imports[`${pkgName}/`] = `${url}/`;
      }
      return full;
    });
    modules[`@app/${path}`] = code;
  }

  const entry =
    ENTRY_CANDIDATES.find((c) => `@app/${c}` in modules) ??
    (["src/App.jsx", "src/App.tsx", "App.jsx"].find((c) => `@app/${c}` in modules) ? "__auto_mount__" : null);
  if (entry === "__auto_mount__") {
    const app = ["src/App.jsx", "src/App.tsx", "App.jsx"].find((c) => `@app/${c}` in modules)!;
    modules["@app/__mount__.js"] =
      `import { createRoot } from "react-dom/client"; import { jsx } from "react/jsx-runtime"; import App from "@app/${app}"; ` +
      `createRoot(document.getElementById("root")).render(jsx(App, {}));`;
  }

  // Keep <title> and any <link>/<meta> from the project's index.html; scripts are ignored.
  const indexHtml = files["index.html"] ?? "";
  const title = indexHtml.match(/<title>([^<]*)<\/title>/i)?.[1]?.trim() ?? "Codaq app";
  const head = (indexHtml.match(/<(link|meta)\b[^>]*>/gi) ?? []).filter((t) => !/charset|viewport/i.test(t)).join("\n");

  return {
    modules,
    imports,
    entry: entry === "__auto_mount__" ? "@app/__mount__.js" : entry ? `@app/${entry}` : null,
    html: { title, head },
    errors,
    warnings,
  };
}
