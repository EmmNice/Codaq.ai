// In-browser demo backend: the same endpoints as the server, on sample data kept on this device.
// Used when no API_URL is set, so previews and demos work without a server. Never used for real
// money or real accounts: payments here are simulated and clearly labelled.
// Codaq module: mobile-web.
import { ApiError } from "./errors.js";

const routes = [];

/** Registers a demo endpoint: demoRoute("GET", "/api/products/:id", ({ params, query, body, token }) => …). */
export function demoRoute(method, path, handler) {
  const names = [];
  const regex = new RegExp("^" + path.replace(/\/:(\w+)/g, (_, n) => (names.push(n), "/([^/]+)")) + "/?$");
  routes.push({ method, regex, names, handler });
}

export function demoError(status, code, message, details) {
  return new ApiError(status, code, message, details);
}

export async function demoRequest(method, fullPath, body, token) {
  const [path, qs = ""] = fullPath.split("?");
  const route = routes.find((r) => r.method === method && r.regex.test(path));
  await new Promise((r) => setTimeout(r, 120)); // feel like a network, but quick
  if (!route) throw new ApiError(404, "NOT_FOUND", "This needs the app's server (demo mode).");
  const m = route.regex.exec(path);
  const params = Object.fromEntries(route.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
  const result = await route.handler({ params, query: Object.fromEntries(new URLSearchParams(qs)), body: body ?? {}, token });
  return JSON.parse(JSON.stringify(result ?? {}));
}

/** A small persistent collection for demo data (localStorage when available). */
export function demoTable(name, seed = []) {
  const key = `codaq:demo:${name}`;
  let rows;
  try {
    rows = JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    rows = null;
  }
  rows ??= structuredClone(seed);
  const save = () => {
    try {
      localStorage.setItem(key, JSON.stringify(rows));
    } catch {
      /* storage full or unavailable: keep in memory */
    }
  };
  return {
    all: () => rows,
    get: (id) => rows.find((r) => r.id === id) ?? null,
    find: (fn) => rows.filter(fn),
    insert(row) {
      rows.unshift(row);
      save();
      return row;
    },
    update(id, patch) {
      const row = rows.find((r) => r.id === id);
      if (!row) return null;
      Object.assign(row, typeof patch === "function" ? patch(row) : patch);
      save();
      return row;
    },
    remove(id) {
      rows = rows.filter((r) => r.id !== id);
      save();
    },
    reset() {
      rows = structuredClone(seed);
      save();
    },
  };
}

export const demoId = (prefix) => `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
