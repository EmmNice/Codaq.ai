/**
 * Supply-chain vetting for dependencies the agent declares.
 *
 *  - Every npm / PyPI package must exist in the public registry. Models sometimes invent
 *    package names, and attackers register those names ("slopsquatting").
 *  - Names one edit away from a popular package are flagged as possible typosquats.
 *  - Floating versions ("*", "latest", "") are pinned to the current release.
 */
import type { Finding } from "@codaq/core";

export const POPULAR_NPM = [
  "react", "react-dom", "react-router-dom", "next", "vue", "svelte", "express", "fastify", "axios", "lodash",
  "zod", "prisma", "@prisma/client", "mongoose", "pg", "mysql2", "sequelize", "typeorm", "drizzle-orm", "redis",
  "jsonwebtoken", "bcrypt", "bcryptjs", "dotenv", "cors", "helmet", "stripe", "uuid", "dayjs", "date-fns",
  "moment", "recharts", "chart.js", "lucide-react", "framer-motion", "tailwindcss", "clsx", "classnames",
  "socket.io", "socket.io-client", "nodemailer", "multer", "sharp", "winston", "pino", "jest", "vitest",
  "typescript", "eslint", "prettier", "webpack", "vite", "esbuild", "@tanstack/react-query", "zustand", "redux",
  "@reduxjs/toolkit", "react-hook-form", "yup", "formik", "styled-components", "@emotion/react", "three",
  "d3", "leaflet", "react-leaflet", "firebase", "@supabase/supabase-js", "openai", "@anthropic-ai/sdk",
];
export const POPULAR_PYPI = [
  "requests", "flask", "django", "fastapi", "uvicorn", "pydantic", "sqlalchemy", "psycopg2", "psycopg2-binary",
  "numpy", "pandas", "boto3", "celery", "redis", "pytest", "python-dotenv", "httpx", "jinja2", "gunicorn",
  "alembic", "stripe", "openai", "anthropic", "pillow", "scipy", "scikit-learn", "matplotlib", "beautifulsoup4",
];

const REGISTRY_TIMEOUT_MS = 3000;
const MAX_PACKAGES = 60;

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length]![b.length]!;
}

export function typosquatOf(name: string, popular: string[]): string | null {
  if (popular.includes(name)) return null;
  const hit = popular.find((p) => p.length > 3 && editDistance(name, p) === 1);
  return hit ?? null;
}

async function fetchJson(url: string): Promise<{ ok: boolean; status: number; body?: any }> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS), headers: { accept: "application/json" } });
    return { ok: res.ok, status: res.status, body: res.ok ? await res.json() : undefined };
  } catch {
    return { ok: false, status: 0 };
  }
}

const VALID_NPM_NAME = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;
const FLOATING = /^(\*|latest|x|)$/i;

export interface VettingResult {
  findings: Finding[];
  /** Updated file contents (e.g. package.json with pinned versions), only if changed. */
  patched: Record<string, string>;
}

export async function vetDependencies(files: Record<string, string>): Promise<VettingResult> {
  const findings: Finding[] = [];
  const patched: Record<string, string> = {};

  // ── npm ────────────────────────────────────────────────────────────────────
  for (const [path, content] of Object.entries(files)) {
    if (!/(^|\/)package\.json$/.test(path)) continue;
    let pkg: Record<string, any>;
    try {
      pkg = JSON.parse(content);
    } catch {
      findings.push({ rule: "deps.invalid-manifest", severity: "MEDIUM", file: path, line: 1, message: "package.json is not valid JSON." });
      continue;
    }
    let changed = false;
    const sections = ["dependencies", "devDependencies"].filter((s) => pkg[s] && typeof pkg[s] === "object");
    const entries = sections.flatMap((s) => Object.entries(pkg[s] as Record<string, string>).map(([n, v]) => ({ section: s, name: n, version: String(v) })));

    await Promise.all(
      entries.slice(0, MAX_PACKAGES).map(async ({ section, name, version }) => {
        if (!VALID_NPM_NAME.test(name)) {
          findings.push({ rule: "deps.invalid-name", severity: "HIGH", file: path, line: 1, message: `"${name}" is not a valid npm package name.` });
          return;
        }
        if (/^(file:|link:|git\+|https?:|github:)/.test(version)) {
          findings.push({ rule: "deps.non-registry", severity: "MEDIUM", file: path, line: 1, message: `"${name}" installs from ${version.split(":")[0]} instead of the npm registry.` });
          return;
        }
        const squat = typosquatOf(name, POPULAR_NPM);
        if (squat) {
          findings.push({ rule: "deps.typosquat", severity: "HIGH", file: path, line: 1, message: `"${name}" looks like a misspelling of "${squat}".` });
        }
        const meta = await fetchJson(`https://registry.npmjs.org/${name.replace("/", "%2F")}`);
        if (meta.status === 404) {
          findings.push({ rule: "deps.not-found", severity: "HIGH", file: path, line: 1, message: `"${name}" does not exist on npm. It may be a hallucinated or malicious name.` });
          return;
        }
        if (!meta.ok) return; // registry unreachable: don't block the user
        if (meta.body?.time?.unpublished) {
          findings.push({ rule: "deps.unpublished", severity: "HIGH", file: path, line: 1, message: `"${name}" has been unpublished from npm.` });
          return;
        }
        if (meta.body?.versions && typeof meta.body.versions === "object") {
          const latest = meta.body["dist-tags"]?.latest as string | undefined;
          const deprecated = latest ? meta.body.versions[latest]?.deprecated : undefined;
          if (deprecated) findings.push({ rule: "deps.deprecated", severity: "LOW", file: path, line: 1, message: `"${name}" is deprecated: ${String(deprecated).slice(0, 140)}` });
          if (FLOATING.test(version.trim()) && latest) {
            pkg[section][name] = `^${latest}`;
            changed = true;
          }
        }
      }),
    );
    if (changed) patched[path] = `${JSON.stringify(pkg, null, 2)}\n`;
  }

  // ── PyPI ───────────────────────────────────────────────────────────────────
  for (const [path, content] of Object.entries(files)) {
    if (!/(^|\/)requirements(-\w+)?\.txt$/.test(path)) continue;
    const names = content
      .split("\n")
      .map((l) => l.replace(/#.*/, "").trim())
      .filter((l) => l && !l.startsWith("-"))
      .map((l) => l.split(/[<>=!~;\[ ]/)[0]!.toLowerCase())
      .slice(0, MAX_PACKAGES);
    await Promise.all(
      names.map(async (name) => {
        const squat = typosquatOf(name, POPULAR_PYPI);
        if (squat) findings.push({ rule: "deps.typosquat", severity: "HIGH", file: path, line: 1, message: `"${name}" looks like a misspelling of "${squat}".` });
        const meta = await fetchJson(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`);
        if (meta.status === 404) {
          findings.push({ rule: "deps.not-found", severity: "HIGH", file: path, line: 1, message: `"${name}" does not exist on PyPI.` });
        }
      }),
    );
    const unpinned = content.split("\n").filter((l) => l.trim() && !l.trim().startsWith("#") && !/[=<>~]/.test(l));
    if (unpinned.length) {
      findings.push({ rule: "deps.unpinned", severity: "LOW", file: path, line: 1, message: `${unpinned.length} Python package(s) without a version pin.` });
    }
  }

  return { findings, patched };
}

/**
 * Weekly downloads of a package (npm or PyPI), or null when it can't be determined.
 * 0 means the package doesn't exist. Cached per Lambda instance.
 */
const popularityCache = new Map<string, number | null>();
export async function weeklyDownloads(name: string, ecosystem: "npm" | "pypi"): Promise<number | null> {
  const key = `${ecosystem}:${name}`;
  if (popularityCache.has(key)) return popularityCache.get(key)!;
  let n: number | null = null;
  try {
    if (ecosystem === "npm") {
      const r = await fetch(`https://api.npmjs.org/downloads/point/last-week/${encodeURIComponent(name).replace("%40", "@")}`, { signal: AbortSignal.timeout(3_000) });
      n = r.status === 404 ? 0 : r.ok ? Number(((await r.json()) as { downloads?: number }).downloads ?? 0) : null;
    } else {
      const r = await fetch(`https://pypistats.org/api/packages/${encodeURIComponent(name.toLowerCase())}/recent`, { signal: AbortSignal.timeout(3_000) });
      n = r.status === 404 ? 0 : r.ok ? Number(((await r.json()) as { data?: { last_week?: number } }).data?.last_week ?? 0) : null;
    }
  } catch {
    n = null;
  }
  popularityCache.set(key, n);
  return n;
}
