#!/usr/bin/env node
/**
 * Codaq sandbox daemon: runs inside an isolated workspace container and executes the coding
 * agent's tool calls. Zero dependencies, so it starts on any image with Node 18+.
 *
 * Security model: the container itself is the boundary (no AWS role, every Linux capability
 * dropped except SETUID/SETGID, own VPC, reachable only from the relay Lambda). This daemon adds:
 *   - every agent / user command runs as an unprivileged user (SANDBOX_UID, default 1000): it
 *     can't change system files, read the daemon's token or environment, or signal the daemon.
 *     Only the daemon itself (root, no other capabilities) installs language runtimes with apt,
 *     using fixed commands and a fixed environment,
 *   - a per-workspace bearer token,
 *   - paths confined to /workspace,
 *   - hard timeouts, output caps and a scrubbed environment for every command.
 *
 * API (JSON over HTTP on $DAEMON_PORT, default 7070):
 *   GET  /health
 *   POST /files/write   { files: { path: content }, deletes?: [path] }
 *   POST /files/read    { path }                       → { content }
 *   POST /files/snapshot { maxBytes? }                 → { files }  (tracked source files only)
 *   POST /exec          { command, cwd?, timeoutSec? } → { exitCode, stdout, stderr, durationMs, timedOut }
 *   POST /bg/start      { name, command, cwd? }        → { pid }
 *   POST /bg/logs       { name, tail? }                → { running, exitCode, output }
 *   POST /bg/stop       { name }
 *   POST /http          { port, path, method?, body? } → { status, headers, body }   (inside the container)
 */
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, normalize, relative, resolve } from "node:path";

const ROOT = resolve(process.env.WORKSPACE_DIR ?? "/workspace");
const PORT = Number(process.env.DAEMON_PORT ?? 7070);
const TOKEN = process.env.SANDBOX_TOKEN ?? "";
const MAX_OUTPUT = 64 * 1024;
const MAX_TIMEOUT_SEC = 300;
/** The workspace shuts itself down if the worker disappears, so a crash can never leave it running. */
const IDLE_EXIT_SEC = Number(process.env.IDLE_EXIT_SEC ?? 600);
const MAX_LIFETIME_SEC = Number(process.env.MAX_LIFETIME_SEC ?? 1500);
let lastRequestAt = Date.now();
const bootedAt = Date.now();
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "__pycache__", ".venv", "venv", ".cache", "coverage", ".pytest_cache", "target"]);

if (!TOKEN || TOKEN.length < 24) {
  console.error("SANDBOX_TOKEN missing; refusing to start");
  process.exit(1);
}
/**
 * Unprivileged identity for every command (set by the task definition). Unset (older task
 * definitions, local runs) keeps the previous behaviour: commands run as the daemon's user.
 */
const SANDBOX_UID = Number(process.env.SANDBOX_UID ?? 0);
const DROP = SANDBOX_UID > 0 && process.getuid?.() === 0 ? { uid: SANDBOX_UID, gid: SANDBOX_UID } : {};
const HOME = DROP.uid ? "/home/codaq" : "/root";
// Files the daemon (root) writes must stay editable by the unprivileged user, and files the user
// creates readable by the daemon (it has no CAP_DAC_OVERRIDE): no permission bits are masked.
process.umask(0);
for (const dir of [ROOT, HOME]) {
  mkdirSync(dir, { recursive: true });
  // The container command may already have created it (0755): root owns it, so it can open it up.
  if (DROP.uid) chmodSync(dir, 0o777);
}

/**
 * codaq-db-tunnel HOST PORT [LOCAL_PORT]: database protocols (Postgres, MySQL, Redis) can't use an
 * HTTP proxy, so this listens on 127.0.0.1:LOCAL_PORT and carries each connection to HOST:PORT
 * through the egress proxy (HTTP CONNECT). The proxy only allows known hosted-database domains.
 */
const TUNNEL = `#!/usr/bin/env node
const net = require("net");
const [host, port, local] = process.argv.slice(2);
if (!host || !port) { console.error("usage: codaq-db-tunnel HOST PORT [LOCAL_PORT]"); process.exit(2); }
const proxy = new URL(process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || "http://127.0.0.1:0");
const listenPort = Number(local || port);
net.createServer((client) => {
  const up = net.connect(Number(proxy.port || 80), proxy.hostname, () => up.write("CONNECT " + host + ":" + port + " HTTP/1.1\\r\\nHost: " + host + ":" + port + "\\r\\n\\r\\n"));
  let buf = Buffer.alloc(0);
  const onData = (c) => {
    buf = Buffer.concat([buf, c]);
    const end = buf.indexOf("\\r\\n\\r\\n");
    if (end < 0) return;
    up.off("data", onData);
    if (!/^HTTP\\/1\\.[01] 200/.test(buf.slice(0, end).toString())) { console.error("proxy refused " + host + ":" + port + ": " + buf.slice(0, end).toString().split("\\r\\n")[0]); client.destroy(); up.destroy(); return; }
    if (buf.length > end + 4) client.write(buf.slice(end + 4));
    client.pipe(up); up.pipe(client);
  };
  up.on("data", onData);
  const kill = () => { client.destroy(); up.destroy(); };
  up.on("error", kill); client.on("error", kill);
}).listen(listenPort, "127.0.0.1", () => console.log("tunnel ready: 127.0.0.1:" + listenPort + " -> " + host + ":" + port));
`;
try {
  writeFileSync("/usr/local/bin/codaq-db-tunnel", TUNNEL);
  chmodSync("/usr/local/bin/codaq-db-tunnel", 0o755);
} catch (e) {
  console.warn("could not install codaq-db-tunnel", e.message);
}

/**
 * Project environment variables set by the platform (POST /env/set), e.g. the managed database
 * connection. Kept in memory only, so they are never written into the workspace or snapshotted.
 */
const userEnv = {};
const RESERVED_ENV = new Set(["PATH", "HOME", "LANG", "CI", "NODE_ENV", "SANDBOX_TOKEN", "CODAQ_DAEMON_URL", "LD_PRELOAD", "LD_LIBRARY_PATH", "NODE_OPTIONS"]);

/** Only these variables reach user commands. Nothing from the daemon's own environment leaks. */
function commandEnv() {
  return {
    ...userEnv,
    // User-level installs (pip falls back to ~/.local when site-packages isn't writable; npm -g
    // goes to ~/.npm-global) must be on PATH.
    PATH: `${HOME}/.local/bin:${HOME}/.npm-global/bin:${HOME}/go/bin:${process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin"}`,
    HOME,
    NPM_CONFIG_PREFIX: `${HOME}/.npm-global`,
    LANG: "C.UTF-8",
    CI: "1",
    NODE_ENV: "development",
    PYTHONUNBUFFERED: "1",
    PIP_DISABLE_PIP_VERSION_CHECK: "1",
    PIP_ROOT_USER_ACTION: "ignore",
    // The workspace is an ephemeral, single-Python sandbox; there is no system to protect, so let
    // `pip install X` write to the system site-packages instead of erroring on PEP 668.
    PIP_BREAK_SYSTEM_PACKAGES: "1",
    NPM_CONFIG_UPDATE_NOTIFIER: "false",
    NPM_CONFIG_FUND: "false",
    NPM_CONFIG_AUDIT: "false",
    GOPATH: `${HOME}/go`,
    GOFLAGS: "-mod=mod",
    PORT: "8080",
    HOST: "0.0.0.0",
    BROWSER: "none",
    FORCE_COLOR: "0",
    // Under egress lockdown the workspace has no direct internet; npm/pip/go/apt must use the
    // allowlisting proxy. Forward the proxy vars (set on the container) into every command.
    ...Object.fromEntries(
      ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "NO_PROXY", "no_proxy"]
        .filter((k) => process.env[k])
        .map((k) => [k, process.env[k]]),
    ),
    // Node's built-in fetch() ignores the proxy variables unless told to (Node 22.21+).
    ...(process.env.HTTPS_PROXY || process.env.https_proxy ? { NODE_USE_ENV_PROXY: "1" } : {}),
  };
}

/** Resolves a workspace-relative path; anything escaping /workspace is rejected. */
function safePath(p) {
  if (typeof p !== "string" || !p || p.length > 300 || p.includes("\0")) throw httpError(400, "invalid path");
  const full = resolve(ROOT, normalize(p).replace(/^(\.\.(\/|\\|$))+/, ""));
  const rel = relative(ROOT, full);
  if (rel.startsWith("..") || resolve(ROOT, rel) !== full) throw httpError(400, `path outside workspace: ${p}`);
  return full;
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

/** Keeps the first and last parts of long output, which is where errors usually are. */
function cap(text) {
  if (text.length <= MAX_OUTPUT) return text;
  const half = MAX_OUTPUT / 2;
  return `${text.slice(0, half)}\n… [${text.length - MAX_OUTPUT} characters omitted] …\n${text.slice(-half)}`;
}

function run(command, cwd, timeoutSec) {
  return new Promise((resolveRun) => {
    const started = Date.now();
    const child = spawn("/bin/sh", ["-c", command], { cwd, env: commandEnv(), detached: true, ...DROP });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const limit = Math.min(Math.max(Number(timeoutSec) || 60, 1), MAX_TIMEOUT_SEC) * 1000;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL"); // whole process group
      } catch {}
    }, limit);
    child.stdout.on("data", (d) => (stdout = (stdout + d).slice(-MAX_OUTPUT * 2)));
    child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-MAX_OUTPUT * 2)));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolveRun({ exitCode: timedOut ? 124 : (code ?? 1), stdout: cap(stdout), stderr: cap(stderr), durationMs: Date.now() - started, timedOut });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolveRun({ exitCode: 127, stdout: "", stderr: String(e.message), durationMs: Date.now() - started, timedOut: false });
    });
  });
}

/**
 * The base image is node:22-slim (Node + npm only). Python and Go are installed on demand the
 * first time a task needs them, so pure-JS tasks stay fast. Best effort: if install fails the
 * command runs anyway and reports the real "not found" error.
 */
const runtimeReady = { python: false, go: false };
const runtimeInstalling = { python: null, go: null };
// The runner container runs unprivileged with every Linux capability dropped (no CAP_SETUID/SETGID,
// no CAP_DAC_OVERRIDE). Two consequences for apt, both worked around below:
//  1. apt's http method normally drops to the `_apt` user before fetching; without CAP_SETUID that
//     drop fails and the method dies. `APT::Sandbox::User=root` disables the drop.
//  2. apt's default cache/state dirs are owned by `_apt`; without CAP_DAC_OVERRIDE even uid 0 can't
//     write them. Pointing Dir::Cache/Dir::State at fresh root-owned dirs under /tmp avoids that.
// --no-install-recommends keeps the footprint (and proxied egress) minimal and skips optional
// packages (fontconfig/libgd, etc.) whose postinst needs capabilities we don't grant. Downloads go
// through the egress proxy via the forwarded HTTP(S)_PROXY. dpkg extraction targets root-owned
// system dirs, so it needs no extra capability. A trailing `command -v` makes the exit code reflect
// whether the runtime binary is actually present, not a partial failure on an optional dependency.
const APT_OPTS = "-o APT::Sandbox::User=root -o Dir::Cache::archives=/tmp/codaq-apt/archives -o Dir::State::lists=/tmp/codaq-apt/lists";
const APT = `export DEBIAN_FRONTEND=noninteractive; mkdir -p /tmp/codaq-apt/archives/partial /tmp/codaq-apt/lists/partial; apt-get ${APT_OPTS} update -qq`;
const APT_INSTALL = `apt-get ${APT_OPTS} install -y -qq --no-install-recommends`;
const RUNTIME_CMD = {
  python: `${APT} && { ${APT_INSTALL} python3 python3-pip python3-venv || true; }; command -v python3 >/dev/null`,
  go: `${APT} && { ${APT_INSTALL} golang-go || true; }; command -v go >/dev/null`,
};

/** Environment for the root-run runtime installs: PATH, locale and the egress proxy only. */
function installEnv() {
  return {
    PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    HOME: "/root",
    LANG: "C.UTF-8",
    DEBIAN_FRONTEND: "noninteractive",
    ...Object.fromEntries(["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "NO_PROXY", "no_proxy"].filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
  };
}

/** Installs a runtime once. Concurrent callers (background preload + on-demand) share one install. */
function installRuntime(which) {
  if (runtimeReady[which]) return Promise.resolve();
  if (runtimeInstalling[which]) return runtimeInstalling[which];
  runtimeInstalling[which] = new Promise((resolve) => {
    // Runs as the daemon (root) with a FIXED environment: never the project's variables, which the
    // customer controls (APT_CONFIG, DPKG hooks… would otherwise run their code as root).
    const child = spawn("/bin/sh", ["-c", RUNTIME_CMD[which]], { env: installEnv() });
    child.on("close", (code) => {
      if (code === 0) runtimeReady[which] = true;
      runtimeInstalling[which] = null;
      resolve();
    });
    child.on("error", () => {
      runtimeInstalling[which] = null;
      resolve();
    });
  });
  return runtimeInstalling[which];
}

/** Which runtime a command needs, if any. */
function runtimeFor(command) {
  if (/\b(python3?|pip3?|pytest|uvicorn|flask|gunicorn)\b/.test(command)) return "python";
  if (/\bgo\s+(run|build|test|mod|get|install|vet|fmt|version|generate|tool|work|env|list|clean)\b/.test(command)) return "go";
  return null;
}

/** Blocks a command until its runtime is installed (on-demand path). */
function ensureRuntime(command) {
  const which = runtimeFor(command);
  return which ? installRuntime(which) : Promise.resolve();
}

/** Starts installing the runtime a project implies, in the background, so it's ready by first use. */
function preloadForFiles(paths) {
  const hasPy = paths.some((p) => p.endsWith(".py") || p.endsWith("requirements.txt") || p.endsWith("pyproject.toml"));
  const hasGo = paths.some((p) => p.endsWith("go.mod") || p.endsWith(".go"));
  if (hasPy) void installRuntime("python");
  if (hasGo) void installRuntime("go");
}

/** Long-running processes (dev servers, APIs) started by the agent. */
const background = new Map();

function startBackground(name, command, cwd) {
  stopBackground(name);
  const child = spawn("/bin/sh", ["-c", command], { cwd, env: commandEnv(), detached: true, ...DROP });
  const entry = { child, output: "", exitCode: null, startedAt: Date.now() };
  const append = (d) => (entry.output = (entry.output + d).slice(-MAX_OUTPUT * 2));
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  child.on("close", (code) => (entry.exitCode = code ?? 1));
  background.set(name, entry);
  return child.pid;
}

function stopBackground(name) {
  const e = background.get(name);
  if (!e) return false;
  try {
    process.kill(-e.child.pid, "SIGKILL");
  } catch {}
  background.delete(name);
  return true;
}

/** Source files for syncing back to Codaq (skips dependencies, build output and binaries). */
function snapshot(maxBytes = 2_000_000) {
  const files = {};
  let total = 0;
  const walk = (dir) => {
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      return; // a folder a command made unreadable
    }
    for (const name of names) {
      if (SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(full);
        continue;
      }
      if (st.size > 200_000) continue;
      let buf;
      try {
        buf = readFileSync(full);
      } catch {
        continue; // made unreadable by a command (e.g. chmod 600): not synced
      }
      if (buf.includes(0)) continue; // binary
      total += buf.length;
      if (total > maxBytes) throw httpError(413, "workspace too large to snapshot");
      files[relative(ROOT, full)] = buf.toString("utf8");
    }
  };
  walk(ROOT);
  return files;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 6_000_000) throw httpError(413, "request too large");
    chunks.push(c);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

const routes = {
  "GET /health": async () => ({ ok: true, root: ROOT, node: process.version, background: [...background.keys()] }),

  "POST /files/write": async ({ files = {}, deletes = [] }) => {
    for (const p of deletes) rmSync(safePath(p), { force: true, recursive: false });
    for (const [p, content] of Object.entries(files)) {
      if (typeof content !== "string") throw httpError(400, `content for ${p} must be a string`);
      const full = safePath(p);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
    preloadForFiles(Object.keys(files));
    return { written: Object.keys(files).length, deleted: deletes.length };
  },

  "POST /files/read": async ({ path }) => {
    const full = safePath(path);
    if (!existsSync(full)) throw httpError(404, `no such file: ${path}`);
    return { content: cap(readFileSync(full, "utf8")) };
  },

  "POST /files/snapshot": async ({ maxBytes }) => ({ files: snapshot(maxBytes) }),

  "POST /env/set": async ({ vars = {} }) => {
    if (typeof vars !== "object" || vars === null) throw httpError(400, "vars must be an object");
    const entries = Object.entries(vars);
    if (entries.length > 50) throw httpError(400, "too many variables");
    for (const [k, v] of entries) {
      if (!/^[A-Z_][A-Z0-9_]{0,63}$/.test(k) || RESERVED_ENV.has(k)) throw httpError(400, `invalid variable name: ${k}`);
      if (typeof v !== "string" || v.length > 8000) throw httpError(400, `invalid value for ${k}`);
    }
    for (const [k, v] of entries) userEnv[k] = v;
    return { set: entries.map(([k]) => k) };
  },

  "POST /exec": async ({ command, cwd = ".", timeoutSec = 60 }) => {
    if (typeof command !== "string" || !command.trim()) throw httpError(400, "command required");
    const dir = safePath(cwd);
    mkdirSync(dir, { recursive: true });
    await ensureRuntime(command);
    return run(command, dir, timeoutSec);
  },

  "POST /bg/start": async ({ name, command, cwd = "." }) => {
    if (!/^[\w-]{1,40}$/.test(name ?? "")) throw httpError(400, "name must be 1-40 letters, digits, - or _");
    if (background.size >= 4 && !background.has(name)) throw httpError(429, "at most 4 background processes");
    await ensureRuntime(command);
    return { pid: startBackground(name, command, safePath(cwd)) };
  },

  "POST /bg/logs": async ({ name, tail = 8000 }) => {
    const e = background.get(name);
    if (!e) throw httpError(404, `no background process named ${name}`);
    return { running: e.exitCode === null, exitCode: e.exitCode, uptimeSec: Math.round((Date.now() - e.startedAt) / 1000), output: e.output.slice(-Math.min(tail, MAX_OUTPUT)) };
  },

  "POST /bg/stop": async ({ name }) => ({ stopped: stopBackground(name) }),

  "POST /http": async ({ port = 8080, path = "/", method = "GET", body, headers = {} }) => {
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === PORT) throw httpError(400, "invalid port");
    if (typeof path !== "string" || !path.startsWith("/")) throw httpError(400, "path must start with /");
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body == null ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    }).catch((e) => ({ error: e.cause?.code ?? e.message }));
    if (res.error) return { status: 0, error: `connection failed: ${res.error}` };
    const text = await res.text();
    return { status: res.status, headers: Object.fromEntries(res.headers), body: cap(text) };
  },
};

const server = createServer(async (req, res) => {
  const send = (status, obj) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(obj));
  };
  try {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: "unauthorized" });
    lastRequestAt = Date.now();
    const handler = routes[`${req.method} ${req.url?.split("?")[0]}`];
    if (!handler) return send(404, { error: "not found" });
    send(200, await handler(req.method === "GET" ? {} : await readBody(req)));
  } catch (e) {
    send(e.status ?? 500, { error: e.message ?? String(e) });
  }
});
server.requestTimeout = (MAX_TIMEOUT_SEC + 30) * 1000;
server.listen(PORT, "0.0.0.0", () => console.log(`codaq sandbox daemon on :${PORT}, workspace ${ROOT}`));
setInterval(() => {
  const idle = (Date.now() - lastRequestAt) / 1000;
  const age = (Date.now() - bootedAt) / 1000;
  if (idle > IDLE_EXIT_SEC || age > MAX_LIFETIME_SEC) {
    console.log(`shutting down (idle ${Math.round(idle)}s, age ${Math.round(age)}s)`);
    for (const name of background.keys()) stopBackground(name);
    process.exit(0);
  }
}, 15_000).unref();
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => {
  for (const name of background.keys()) stopBackground(name);
  process.exit(0);
});
