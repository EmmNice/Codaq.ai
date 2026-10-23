import { describe, expect, it } from "vitest";
import { checkBackend, type BackendWorkspace } from "./backend-check.js";

const express = {
  "server/package.json": JSON.stringify({ dependencies: { express: "^4.21.0" }, scripts: { start: "node index.js" } }),
  "server/index.js": "require('express')().get('/health',(q,r)=>r.json({ok:true})).listen(process.env.PORT)",
};

function fakeWs(opts: { install?: number; running?: boolean; status: (path: string) => number }) {
  const calls: string[] = [];
  const ws: BackendWorkspace = {
    exec: async (c, o) => (calls.push(`exec ${c} @${o.cwd}`), { exitCode: opts.install ?? 0, stdout: "", stderr: opts.install ? "npm ERR! 404" : "", timedOut: false }),
    startBackground: async (n, c, cwd) => calls.push(`start ${n} ${c} @${cwd}`),
    backgroundLogs: async () => ({ running: opts.running ?? true, exitCode: opts.running === false ? 1 : null, output: "Error: Cannot find module 'x'" }),
    stopBackground: async (n) => calls.push(`stop ${n}`),
    http: async ({ path }) => ({ status: opts.status(path) }),
  };
  return { ws, calls };
}
const fast = { timeLeftSec: () => 600, waitSec: 1, pollMs: 5 };

describe("platform backend health check (E3)", () => {
  it("passes only on a 2xx health route, starting the server the way the runner does", async () => {
    const { ws, calls } = fakeWs({ status: (p) => (p === "/health" ? 200 : 404) });
    const r = await checkBackend(express, ["server/index.js"], async () => ws, fast);
    expect(r).toMatchObject({ ran: true, ok: true, path: "/health", status: 200 });
    expect(calls).toContain("exec npm install --no-audit --no-fund --silent @server");
    expect(calls).toContain("start platform-check npm start @server");
    expect(calls.at(-1)).toBe("stop platform-check");
  });

  it("fails a server that only answers 500 — HTTP 200-or-anything is not verification", async () => {
    const { ws } = fakeWs({ status: () => 500 });
    const r = await checkBackend(express, ["server/index.js"], async () => ws, fast);
    expect(r.ok).toBe(false);
    expect(r.failures[0]).toMatch(/answered HTTP 500/);
  });

  it("reports a crash on start with the server output", async () => {
    const { ws } = fakeWs({ running: false, status: () => 0 });
    const r = await checkBackend(express, ["server/index.js"], async () => ws, fast);
    expect(r.ok).toBe(false);
    expect(r.failures[0]).toMatch(/exited.*Cannot find module/);
  });

  it("reports a failed dependency install", async () => {
    const { ws } = fakeWs({ install: 1, status: () => 200 });
    const r = await checkBackend(express, ["server/package.json"], async () => ws, fast);
    expect(r.ok).toBe(false);
    expect(r.failures[0]).toMatch(/dependency install failed/);
  });

  it("doesn't run for tasks that didn't touch the backend, or projects without one", async () => {
    let started = false;
    const ws = async () => ((started = true), fakeWs({ status: () => 200 }).ws);
    expect((await checkBackend(express, ["src/App.jsx"], ws, fast)).ran).toBe(false);
    expect((await checkBackend({ "src/App.jsx": "x" }, ["src/App.jsx"], ws, fast)).ran).toBe(false);
    expect(started).toBe(false);
  });
});
