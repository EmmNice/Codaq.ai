// A small, dependency-free HTTP layer: routing, JSON bodies with a size limit, the raw body for
// webhook signatures, security headers, an exact-origin CORS allowlist and safe error responses.
// Codaq module: server-core.
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message ?? code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-site",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  // JSON API: nothing here should ever be rendered as a page.
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
};

function compile(path) {
  const names = [];
  const pattern = path.replace(/\/:([A-Za-z_]\w*)/g, (_, n) => {
    names.push(n);
    return "/([^/]+)";
  });
  return { regex: new RegExp(`^${pattern}/?$`), names };
}

/** Origins allowed to call the API from a browser: comma-separated exact origins, never "*". */
export function allowedOrigins(value = process.env.CORS_ORIGINS ?? "") {
  return value
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter((o) => /^https?:\/\/[^\s/]+$/.test(o));
}

export function createApp(options = {}) {
  const routes = [];
  const middleware = [];
  const origins = options.origins ?? allowedOrigins();
  const bodyLimit = options.bodyLimit ?? 100_000;
  const log = options.log ?? ((entry) => console.log(JSON.stringify(entry)));

  const add = (method) => (path, ...handlers) => {
    routes.push({ method, ...compile(path), handlers, path });
    return app;
  };

  // Reads the body up to the limit. Over the limit, the rest is drained (not stored) so the client
  // gets a clean 413; a client that keeps sending far past the limit is disconnected.
  function readBody(req) {
    const tooLarge = () => new HttpError(413, "BODY_TOO_LARGE", "Request body is too large.");
    const declared = Number(req.headers["content-length"] ?? 0);
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let over = declared > bodyLimit;
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > bodyLimit) over = true;
        if (size > bodyLimit * 20) return req.destroy();
        if (!over) chunks.push(chunk);
      });
      req.on("end", () => (over ? reject(tooLarge()) : resolve(Buffer.concat(chunks))));
      req.on("error", reject);
    });
  }

  function applyCors(req, res) {
    const origin = req.headers.origin;
    if (origin && origins.includes(origin)) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "Origin");
      res.setHeader("access-control-allow-headers", "content-type, authorization, idempotency-key");
      res.setHeader("access-control-allow-methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
      res.setHeader("access-control-max-age", "600");
    }
  }

  function decorate(res) {
    res.json = (status, body) => {
      if (res.headersSent) return;
      res.statusCode = status;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.setHeader("cache-control", "no-store");
      res.end(JSON.stringify(body));
    };
    res.redirect = (url, status = 302) => {
      res.statusCode = status;
      res.setHeader("location", url);
      res.end();
    };
    res.html = (status, html) => {
      res.statusCode = status;
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.setHeader("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
      res.end(html);
    };
  }

  async function handle(req, res) {
    const started = Date.now();
    const requestId = randomUUID();
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    if (req.headers["x-forwarded-proto"] === "https") res.setHeader("strict-transport-security", "max-age=63072000; includeSubDomains");
    res.setHeader("x-request-id", requestId);
    decorate(res);
    applyCors(req, res);

    const url = new URL(req.url ?? "/", "http://localhost");
    req.path = url.pathname;
    req.query = Object.fromEntries(url.searchParams);
    req.ip = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.socket.remoteAddress || "";
    req.requestId = requestId;

    try {
      if (req.method === "OPTIONS") {
        res.statusCode = 204;
        return res.end();
      }
      const route = routes.find((r) => r.method === req.method && r.regex.test(req.path));
      if (!route) {
        const other = routes.some((r) => r.regex.test(req.path));
        throw new HttpError(other ? 405 : 404, other ? "METHOD_NOT_ALLOWED" : "NOT_FOUND", other ? "Method not allowed." : "Not found.");
      }
      const m = route.regex.exec(req.path);
      req.params = Object.fromEntries(route.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
      if (!["GET", "HEAD", "DELETE"].includes(req.method)) {
        req.rawBody = await readBody(req);
        const type = String(req.headers["content-type"] ?? "");
        if (req.rawBody.length && type.includes("application/json")) {
          try {
            req.body = JSON.parse(req.rawBody.toString("utf8"));
          } catch {
            throw new HttpError(400, "INVALID_JSON", "The request body isn't valid JSON.");
          }
        } else req.body = {};
      } else req.body = {};
      for (const fn of [...middleware, ...route.handlers]) {
        const out = await fn(req, res);
        if (res.writableEnded) break;
        if (out !== undefined) {
          res.json(200, out);
          break;
        }
      }
      if (!res.writableEnded) res.json(204, {});
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status >= 500) log({ level: "error", requestId, path: req.path, error: String(e?.stack ?? e) });
      res.json(status, {
        error: e instanceof HttpError ? e.code : "SERVER_ERROR",
        message: e instanceof HttpError ? e.message : "Something went wrong. Please try again.",
        ...(e instanceof HttpError && e.details ? { details: e.details } : {}),
        requestId,
      });
    } finally {
      // Never log bodies, tokens or query strings (they can hold references and phone numbers).
      log({ level: "info", requestId, method: req.method, path: route_path(req.path), status: res.statusCode, ms: Date.now() - started });
    }
  }

  const route_path = (p) => p.replace(/\/[0-9a-f-]{16,}|\/[A-Za-z0-9_-]{20,}/g, "/:id");

  const app = {
    get: add("GET"),
    post: add("POST"),
    patch: add("PATCH"),
    put: add("PUT"),
    delete: add("DELETE"),
    use(fn) {
      middleware.push(fn);
      return app;
    },
    handle,
    listen(port = Number(process.env.PORT ?? 8080), host = "0.0.0.0") {
      const server = createServer((req, res) => void handle(req, res));
      return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
    },
    routes: () => routes.map((r) => `${r.method} ${r.path}`),
  };
  return app;
}

/** Validates a body with a small schema: { field: (value) => cleaned value or throw }. */
export function validate(body, schema) {
  const out = {};
  const problems = {};
  for (const [key, check] of Object.entries(schema)) {
    try {
      out[key] = check(body?.[key]);
    } catch (e) {
      problems[key] = e.message;
    }
  }
  if (Object.keys(problems).length) throw new HttpError(400, "VALIDATION_FAILED", "Some fields need attention.", problems);
  return out;
}

export function bearerToken(req) {
  const h = String(req.headers.authorization ?? "");
  return h.startsWith("Bearer ") ? h.slice(7).trim() : null;
}
