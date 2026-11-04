import { describe, expect, it, vi } from "vitest";
import { runTool, syncBack, type ToolContext } from "./tools.js";

const LIMITS = { maxFiles: 200, maxFileBytes: 200_000, maxProjectBytes: 2_000_000 };

function ctx(files: Record<string, string>): ToolContext {
  const ws = { writeFiles: async () => ({ written: 0 }), exec: async () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false }) };
  return {
    files,
    workspace: async () => ws as never,
    browser: async () => {
      throw new Error("no browser");
    },
    changed: new Set(),
    deleted: new Set(),
    read: new Set(),
    evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] },
    log: () => undefined,
  };
}

describe("workspace sync-back (E4)", () => {
  it("keeps files commands created or changed (lockfile, migration)", async () => {
    const c = ctx({ "package.json": '{"name":"a"}' });
    await runTool("run_command", { command: "npm install" }, c); // pushes the files
    const r = syncBack(c, { "package.json": '{"name":"a"}', "package-lock.json": "{lock}", "prisma/migrations/1/migration.sql": "CREATE TABLE t();" }, LIMITS);
    expect(r.added).toEqual(["package-lock.json", "prisma/migrations/1/migration.sql"]);
    expect(c.files["package-lock.json"]).toBe("{lock}");
    expect(c.changed.has("prisma/migrations/1/migration.sql")).toBe(true);
  });

  it("never overwrites an edit the model made after the last push with the stale workspace copy", async () => {
    const c = ctx({ "src/a.js": "v1" });
    await runTool("run_command", { command: "npm test" }, c); // workspace now has v1
    c.read.add("src/a.js");
    await runTool("write_file", { path: "src/a.js", content: "v2-newer" }, c); // not pushed yet
    const r = syncBack(c, { "src/a.js": "v1-formatted" }, LIMITS);
    expect(c.files["src/a.js"]).toBe("v2-newer");
    expect(r.updated).toEqual([]);
  });

  it("takes a command's change to a file the model hasn't touched since (formatter)", async () => {
    const c = ctx({ "src/a.js": "x=1" });
    await runTool("run_command", { command: "npx prettier -w ." }, c);
    syncBack(c, { "src/a.js": "x = 1;\n" }, LIMITS);
    expect(c.files["src/a.js"]).toBe("x = 1;\n");
  });

  it("skips files that break project rules (too large, real .env)", async () => {
    const c = ctx({});
    await runTool("run_command", { command: "build" }, c);
    const r = syncBack(c, { ".env": "SECRET=1", "big.json": "x".repeat(200_001) }, LIMITS);
    expect(r.skipped.sort()).toEqual([".env", "big.json"]);
    expect(Object.keys(c.files)).toEqual([]);
  });
});

describe("cancellation is owner-checked (E6)", () => {
  it("only honours a cancel record written by the task's owner", async () => {
    const send = vi.fn();
    vi.doMock("./../lib/db.js", () => ({ ddb: { send } }));
    vi.doMock("./../lib/env.js", () => ({ env: { tableName: "t" } }));
    const { isCancelled } = await import("../lib/cancel.js");
    send.mockResolvedValueOnce({ Item: { sub: "attacker" } });
    expect(await isCancelled("g1", "owner")).toBe(false);
    send.mockResolvedValueOnce({ Item: { sub: "owner" } });
    expect(await isCancelled("g1", "owner")).toBe(true);
    send.mockResolvedValueOnce({});
    expect(await isCancelled("g1", "owner")).toBe(false);
  });
});
