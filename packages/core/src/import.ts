/**
 * Project import rules, shared by the browser (zip / folder / file upload) and the API
 * (GitHub / GitLab import) so both produce the same project from the same source.
 *
 * Projects store UTF-8 text files only, within PROJECT_LIMITS. Dependencies, build output,
 * VCS metadata and binary files are skipped; if a repo is still too big, the most useful
 * files are kept first (root config, then source by depth) and the rest reported as skipped.
 */

export const PROJECT_LIMITS = {
  maxFiles: 200,
  maxFileBytes: 200_000,
  maxProjectBytes: 2_000_000,
} as const;

/** Largest archive (zip) the importers will read. */
export const MAX_IMPORT_ARCHIVE_BYTES = 30_000_000;

export type SkipReason = "dependency-or-build" | "binary" | "too-large" | "over-limit" | "invalid-path" | "secret";

export interface ImportEntry {
  path: string;
  bytes: Uint8Array;
}

export interface ImportResult {
  files: Record<string, string>;
  skipped: { path: string; reason: SkipReason }[];
  totalBytes: number;
}

const SKIP_DIRS = new Set([
  "node_modules", ".git", ".hg", ".svn", "dist", "build", "out", ".next", ".nuxt", ".svelte-kit", ".turbo", ".vercel",
  ".netlify", ".cache", ".parcel-cache", "coverage", ".nyc_output", "vendor", "__pycache__", ".pytest_cache", ".mypy_cache",
  ".venv", "venv", ".tox", "target", "obj", ".gradle", ".idea", ".vscode", ".DS_Store", "__MACOSX", ".terraform",
  "cdk.out", ".serverless", ".expo", "Pods", "DerivedData",
]);

const BINARY_EXT = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "avif", "ico", "bmp", "tif", "tiff", "psd", "heic",
  "mp3", "mp4", "mov", "avi", "webm", "wav", "ogg", "flac", "m4a",
  "woff", "woff2", "ttf", "otf", "eot",
  "zip", "gz", "tgz", "tar", "rar", "7z", "bz2", "xz", "jar", "war",
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "key", "numbers",
  "exe", "dll", "so", "dylib", "bin", "class", "o", "a", "wasm", "pyc", "node", "db", "sqlite", "sqlite3",
]);

/** Files that hold real credentials. Importing them would copy secrets into the project. */
const SECRET_FILE = /(^|\/)(\.env(\.(?!example$|sample$|template$)[\w.-]+)?|id_rsa|id_ed25519|.*\.pem|.*\.p12|.*\.pfx|.*\.keystore|credentials\.json|service-account.*\.json)$/i;

/** Lockfiles: useful, but big. Kept only while there's room. */
const LOW_PRIORITY = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|poetry\.lock|Cargo\.lock|composer\.lock|Gemfile\.lock|go\.sum)$/;

const ROOT_IMPORTANT = /^(package\.json|tsconfig[\w.-]*\.json|vite\.config\.\w+|next\.config\.\w+|index\.html|README(\.\w+)?|requirements\.txt|pyproject\.toml|go\.mod|Dockerfile|\.env\.example|tailwind\.config\.\w+|postcss\.config\.\w+)$/i;

export function normalizeImportPath(raw: string): string | null {
  const p = raw.replace(/\\/g, "/").replace(/^\.?\/+/, "").replace(/\/{2,}/g, "/");
  if (!p || p.endsWith("/") || p.length > 200 || p.split("/").includes("..") || /[\0<>:"|?*]/.test(p)) return null;
  return p;
}

/** If every path shares one top folder (GitHub zips, "my-app.zip" → "my-app/…"), drop it. */
export function stripCommonRoot(paths: string[]): (p: string) => string {
  const firsts = new Set(paths.map((p) => (p.includes("/") ? p.slice(0, p.indexOf("/")) : "")));
  if (firsts.size !== 1) return (p) => p;
  const [root] = [...firsts];
  if (!root) return (p) => p;
  return (p) => p.slice(root.length + 1);
}

function looksBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8000);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

function rank(path: string): number {
  if (!path.includes("/") && ROOT_IMPORTANT.test(path)) return 0;
  if (LOW_PRIORITY.test(path)) return 9;
  const depth = path.split("/").length;
  const inSource = /^(src|app|pages|components|lib|server|api|public|routes|styles)\//.test(path) ? 0 : 1;
  return 1 + inSource + Math.min(depth, 6);
}

export function selectImportFiles(entries: ImportEntry[], limits: { maxFiles: number; maxFileBytes: number; maxProjectBytes: number } = PROJECT_LIMITS): ImportResult {
  const skipped: ImportResult["skipped"] = [];
  const cleaned: ImportEntry[] = [];
  for (const e of entries) {
    const p = normalizeImportPath(e.path);
    if (!p) continue; // directories and junk entries
    cleaned.push({ path: p, bytes: e.bytes });
  }
  const strip = stripCommonRoot(cleaned.map((e) => e.path));
  const candidates: { path: string; text: string; bytes: number }[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });

  for (const e of cleaned) {
    const path = strip(e.path);
    if (!path) continue;
    const parts = path.split("/");
    if (parts.slice(0, -1).some((d) => SKIP_DIRS.has(d)) || SKIP_DIRS.has(parts[parts.length - 1]!)) {
      skipped.push({ path, reason: "dependency-or-build" });
      continue;
    }
    if (SECRET_FILE.test(path)) {
      skipped.push({ path, reason: "secret" });
      continue;
    }
    const ext = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1).toLowerCase() : "";
    if (BINARY_EXT.has(ext) || looksBinary(e.bytes)) {
      skipped.push({ path, reason: "binary" });
      continue;
    }
    if (e.bytes.length > limits.maxFileBytes) {
      skipped.push({ path, reason: "too-large" });
      continue;
    }
    let text: string;
    try {
      text = decoder.decode(e.bytes);
    } catch {
      skipped.push({ path, reason: "binary" });
      continue;
    }
    candidates.push({ path, text, bytes: e.bytes.length });
  }

  candidates.sort((a, b) => rank(a.path) - rank(b.path) || a.path.localeCompare(b.path));
  const files: Record<string, string> = {};
  let total = 0;
  let count = 0;
  for (const c of candidates) {
    if (count >= limits.maxFiles || total + c.bytes > limits.maxProjectBytes) {
      skipped.push({ path: c.path, reason: "over-limit" });
      continue;
    }
    files[c.path] = c.text;
    total += c.bytes;
    count++;
  }
  return { files, skipped, totalBytes: total };
}

/** One-line human summary of what was skipped, e.g. "312 dependency/build files, 14 images or binaries". */
export function describeSkipped(skipped: ImportResult["skipped"]): string {
  const counts: Partial<Record<SkipReason, number>> = {};
  for (const s of skipped) counts[s.reason] = (counts[s.reason] ?? 0) + 1;
  const label: Record<SkipReason, string> = {
    "dependency-or-build": "dependency/build files",
    binary: "images or other binary files",
    "too-large": "files over 200 KB",
    "over-limit": "files over the project limit",
    "invalid-path": "files with invalid names",
    secret: "secret files (.env, keys)",
  };
  return (Object.entries(counts) as [SkipReason, number][]).map(([r, n]) => `${n} ${label[r]}`).join(", ");
}

export type GitHost = "github" | "gitlab";

/**
 * Parses "owner/repo", "https://github.com/owner/repo", ".../tree/branch",
 * "git@github.com:owner/repo.git" and the GitLab equivalents (nested groups allowed).
 */
export function parseRepoRef(input: string, defaultHost: GitHost = "github"): { host: GitHost; path: string; ref?: string } | null {
  let s = input.trim().replace(/\.git$/, "").replace(/\/+$/, "");
  let host: GitHost = defaultHost;
  const ssh = /^git@(github\.com|gitlab\.com):(.+)$/.exec(s);
  if (ssh) {
    host = ssh[1] === "gitlab.com" ? "gitlab" : "github";
    s = ssh[2]!;
  } else if (/^https?:\/\//i.test(s) || /^(www\.)?(github|gitlab)\.com\//i.test(s)) {
    let url: URL;
    try {
      url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    } catch {
      return null;
    }
    const h = url.hostname.replace(/^www\./, "");
    if (h === "github.com") host = "github";
    else if (h === "gitlab.com") host = "gitlab";
    else return null;
    s = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  }
  let ref: string | undefined;
  const tree = host === "github" ? /^([^/]+\/[^/]+)\/tree\/(.+)$/.exec(s) : /^(.+?)\/-\/tree\/(.+)$/.exec(s);
  if (tree) {
    s = tree[1]!;
    ref = tree[2];
  }
  const segs = s.split("/").filter(Boolean);
  if (host === "github" ? segs.length !== 2 : segs.length < 2) return null;
  if (!segs.every((x) => /^[\w.-]+$/.test(x))) return null;
  return { host, path: segs.join("/"), ref };
}
