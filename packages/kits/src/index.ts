/**
 * Codaq kits: versioned modules and starter templates the agent adds to customer apps.
 *
 * - Modules are small, tested building blocks (payments, phone sign-in, SMS/WhatsApp, money,
 *   validation, server foundation, mobile web). `applyModules` installs them into a project with
 *   their dependencies, never overwriting a file the user changed, and upgrades files that are
 *   still exactly an older module version.
 * - Templates are complete apps (store, booking, school, POS, ajo, delivery) assembled from
 *   modules plus their own files. `matchTemplate` recognizes requests they fit.
 *
 * The project records what it has in codaq.kit.json.
 */
import { createHash } from "node:crypto";
import catalog from "./catalog.generated.json" with { type: "json" };

export type FileMap = Record<string, string>;

export interface EnvVar {
  name: string;
  secret: boolean;
  description: string;
  link?: string;
}

export interface KitModule {
  id: string;
  version: string;
  title: string;
  summary: string;
  requires: string[];
  usage: string[];
  env?: EnvVar[];
  packages?: Record<string, Record<string, unknown>>;
  /** Files an older version shipped that this one no longer has (removed on upgrade if unedited). */
  retired?: string[];
  files: FileMap;
  scaffoldFiles: FileMap;
  hashes: Record<string, string>;
}

export interface KitTemplate {
  id: string;
  version: string;
  title: string;
  summary: string;
  keywords: Record<string, number>;
  modules: string[];
  customize: string[];
  demo: { path: string; expectText: string[] };
  files: FileMap;
}

interface Catalog {
  modules: Record<string, KitModule>;
  templates: Record<string, KitTemplate>;
}

const CATALOG = catalog as unknown as Catalog;
export const KIT_FILE = "codaq.kit.json";

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

export const listModules = (): Omit<KitModule, "files" | "scaffoldFiles" | "hashes">[] =>
  Object.values(CATALOG.modules).map(({ files: _f, scaffoldFiles: _s, hashes: _h, ...m }) => m);

export const getModule = (id: string): KitModule | undefined => CATALOG.modules[id];

export const listTemplates = (): Omit<KitTemplate, "files">[] => Object.values(CATALOG.templates).map(({ files: _f, ...t }) => t);

export const getTemplate = (id: string): KitTemplate | undefined => CATALOG.templates[id];

/** Module ids with their dependencies, dependencies first. Throws on an unknown id. */
export function resolveModules(ids: string[]): string[] {
  const out: string[] = [];
  const visit = (id: string) => {
    const m = CATALOG.modules[id];
    if (!m) throw new Error(`Unknown module "${id}". Available: ${Object.keys(CATALOG.modules).join(", ")}`);
    if (out.includes(id)) return;
    m.requires.forEach(visit);
    out.push(id);
  };
  ids.forEach(visit);
  return out;
}

interface KitManifest {
  template?: { id: string; version: string };
  modules: Record<string, string>;
  hashes?: Record<string, string>;
}

function readKit(files: FileMap): KitManifest {
  try {
    const k = JSON.parse(files[KIT_FILE] ?? "{}") as Partial<KitManifest>;
    return { template: k.template, modules: k.modules ?? {}, hashes: k.hashes ?? {} };
  } catch {
    return { modules: {}, hashes: {} };
  }
}

/** Every hash a module file has had in any version we shipped (current only, plus what the project recorded). */
function knownModuleHash(path: string, content: string, kit: KitManifest): boolean {
  return kit.hashes?.[path] === sha(content);
}

function mergePackage(existing: string | undefined, add: Record<string, unknown>): { content: string; changed: boolean } {
  let pkg: Record<string, unknown> = {};
  if (existing) {
    try {
      pkg = JSON.parse(existing) as Record<string, unknown>;
    } catch {
      return { content: existing, changed: false };
    }
  }
  let changed = !existing;
  for (const [key, value] of Object.entries(add)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const current = (pkg[key] ?? {}) as Record<string, unknown>;
      for (const [k, v] of Object.entries(value)) {
        if (!(k in current)) {
          current[k] = v;
          changed = true;
        }
      }
      pkg[key] = current;
    } else if (!(key in pkg)) {
      pkg[key] = value;
      changed = true;
    }
  }
  return { content: JSON.stringify(pkg, null, 2) + "\n", changed };
}

function appendEnvExample(existing: string | undefined, vars: EnvVar[]): { content: string; changed: boolean } {
  const have = new Set((existing ?? "").split("\n").map((l) => /^#?\s*([A-Z][A-Z0-9_]*)=/.exec(l)?.[1]).filter(Boolean));
  const missing = vars.filter((v) => !have.has(v.name));
  if (!missing.length) return { content: existing ?? "", changed: false };
  const lines = missing.map((v) => `# ${v.description}${v.secret ? " (secret: set it in the project's secrets, never commit it)" : ""}\n${v.name}=`);
  const base = existing ? existing.replace(/\n*$/, "\n\n") : "# Environment variables this app reads. Copy to .env for local runs; never commit real values.\n\n";
  return { content: base + lines.join("\n\n") + "\n", changed: true };
}

export interface ApplyResult {
  files: FileMap;
  modules: { id: string; version: string; previous?: string }[];
  added: string[];
  updated: string[];
  /** Files from an older module version that this one dropped (they were still unedited). */
  removed: string[];
  unchanged: string[];
  /** Files the user changed: left as they are (pass overwrite to replace them). */
  conflicts: string[];
  env: EnvVar[];
  usage: { id: string; lines: string[] }[];
}

/**
 * Installs modules (and their dependencies) into a project. Pure: returns the new file map.
 * A file is replaced only when it's missing, already identical, or still exactly the module's
 * earlier version; anything the user edited is reported as a conflict and left alone.
 */
export function applyModules(input: FileMap, ids: string[], opts: { overwrite?: boolean } = {}): ApplyResult {
  const files: FileMap = { ...input };
  const kit = readKit(files);
  const order = resolveModules(ids);
  const result: ApplyResult = { files, modules: [], added: [], updated: [], removed: [], unchanged: [], conflicts: [], env: [], usage: [] };
  const hashes: Record<string, string> = { ...(kit.hashes ?? {}) };

  for (const id of order) {
    const m = CATALOG.modules[id]!;
    for (const [path, content] of Object.entries(m.files)) {
      const current = files[path];
      if (current === undefined) {
        files[path] = content;
        result.added.push(path);
      } else if (current === content) {
        result.unchanged.push(path);
      } else if (opts.overwrite || knownModuleHash(path, current, kit)) {
        files[path] = content;
        result.updated.push(path);
      } else {
        result.conflicts.push(path);
        continue;
      }
      hashes[path] = m.hashes[path]!;
    }
    for (const path of m.retired ?? []) {
      const current = files[path];
      if (current === undefined) continue;
      if (opts.overwrite || knownModuleHash(path, current, kit)) {
        delete files[path];
        delete hashes[path];
        result.removed.push(path);
      } else {
        result.conflicts.push(path);
      }
    }
    for (const [path, content] of Object.entries(m.scaffoldFiles ?? {})) {
      if (files[path] === undefined) {
        files[path] = content;
        result.added.push(path);
      }
    }
    for (const [path, add] of Object.entries(m.packages ?? {})) {
      const merged = mergePackage(files[path], add);
      if (merged.changed) {
        if (files[path] === undefined) result.added.push(path);
        else result.updated.push(path);
        files[path] = merged.content;
      }
    }
    if (m.env?.length) result.env.push(...m.env);
    result.modules.push({ id, version: m.version, ...(kit.modules[id] && kit.modules[id] !== m.version ? { previous: kit.modules[id] } : {}) });
    result.usage.push({ id, lines: m.usage });
  }
  if (result.env.length) {
    const env = appendEnvExample(files[".env.example"], result.env);
    if (env.changed) {
      if (files[".env.example"] === undefined) result.added.push(".env.example");
      else result.updated.push(".env.example");
      files[".env.example"] = env.content;
    }
  }
  const manifest: KitManifest = { ...(kit.template ? { template: kit.template } : {}), modules: { ...kit.modules, ...Object.fromEntries(result.modules.map((m) => [m.id, m.version])) }, hashes };
  files[KIT_FILE] = JSON.stringify(manifest, null, 2) + "\n";
  return result;
}

/** A template's files, with the app name filled in. Records file hashes so later upgrades are safe. */
export function templateFiles(id: string, opts: { appName?: string } = {}): FileMap {
  const t = CATALOG.templates[id];
  if (!t) throw new Error(`Unknown template "${id}". Available: ${Object.keys(CATALOG.templates).join(", ")}`);
  const files: FileMap = { ...t.files };
  if (opts.appName) {
    const name = opts.appName.replace(/["\\<>`$]/g, "").trim().slice(0, 60);
    if (name) {
      if (files["src/config.js"]) files["src/config.js"] = files["src/config.js"].replace(/export const APP_NAME = "[^"]*";/, `export const APP_NAME = ${JSON.stringify(name)};`);
      if (files["index.html"]) files["index.html"] = files["index.html"].replace(/<title>[^<]*<\/title>/, `<title>${name}</title>`);
    }
  }
  const hashes: Record<string, string> = {};
  for (const mid of t.modules) for (const [p, h] of Object.entries(CATALOG.modules[mid]!.hashes)) if (files[p] !== undefined && sha(files[p]!) === h) hashes[p] = h;
  const kit = JSON.parse(files[KIT_FILE] ?? "{}") as KitManifest;
  files[KIT_FILE] = JSON.stringify({ ...kit, hashes }, null, 2) + "\n";
  return files;
}

const normalize = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9₦]+/g, " ")} `;

/**
 * The template that best fits a request, or null. Scores weighted keyword phrases; a template
 * must reach 3 points (e.g. one strong phrase like "ajo" or "point of sale", or two weaker ones).
 */
export function matchTemplate(prompt: string): { id: string; title: string; score: number } | null {
  const text = normalize(prompt);
  let best: { id: string; title: string; score: number } | null = null;
  for (const t of Object.values(CATALOG.templates)) {
    let score = 0;
    for (const [phrase, weight] of Object.entries(t.keywords)) if (text.includes(normalize(phrase))) score += weight;
    if (score >= 3 && (!best || score > best.score)) best = { id: t.id, title: t.title, score };
  }
  return best;
}

/** A short catalog for the agent's system prompt. */
export function catalogSummary(): string {
  const mods = listModules().map((m) => `- ${m.id}@${m.version}: ${m.title}. ${m.summary}`);
  const tpls = listTemplates().map((t) => `- ${t.id}@${t.version}: ${t.title}. ${t.summary}`);
  return ["Modules (add_module):", ...mods, "", "Starter templates (use_template):", ...tpls].join("\n");
}
