#!/usr/bin/env node
/**
 * Codaq egress proxy. The ONLY route to the internet for untrusted agent workspaces and Console
 * runs (they sit in isolated subnets with no internet route of their own). It is a forward proxy
 * that:
 *   - allows outbound only to an allowlist of package registries and asset CDNs,
 *   - resolves every hostname itself and refuses any that maps to a private / loopback / link-local
 *     address (so an allowlisted-looking name can't be pointed at cloud metadata or internal hosts,
 *     and a raw-IP CONNECT can't reach them either),
 *   - logs every allow / deny decision to stdout (CloudWatch) for the flow record,
 *   - never sees TLS contents: HTTPS is tunnelled with CONNECT, filtered by hostname only.
 * Zero dependencies, so it runs on a plain node image.
 */
import net from "node:net";
import http from "node:http";
import dns from "node:dns/promises";

const PORT = Number(process.env.PROXY_PORT ?? 3128);
const MAX_BODY = 64 * 1024 * 1024;

/** Allowlist: exact hosts, or a leading "." for "this domain and any subdomain". */
const DEFAULT_ALLOW = [
  // npm / yarn / pnpm
  "registry.npmjs.org", ".npmjs.org", "registry.yarnpkg.com", ".yarnpkg.com", "registry.npmmirror.com",
  // PyPI
  "pypi.org", ".pypi.org", "files.pythonhosted.org", ".pythonhosted.org",
  // Go modules
  "proxy.golang.org", "sum.golang.org", ".golang.org", "storage.googleapis.com",
  // Debian apt (python/go runtime install on the agent image)
  "deb.debian.org", ".debian.org", "security.debian.org",
  // Preview/runtime CDNs the generated apps and the builder use
  "esm.sh", ".esm.sh", "cdn.jsdelivr.net", ".jsdelivr.net", "cdn.tailwindcss.com", "unpkg.com",
  "fonts.googleapis.com", "fonts.gstatic.com", "picsum.photos", ".picsum.photos", "images.unsplash.com",
  // APIs of the clouds and databases users connect with their own keys (Codaq Cloud → Keys &
  // tokens), so the agent can manage the user's project there. HTTPS only.
  "backboard.railway.app", "backboard.railway.com",
  "api.supabase.com", ".supabase.co",
  "console.neon.tech", ".neon.tech",
  "api.vercel.com", "api.netlify.com", "api.render.com", "api.cloudflare.com",
  "api.planetscale.com", "api.turso.tech", ".turso.io", ".upstash.io",
  // No wildcard AWS domain: "*.amazonaws.com" would let untrusted code send data to ANY
  // attacker-owned S3 bucket, API Gateway or Lambda. Codaq's own API (the app-database token
  // broker) is added per stage through EXTRA_ALLOWED_HOSTS; S3 downloads use the gateway endpoint,
  // whose policy only allows Codaq's own bucket.
];
const list = (v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);
const ALLOW = [...(process.env.ALLOWED_HOSTS ? list(process.env.ALLOWED_HOSTS) : DEFAULT_ALLOW), ...list(process.env.EXTRA_ALLOWED_HOSTS)]
  .map((h) => h.toLowerCase())
  // Never allow a whole cloud provider's domain, even by configuration.
  .filter((h) => ![".amazonaws.com", "amazonaws.com", ".on.aws", ".cloudfront.net", ".azurewebsites.net", ".appspot.com", ".herokuapp.com"].includes(h));

const matches = (list, host) => {
  const h = host.toLowerCase().replace(/\.$/, "");
  return list.some((a) => (a.startsWith(".") ? h === a.slice(1) || h.endsWith(a) : h === a));
};
function hostAllowed(host) {
  return matches(ALLOW, host) || matches(DB_HOSTS, host);
}

/**
 * Hosted databases the user connects with their own connection string. Database protocols aren't
 * HTTP, so these hosts may also be tunnelled (CONNECT) on database ports, not only 443. The
 * workspace reaches them through `codaq-db-tunnel` (services/sandbox/daemon.mjs).
 */
const DB_HOSTS = [".rlwy.net", ".neon.tech", ".supabase.co", ".supabase.com", ".render.com", ".psdb.cloud", ".aivencloud.com", ".upstash.io"];
const DB_PORTS = new Set([3306, 5432, 6379, 6543, 27017]);
/** Railway's public TCP proxy uses a random high port per database. */
function portAllowed(host, port) {
  if (port === 443 || port === 80) return true;
  if (!matches(DB_HOSTS, host)) return false;
  return DB_PORTS.has(port) || (matches([".rlwy.net"], host) && port >= 1024 && port <= 65535);
}

/** A resolved address that untrusted code must never reach through us. */
function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase().replace(/^\[|\]$/g, "");
  return v === "::1" || v === "::" || v.startsWith("fe80:") || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("::ffff:127.") || v.startsWith("::ffff:169.254.") || v.startsWith("::ffff:10.");
}

const log = (decision, host, port, reason) => console.log(JSON.stringify({ proxy: decision, host, port, ...(reason ? { reason } : {}) }));

/** Resolve `host`; return a safe address to dial, or null if it's blocked. */
async function safeAddress(host) {
  if (net.isIP(host)) return isPrivateAddress(host) ? null : host;
  let addrs;
  try {
    addrs = await dns.lookup(host, { all: true });
  } catch {
    return null;
  }
  const ok = addrs.find((a) => !isPrivateAddress(a.address));
  // If ANY resolved address is private, refuse the whole host (DNS-rebinding defence).
  if (addrs.some((a) => isPrivateAddress(a.address))) return null;
  return ok ? ok.address : null;
}

const server = http.createServer();

// Plain HTTP proxying (apt over http, and any http:// fetch). Absolute-URI request.
server.on("request", async (req, res) => {
  if (!req.url || req.url === "/" || req.url === "/health") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("codaq-egress-proxy ok\n");
    return;
  }
  let target;
  try {
    target = new URL(req.url);
  } catch {
    res.writeHead(400).end("bad request target");
    return;
  }
  const host = target.hostname;
  const port = Number(target.port || 80);
  if (!hostAllowed(host) || !portAllowed(host, port)) {
    log("deny", host, port, "not-allowlisted");
    res.writeHead(403, { "content-type": "text/plain" }).end(`Codaq egress proxy: ${host} is not on the allowlist.\n`);
    return;
  }
  const address = await safeAddress(host);
  if (!address) {
    log("deny", host, port, "private-or-unresolvable");
    res.writeHead(403).end("blocked");
    return;
  }
  log("allow", host, port);
  const upstream = http.request(
    { host: address, port, method: req.method, path: target.pathname + target.search, headers: { ...req.headers, host: target.host }, timeout: 60_000 },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    },
  );
  upstream.on("timeout", () => upstream.destroy());
  upstream.on("error", () => res.writableEnded || res.writeHead(502).end("upstream error"));
  let size = 0;
  req.on("data", (c) => (size += c.length) > MAX_BODY && req.destroy());
  req.pipe(upstream);
});

// HTTPS tunnelling: CONNECT host:443 → raw TCP pipe after the allowlist/SSRF check.
server.on("connect", async (req, clientSocket, head) => {
  const [host, portStr] = (req.url ?? "").split(":");
  const port = Number(portStr || 443);
  const deny = (reason) => {
    log("deny", host, port, reason);
    clientSocket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  };
  if (!host || !hostAllowed(host)) return deny("not-allowlisted");
  if (!portAllowed(host, port)) return deny("port-not-allowed");
  const address = await safeAddress(host);
  if (!address) return deny("private-or-unresolvable");
  log("allow", host, port);
  const upstream = net.connect(port, address, () => {
    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head && head.length) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  const kill = () => {
    upstream.destroy();
    clientSocket.destroy();
  };
  upstream.on("error", kill);
  clientSocket.on("error", kill);
  upstream.setTimeout(120_000, kill);
});

server.on("clientError", (_e, sock) => sock.writableEnded || sock.end("HTTP/1.1 400 Bad Request\r\n\r\n"));
server.listen(PORT, "0.0.0.0", () => console.log(JSON.stringify({ proxy: "listening", port: PORT, allow: ALLOW.length })));
