/**
 * A compact map of the project for the start of every agent task, so the agent knows the stack,
 * the entry points and how files connect before it spends calls on list_files and reading files
 * one by one (the "repo map" idea from Aider and the file map our long-task hand-off already uses).
 * It's derived from the files themselves: nothing is guessed, nothing counts as read (edits still
 * need read_file first).
 */
import type { FileMap } from "./tools.js";

const MAX_FILES = 80;
const MAX_CHARS = 5_000;
const CODE = /\.(jsx?|tsx?|mjs|cjs|py|go|vue|svelte)$/;
const SKIP = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|node_modules\/|dist\/|build\/|\.codaq\/brand\/)/;

/** Local imports of a JS/TS file, resolved to project paths where the file exists. */
export function localImports(path: string, src: string, files: FileMap): string[] {
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const out = new Set<string>();
  for (const m of src.matchAll(/(?:import\s[^'"]*?from\s*|import\s*\(\s*|require\s*\(\s*|^\s*import\s*)["'](\.{1,2}\/[^"']+|@\/[^"']+)["']/gm)) {
    const spec = m[1]!;
    const base = spec.startsWith("@/") ? `src/${spec.slice(2)}` : join(dir, spec);
    const hit = [base, ...["js", "jsx", "ts", "tsx", "mjs", "css"].map((e) => `${base}.${e}`), ...["js", "jsx", "ts", "tsx"].map((e) => `${base}/index.${e}`)].find((p) => p in files);
    if (hit) out.add(hit);
  }
  return [...out];
}

function join(dir: string, rel: string): string {
  const parts = dir ? dir.split("/") : [];
  for (const seg of rel.split("/")) {
    if (seg === "." || !seg) continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

function stackLine(files: FileMap): string {
  const bits: string[] = [];
  const pkgs = Object.keys(files).filter((p) => /(^|\/)package\.json$/.test(p) && !SKIP.test(p));
  for (const p of pkgs.slice(0, 3)) {
    try {
      const pkg = JSON.parse(files[p]!) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; scripts?: Record<string, string> };
      const deps = Object.entries({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }).slice(0, 18).map(([n, v]) => `${n}@${v}`);
      const scripts = Object.keys(pkg.scripts ?? {}).slice(0, 8);
      bits.push(`${p}: ${deps.join(", ") || "no dependencies"}${scripts.length ? ` · scripts: ${scripts.join(", ")}` : ""}`);
    } catch {
      bits.push(`${p}: (not valid JSON)`);
    }
  }
  for (const p of Object.keys(files).filter((f) => /(^|\/)(requirements\.txt|go\.mod|pyproject\.toml)$/.test(f)).slice(0, 2)) {
    bits.push(`${p}: ${files[p]!.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).slice(0, 12).join(", ")}`);
  }
  return bits.join("\n");
}

/** The map, or "" for tiny projects (the agent reads those directly). */
export function projectMap(files: FileMap): string {
  const paths = Object.keys(files).filter((p) => !SKIP.test(p)).sort();
  if (paths.length < 4) return "";
  const importedBy = new Map<string, number>();
  const rows: string[] = [];
  const imports = new Map<string, string[]>();
  for (const p of paths) {
    if (!CODE.test(p)) continue;
    const imps = /\.(jsx?|tsx?|mjs|cjs)$/.test(p) ? localImports(p, files[p]!, files) : [];
    imports.set(p, imps);
    for (const i of imps) importedBy.set(i, (importedBy.get(i) ?? 0) + 1);
  }
  for (const p of paths.slice(0, MAX_FILES)) {
    const src = files[p]!;
    const lines = src.split("\n").length;
    if (!CODE.test(p)) {
      rows.push(`${p} (${lines} lines)`);
      continue;
    }
    const names = [...new Set([...src.matchAll(/export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|class|let)\s+([A-Za-z0-9_$]+)/g)].map((m) => m[1]!))].slice(0, 6);
    const pyDefs = /\.py$/.test(p) ? [...src.matchAll(/^(?:async\s+)?def\s+([A-Za-z0-9_]+)|^class\s+([A-Za-z0-9_]+)/gm)].map((m) => m[1] ?? m[2]!).slice(0, 6) : [];
    const routes = [...src.matchAll(/<Route\s+[^>]*path=["']([^"']+)["']/g)].map((m) => m[1]!).slice(0, 8);
    const endpoints = [...src.matchAll(/\b(?:app|router|server)\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)/g), ...src.matchAll(/@(?:app|router)\.(get|post|put|patch|delete)\(\s*["']([^"']+)/g)].map((m) => `${m[1]!.toUpperCase()} ${m[2]}`).slice(0, 8);
    const imps = (imports.get(p) ?? []).slice(0, 6);
    const parts = [
      `${lines} lines`,
      names.length ? `exports ${names.join(", ")}` : pyDefs.length ? `defines ${pyDefs.join(", ")}` : "",
      routes.length ? `routes ${routes.join(" ")}` : "",
      endpoints.length ? `endpoints ${endpoints.join(", ")}` : "",
      imps.length ? `imports ${imps.join(", ")}` : "",
      importedBy.get(p) ? `used by ${importedBy.get(p)}` : "",
    ].filter(Boolean);
    rows.push(`${p} (${parts.join("; ")})`);
  }
  if (paths.length > MAX_FILES) rows.push(`… and ${paths.length - MAX_FILES} more files (list_files)`);
  const stack = stackLine(files);
  let text = `[Codaq: project map, from the current files (read a file before editing it)]\n${stack ? `${stack}\n` : ""}${rows.join("\n")}`;
  if (text.length > MAX_CHARS) text = `${text.slice(0, MAX_CHARS)}\n… (more in list_files)`;
  return `${text}\n[End of project map]`;
}
