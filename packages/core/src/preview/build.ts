import { transform } from "sucrase";
import { injectSourceLocations } from "../visual/avt.js";
import { SHADCN_TAILWIND_CONFIG } from "./theme.js";

/**
 * In-browser app builder used by the live preview and by Publish (so what users preview is
 * exactly what goes live). No servers involved.
 *
 * Starting from the entry file it follows imports, transpiles each reachable file with
 * Sucrase into a plain ES module and rewrites imports:
 *   - local files        → "@app/<path>" (resolved through an import map of data: URLs)
 *   - npm packages       → full esm.sh URLs, pinned to one shared React
 *   - stylesheets/assets → small modules that inject the CSS or return a URL
 * Files that the entry never imports (e.g. a server/ folder) are ignored.
 */

export type FileMap = Record<string, string>;

export interface BuildIssue {
  file: string;
  message: string;
}

export interface BuildOutput {
  /** Transpiled modules keyed by specifier ("@app/src/App.jsx", "@pkgcss/…"). */
  modules: Record<string, string>;
  /** Import map entries for bare specifiers that stay bare (React). */
  imports: Record<string, string>;
  entry: string | null;
  /**
   * `document`: a plain HTML project's own page (no JS entry), shown as written.
   * `tailwindConfig`: a Tailwind theme preset for the page (shadcn/ui projects only).
   */
  html: { title: string; head: string; document?: string; tailwindConfig?: Record<string, unknown> };
  errors: BuildIssue[];
  /** Non-fatal issues, e.g. a missing image that was replaced by a placeholder. */
  warnings: BuildIssue[];
}

export const REACT_VERSION = "18.3.1";
const ESM = "https://esm.sh";
/** Every package is built against this React so the whole app shares one copy (hooks need it). */
const SHARED_DEPS = `deps=react@${REACT_VERSION},react-dom@${REACT_VERSION}`;

const CODE_EXT = /\.(jsx?|tsx?|mjs|cjs)$/;
const ASSET_EXT = /\.(png|jpe?g|gif|webp|avif|ico|bmp|mp4|webm|mp3|wav|woff2?|ttf|otf)$/i;
const RESOLVE_EXT = ["", ".jsx", ".tsx", ".js", ".ts", ".mjs", "/index.jsx", "/index.tsx", "/index.js", "/index.ts"];
const ENTRY_CANDIDATES = [
  "src/main.jsx", "src/main.tsx", "src/main.js", "src/main.ts",
  "src/index.jsx", "src/index.tsx", "src/index.js", "src/index.ts",
  "main.jsx", "main.tsx", "index.jsx", "index.tsx",
];
const APP_CANDIDATES = ["src/App.jsx", "src/App.tsx", "src/App.js", "App.jsx", "App.tsx"];

/** A 1x1 transparent image used when an imported image file doesn't exist. */
const PLACEHOLDER_IMAGE =
  "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="100%" height="100%" fill="#e5e7eb"/></svg>');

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
  const candidates: string[] = [];
  if (spec.startsWith("@/")) candidates.push(`src/${spec.slice(2)}`);
  else if (spec.startsWith("~/")) candidates.push(`src/${spec.slice(2)}`);
  else if (spec.startsWith("/")) candidates.push(spec.slice(1), `public/${spec.slice(1)}`);
  else candidates.push(normalize(`${dirname(from)}/${spec}`));
  for (const base of candidates) {
    for (const ext of RESOLVE_EXT) {
      const p = normalize(base + ext);
      if (p in files) return p;
    }
  }
  return null;
}

const isLocal = (spec: string) => spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("@/") || spec.startsWith("~/");

/** "lucide-react/dist/x" → "lucide-react"; "@scope/pkg/sub" → "@scope/pkg". */
export function packageName(spec: string): string {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

function versionFor(pkg: string, deps: Record<string, string>): string {
  const m = deps[pkg]?.match(/\d+(\.\d+){0,2}/);
  if (m) return `@${m[0]}`;
  return DEFAULT_VERSIONS[pkg] ? `@${DEFAULT_VERSIONS[pkg]}` : "";
}

/** Bare npm specifier → esm.sh URL. React stays bare so it resolves through the import map. */
export function packageUrl(spec: string, deps: Record<string, string>): string | null {
  const pkg = packageName(spec);
  if (pkg === "react" || pkg === "react-dom") return null;
  const sub = spec.slice(pkg.length); // "" or "/sub/path"
  return `${ESM}/${pkg}${versionFor(pkg, deps)}${sub}?${SHARED_DEPS}`;
}

// import x from "y" | import "y" | export … from "y" | import("y")
const IMPORT_RE = /(\bimport\s*(?:[\w*{}\s,$]+?\s*from\s*)?|\bexport\s*(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s*from\s*|\bimport\s*\(\s*)(["'])([^"']+)\2/g;

/**
 * Where the build will run:
 *  - "preview": a sandboxed srcdoc iframe with no real URL, so routers use in-memory history.
 *  - "publish": a real page on the apps CDN, so routers use hash history (works on any path).
 */
export type BuildTarget = "preview" | "publish";

const ROUTERS: Record<BuildTarget, { component: string; factory: string }> = {
  preview: { component: "MemoryRouter", factory: "createMemoryRouter" },
  publish: { component: "HashRouter", factory: "createHashRouter" },
};

/**
 * Small source fixes so common generated code runs as a single static page:
 *  - BrowserRouter / HashRouter (and their create* factories) → the router for the target
 *  - import.meta.env → a plain object (Vite-style env access)
 */
export function adaptSource(code: string, target: BuildTarget): string {
  if (/react-router(-dom)?/.test(code)) {
    const { component, factory } = ROUTERS[target];
    // Swap the router inside the import list, keeping the local name the app uses:
    //   { BrowserRouter }              → { MemoryRouter as BrowserRouter }
    //   { HashRouter as Router }       → { MemoryRouter as Router }
    const swap = (names: string, from: RegExp, to: string) =>
      names.replace(from, (_m, original: string, alias?: string) => (alias ? `${to} as ${alias}` : original === to ? to : `${to} as ${original}`));
    code = code.replace(/\bimport\s*\{([^}]*)\}\s*from\s*(["'])react-router(-dom)?\2/g, (m, names: string) => {
      let next = swap(names, /\b(BrowserRouter|HashRouter)\b(?:\s+as\s+([A-Za-z_$][\w$]*))?/g, component);
      next = swap(next, /\b(createBrowserRouter|createHashRouter)\b(?:\s+as\s+([A-Za-z_$][\w$]*))?/g, factory);
      return m.replace(names, next);
    });
  }
  return code.replace(/\bimport\.meta\.env\b/g, "window.__codaqEnv");
}

/**
 * Versions used when package.json doesn't name one. Pinned to the major version the agent is
 * instructed to write for, so "latest" on the CDN can't silently switch to a breaking release.
 */
const DEFAULT_VERSIONS: Record<string, string> = {
  "react-router-dom": "6.30.6",
  "react-router": "6.30.6",
  "lucide-react": "0.460.0",
  recharts: "2.15.0",
  "framer-motion": "11.15.0",
};

function readDeps(files: FileMap, errors: BuildIssue[]): Record<string, string> {
  if (!files["package.json"]) return {};
  try {
    const pkg = JSON.parse(files["package.json"]);
    return { ...(pkg.devDependencies ?? {}), ...(pkg.dependencies ?? {}) };
  } catch {
    errors.push({ file: "package.json", message: "package.json is not valid JSON" });
    return {};
  }
}

export function findEntry(files: FileMap): { entry: string | null; autoMount: string | null } {
  const entry = ENTRY_CANDIDATES.find((c) => c in files);
  if (entry) return { entry, autoMount: null };
  // index.html may point at the entry: <script type="module" src="/src/whatever.jsx">
  const src = files["index.html"]?.match(/<script[^>]+type=["']module["'][^>]+src=["']\/?([^"']+)["']/i)?.[1];
  if (src && src in files) return { entry: src, autoMount: null };
  const app = APP_CANDIDATES.find((c) => c in files);
  return { entry: null, autoMount: app ?? null };
}

export interface BuildOptions {
  /**
   * The agent is still writing: imports of files that don't exist yet become empty placeholder
   * components, so the preview shows everything written so far instead of an error.
   */
  streaming?: boolean;
  /**
   * Visual editing: every JSX element gets data-codaq-loc="file:offset" so a click in the
   * preview maps to its source. Preview target only; never set for Publish.
   */
  visualEdit?: boolean;
}

/** Names imported by `import A, { B, C as D } from …` (the names the stub must export). */
function importedNames(prefix: string): { hasDefault: boolean; named: string[] } {
  const named = (prefix.match(/\{([^}]*)\}/)?.[1] ?? "")
    .split(",")
    .map((n) => n.trim().split(/\s+as\s+/)[0]!.trim())
    .filter((n) => /^[A-Za-z_$][\w$]*$/.test(n) && n !== "default");
  return { hasDefault: /import\s+[A-Za-z_$][\w$]*\s*(,|from)/.test(prefix), named };
}

function pendingStub(names: string[]): string {
  const exports = names.map((n) => `export const ${n} = Pending;`).join(" ");
  return `const Pending = () => null; export default Pending; ${exports}`;
}

/** What a transpiled module exports: whether it has a default, and its named exports. */
function exportsOf(code: string): { default: boolean; named: Set<string>; star: boolean } {
  const named = new Set<string>();
  for (const m of code.matchAll(/export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/g)) named.add(m[1]!);
  for (const m of code.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1]!.split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) named.add(name);
    }
  }
  return { default: /export\s+default\b/.test(code) || named.has("default"), named, star: /export\s*\*\s*from/.test(code) };
}

/**
 * React Router v6 throws if a <Route> is rendered anywhere except inside <Routes>. The CDN build
 * of the router strips its error messages, so in the browser this shows up as a bare "Error" with
 * nothing useful for the user or the automatic fix. Catch it here, where we can name the file.
 */
function checkRouteNesting(files: FileMap, used: Set<string>): BuildIssue[] {
  const routerSources = [...used].filter((p) => CODE_EXT.test(p) && /from\s*["']react-router(-dom)?["']/.test(files[p] ?? ""));
  // Route objects (createXRouter / useRoutes / createRoutesFromElements) don't need <Routes>.
  const usesRoutes = routerSources.some((p) => /<Routes\b|\buseRoutes\s*\(|createRoutesFromElements|create\w*Router\s*\(/.test(files[p]!));
  if (usesRoutes) return [];
  return routerSources
    .filter((p) => /<Route\b/.test(files[p]!))
    .map((file) => ({
      file,
      message: 'Every <Route> must be inside <Routes> (React Router v6). Import Routes from "react-router-dom" and wrap the <Route> elements in <Routes>…</Routes>.',
    }));
}

interface ImportEdge {
  from: string;
  to: string;
  hasDefault: boolean;
  named: string[];
}

export function buildApp(files: FileMap, target: BuildTarget = "preview", options: BuildOptions = {}): BuildOutput {
  const errors: BuildIssue[] = [];
  const warnings: BuildIssue[] = [];
  const deps = readDeps(files, errors);
  const modules: Record<string, string> = {};
  const imports: Record<string, string> = {
    react: `${ESM}/react@${REACT_VERSION}`,
    "react/": `${ESM}/react@${REACT_VERSION}/`,
    "react-dom": `${ESM}/react-dom@${REACT_VERSION}`,
    "react-dom/": `${ESM}/react-dom@${REACT_VERSION}/`,
  };

  const edges: ImportEdge[] = [];
  const { entry, autoMount } = findEntry(files);
  const queue: string[] = [];
  const seen = new Set<string>();
  const enqueue = (p: string) => {
    if (!seen.has(p)) {
      seen.add(p);
      queue.push(p);
    }
  };

  if (entry) enqueue(entry);
  if (autoMount) {
    enqueue(autoMount);
    modules["@app/__mount__.js"] =
      `import { createRoot } from "react-dom/client"; import { jsx } from "react/jsx-runtime"; import App from "@app/${autoMount}"; ` +
      `createRoot(document.getElementById("root")).render(jsx(App, {}));`;
  }

  while (queue.length) {
    const path = queue.shift()!;
    const source = files[path] ?? "";
    const key = `@app/${path}`;

    if (path.endsWith(".css")) {
      // @import of other local CSS files is inlined by the browser via <style>; keep it simple.
      modules[key] =
        `const s = document.createElement("style"); s.dataset.file = ${JSON.stringify(path)}; ` +
        `s.textContent = ${JSON.stringify(source.replace(/@tailwind\s+\w+;?|@import\s+["']tailwindcss[^;]*;?/g, ""))}; document.head.appendChild(s); export default {};`;
      continue;
    }
    if (path.endsWith(".json")) {
      try {
        JSON.parse(source || "{}");
        modules[key] = `export default ${source.trim() || "{}"};`;
      } catch {
        errors.push({ file: path, message: "Invalid JSON" });
      }
      continue;
    }
    if (path.endsWith(".svg")) {
      modules[key] = `export default ${JSON.stringify(`data:image/svg+xml;utf8,${encodeURIComponent(source)}`)};`;
      continue;
    }
    if (!CODE_EXT.test(path)) {
      modules[key] = `export default ${JSON.stringify(PLACEHOLDER_IMAGE)};`;
      continue;
    }

    let code: string;
    try {
      const located = options.visualEdit && target === "preview" ? injectSourceLocations(path, source) : source;
      code = transform(adaptSource(located, target), {
        transforms: /\.tsx?$/.test(path) ? ["typescript", "jsx"] : ["jsx"],
        jsxRuntime: "automatic",
        production: true,
        filePath: path,
      }).code;
    } catch (e) {
      errors.push({ file: path, message: (e as Error).message });
      continue;
    }

    code = code.replace(IMPORT_RE, (full, prefix: string, quote: string, spec: string) => {
      const rewrite = (to: string) => `${prefix}${quote}${to}${quote}`;
      if (/^(https?:|data:|blob:)/.test(spec)) return full;

      if (isLocal(spec)) {
        const target = resolveLocal(path, spec, files);
        if (target) {
          enqueue(target);
          if (CODE_EXT.test(target) && /^\s*import\b/.test(prefix) && !/\(\s*$/.test(prefix)) {
            const { hasDefault, named } = importedNames(prefix);
            edges.push({ from: path, to: target, hasDefault, named });
          }
          return rewrite(`@app/${target}`);
        }
        if (spec.endsWith(".css")) {
          warnings.push({ file: path, message: `Stylesheet "${spec}" does not exist (ignored)` });
          modules["@app/__missing.css"] ??= "export default {};";
          return rewrite("@app/__missing.css");
        }
        if (options.streaming && !spec.endsWith(".css") && !ASSET_EXT.test(spec)) {
          const id = `@pending/${normalize(`${dirname(path)}/${spec}`)}`;
          const existing = modules[id]?.match(/export const (\w+)/g)?.map((x) => x.slice(13)) ?? [];
          modules[id] = pendingStub([...new Set([...existing, ...importedNames(prefix).named])]);
          return rewrite(id);
        }
        if (ASSET_EXT.test(spec) || spec.endsWith(".svg")) {
          warnings.push({ file: path, message: `File "${spec}" does not exist (showing a placeholder)` });
          modules["@app/__missing-asset.js"] ??= `export default ${JSON.stringify(PLACEHOLDER_IMAGE)};`;
          return rewrite("@app/__missing-asset.js");
        }
        errors.push({ file: path, message: `Cannot find module "${spec}"` });
        return full;
      }

      if (spec.endsWith(".css")) {
        // Package stylesheet. Tailwind's own CSS is skipped because the page already loads Tailwind.
        const pkg = packageName(spec);
        const id = `@pkgcss/${spec}`;
        modules[id] ??=
          pkg === "tailwindcss"
            ? "export default {};"
            : `const l = document.createElement("link"); l.rel = "stylesheet"; ` +
              `l.href = ${JSON.stringify(`${ESM}/${pkg}${versionFor(pkg, deps)}${spec.slice(pkg.length)}`)}; document.head.appendChild(l); export default {};`;
        return rewrite(id);
      }
      const url = packageUrl(spec, deps);
      return url ? rewrite(url) : full;
    });
    modules[key] = code;
  }

  // Catch mismatched imports/exports before the browser does ("does not provide an export named …").
  for (const e of edges) {
    const code = modules[`@app/${e.to}`];
    if (code === undefined) continue;
    const ex = exportsOf(code);
    if (ex.star) continue;
    if (e.hasDefault && !ex.default) {
      errors.push({ file: e.from, message: `"${e.to}" has no default export, but it is imported as default. Add "export default" to ${e.to} or import it by name.` });
    }
    for (const n of e.named) {
      if (!ex.named.has(n)) errors.push({ file: e.from, message: `"${e.to}" does not export "${n}".` });
    }
  }

  errors.push(...checkRouteNesting(files, seen));

  const indexHtml = files["index.html"] ?? "";
  const title = indexHtml.match(/<title>([^<]*)<\/title>/i)?.[1]?.trim() || "App";
  // Keep fonts/meta from the project's index.html; its scripts are replaced by ours.
  const head = (indexHtml.match(/<(link|meta)\b[^>]*>/gi) ?? []).filter((t) => !/charset|viewport/i.test(t)).join("\n");
  const finalEntry = entry ? `@app/${entry}` : autoMount ? "@app/__mount__.js" : null;

  return {
    modules,
    imports,
    entry: finalEntry,
    html: {
      title,
      head,
      document: finalEntry ? undefined : staticDocument(indexHtml, files),
      // shadcn/ui projects (components.json) get its Tailwind theme; nothing changes for others.
      ...(finalEntry && "components.json" in files ? { tailwindConfig: SHADCN_TAILWIND_CONFIG } : {}),
    },
    errors,
    warnings,
  };
}

/**
 * A plain HTML/CSS/JS project (no JS entry, an index.html with content) is shown as written,
 * with its local stylesheets and scripts inlined, because a srcdoc page can't fetch sibling
 * files. Without this the preview and Publish showed "Nothing to preview yet" for such apps.
 */
export function staticDocument(indexHtml: string, files: FileMap): string | undefined {
  const body = indexHtml.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? indexHtml.replace(/<head\b[\s\S]*?<\/head>/i, "");
  if (!body.replace(/<script\b[\s\S]*?<\/script>|<!--[\s\S]*?-->|<[^>]+>/gi, "").trim() && !/<(canvas|svg|img|video|iframe)\b/i.test(body)) return undefined;
  const local = (href: string) => {
    if (/^(?:[a-z]+:)?\/\//i.test(href) || href.startsWith("data:")) return null;
    const p = normalize(href.replace(/[?#].*$/, ""));
    return p in files ? files[p]! : `public/${p}` in files ? files[`public/${p}`]! : null;
  };
  const safe = (code: string, tag: string) => code.replace(new RegExp(`</${tag}`, "gi"), `<\\/${tag}`);
  return indexHtml
    .replace(/<link\b[^>]*rel=["']?stylesheet["']?[^>]*>/gi, (tag) => {
      const href = tag.match(/href=["']([^"']+)["']/i)?.[1];
      const css = href ? local(href) : null;
      return css === null ? tag : `<style>${safe(css, "style")}</style>`;
    })
    .replace(/<script\b([^>]*)\bsrc=["']([^"']+)["']([^>]*)>\s*<\/script>/gi, (tag, before: string, src: string, after: string) => {
      const js = local(src);
      return js === null ? tag : `<script${before}${after}>${safe(js, "script")}</script>`;
    });
}

export { previewDocument } from "./html.js";
export { MAX_RESTORED_STORAGE, liveRuntime, parseLiveMessage, planPreview, previewSignature, type LiveEvent, type PreviewPlan, type PreviewState } from "./live.js";
export { BADGE_HTML, withBadge } from "./badge.js";
