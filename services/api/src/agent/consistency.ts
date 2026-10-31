/**
 * Cheap, deterministic checks that a build is really finished, run with the platform's other checks
 * after the agent stops. They catch "coming soon" screens for requested features and front-end
 * calls to API routes the server doesn't have, in an app reported as complete.
 */
import type { FileMap } from "./tools.js";

const SOURCE = /\.(jsx?|tsx?|mjs|cjs|vue|svelte|py|go)$/;
const SKIP = /(^|\/)(node_modules|dist|build|vendor|\.codaq)\//;
const SERVER_DIR = /^(server|api|backend)\//;
/** Phrases that mark unfinished work. `placeholder=` (an input's hint) is not one of them. */
const UNFINISHED = /\b(TODO|FIXME)\b|lorem ipsum|\bnot (yet )?implemented\b|\bcoming soon\b|\bimplement (this|me|later)\b|\/\/\s*\.\.\.\s*(rest|more)\b/i;

/** Lines this task added that look unfinished (only new lines: problems the app already had aren't this task's). */
export function unfinishedWork(before: FileMap, after: FileMap, changed: Iterable<string>): string[] {
  const out: string[] = [];
  for (const path of changed) {
    const now = after[path];
    if (now === undefined || !SOURCE.test(path) || SKIP.test(path)) continue;
    const had = new Set((before[path] ?? "").split("\n").map((l) => l.trim()));
    now.split("\n").forEach((line, i) => {
      if (out.length < 12 && UNFINISHED.test(line) && !had.has(line.trim())) out.push(`${path}:${i + 1}: ${line.trim().slice(0, 140)}`);
    });
  }
  return out;
}

/** "METHOD /path" routes an Express/Fastify/Hono-style server registers, with mounted prefixes. */
export function serverRoutes(files: FileMap): string[] {
  const server = Object.entries(files).filter(([p]) => SERVER_DIR.test(p) && /\.(js|ts|mjs|cjs)$/.test(p) && !SKIP.test(p));
  const routes = server.flatMap(([, c]) => [...c.matchAll(/\b(?:app|router|r|api|server|routes?)\.(get|post|put|patch|delete|all)\(\s*["'`]([^"'`]+)["'`]/gi)].map((m) => m[2]!));
  // The preview's in-browser demo backend (kits: demoRoute("GET", "/api/x", …)) serves routes too.
  const demo = Object.entries(files)
    .filter(([p]) => /\.(jsx?|tsx?)$/.test(p) && !SKIP.test(p))
    .flatMap(([, c]) => [...c.matchAll(/\bdemoRoute\(\s*["'](?:GET|POST|PUT|PATCH|DELETE)["']\s*,\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]!));
  routes.push(...demo);
  const mounts = server.flatMap(([, c]) => [...c.matchAll(/\b(?:app|router|server)\.(?:use|register|route)\(\s*["'`](\/[^"'`]*)["'`]/g)].map((m) => m[1]!.replace(/\/$/, "")));
  return [...new Set([...routes, ...mounts.flatMap((m) => routes.map((r) => `${m}${r === "/" ? "" : r}`)), ...mounts.map((m) => `${m}/*`)])];
}

const segments = (p: string) => p.replace(/\?.*$/, "").replace(/\/$/, "").split("/");
function matches(call: string, route: string): boolean {
  if (route.endsWith("/*")) return call.startsWith(route.slice(0, -1));
  const a = segments(call);
  const b = segments(route);
  return a.length === b.length && a.every((s, i) => s === b[i] || s.startsWith(":") || b[i]!.startsWith(":") || b[i] === "*");
}

/**
 * Front-end calls to /api/... that the project's own server doesn't serve. Only when the project
 * has a server with routes (an app talking to someone else's API isn't checked). Template literals
 * become :params (`/api/bookings/${code}` → /api/bookings/:p).
 */
export function unservedApiCalls(files: FileMap): string[] {
  const routes = serverRoutes(files).filter((r) => r.startsWith("/api"));
  if (!routes.length) return [];
  const front = Object.entries(files).filter(([p]) => SOURCE.test(p) && !SERVER_DIR.test(p) && !SKIP.test(p) && !/(^|\/)(demo|mock|mocks|__tests__)\//.test(p) && !/\.test\./.test(p));
  const calls = new Map<string, string>();
  for (const [p, c] of front) {
    // Comments (docs and examples) aren't calls.
    const code = c.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    for (const m of code.matchAll(/["'`](\/api\/[^"'`\s?]*)/g)) {
      // A `${…}` glued to the end of a segment is a query string or suffix, not a path segment
      // (live, clinic acceptance 2026-10-31: `/api/appointments${qs ? `?${qs}` : ""}` was reported as
      // the unserved route "/api/appointments${qs", and two parts ran out of time on it).
      const call = m[1]!
        .replace(/([^/])\$\{.*$/, "$1")
        .replace(/\$\{[^}]*\}/g, ":p")
        .replace(/\$\{.*$/, ":p")
        .replace(/\/$/, "");
      if (/:p:p$|\/:p$/.test(call) && call.split("/").length <= 3) continue; // a bare "/api/${path}" helper
      if (!calls.has(call)) calls.set(call, p);
    }
  }
  return [...calls].filter(([call]) => !routes.some((r) => matches(call, r) || r.startsWith(`${call}/`))).map(([call, p]) => `${p} calls ${call}`).slice(0, 10);
}

/**
 * In-app links (<Link to="/x">, href="/x", navigate("/x")) to paths no <Route> matches, in a
 * React Router app, e.g. "Book now" linking to /book when only /book/:serviceId exists.
 */
export function deadLinks(files: FileMap): string[] {
  const src = Object.entries(files).filter(([p]) => /\.(jsx|tsx|js|ts)$/.test(p) && !SERVER_DIR.test(p) && !SKIP.test(p));
  const routes = src.flatMap(([, c]) => [...c.matchAll(/<Route\s+[^>]*path=["']([^"']+)["']/g), ...c.matchAll(/\bpath:\s*["'](\/[^"']*)["']/g)].map((m) => m[1]!));
  if (!routes.length || routes.some((r) => r === "*" || r === "/*")) return [];
  const res = routes.map((r) => new RegExp(`^${r.replace(/\/$/, "").replace(/:[^/]+\?/g, "[^/]*").replace(/:[^/]+/g, "[^/]+").replace(/\*$/, ".*") || "/"}/?$`));
  const out = new Set<string>();
  for (const [p, c] of src) {
    for (const m of c.matchAll(/(?:\bto|\bhref)=["'](\/[a-z0-9/_-]*)["']|navigate\(\s*["'](\/[a-z0-9/_-]*)["']/gi)) {
      const link = (m[1] ?? m[2]!).replace(/\/$/, "") || "/";
      if (link.startsWith("/api") || res.some((re) => re.test(link))) continue;
      out.add(`${p} links to ${link}`);
    }
  }
  return [...out].slice(0, 10);
}
