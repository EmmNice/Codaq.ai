import { mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readProject, writeProject } from "./disk.js";
import { usesSdkBuild, type BuildRequest } from "./eligibility.js";
import { codaqInstructions, designSkill } from "./instructions.js";
import { judgeFileTool } from "./policy.js";

const request: BuildRequest = { plan: "TEAM", codaqMode: "max", modelId: "claude-opus-5-6", intent: "build", complexity: "heavy", byok: false, enabled: true };

describe("eligibility", () => {
  it("is Team + Max big builds only", () => {
    expect(usesSdkBuild(request)).toBe(true);
    for (const change of [{ enabled: false }, { plan: "SCALE" as const }, { codaqMode: "pro" }, { byok: true }, { modelId: "nova-pro" }, { intent: "change" }, { complexity: "light" }])
      expect(usesSdkBuild({ ...request, ...change })).toBe(false);
  });
});

describe("disk", () => {
  it("round-trips text and ignores links and escapes", async () => {
    const root = await mkdtemp(join(tmpdir(), "codaq-"));
    await writeProject(root, { "src/a.js": "x" });
    await writeFile(join(root, "..", "outside.txt"), "secret");
    await symlink(join(root, "..", "outside.txt"), join(root, "link.txt"));
    expect(await readProject(root)).toEqual({ "src/a.js": "x" });
    await expect(writeProject(root, { "../evil": "y" })).rejects.toThrow(/escapes/);
    await writeProject(root, { ".claude/settings.json": "{}", ".mcp.json": "{}", "build/x.js": "1" });
    expect(await readProject(root)).toEqual({ "src/a.js": "x", "build/x.js": "1" });
  });
});

describe("file tool rules", () => {
  const gate = { root: "/work/app", readOnly: false, permissions: () => ({ startFiles: {}, files: {} }), approve: async () => "denied" as const };
  it("has no shell and stays in the project", async () => {
    expect((await judgeFileTool("Bash", { command: "env" }, gate)).allow).toBe(false);
    expect((await judgeFileTool("Read", { file_path: "/proc/self/environ" }, gate)).allow).toBe(false);
    expect((await judgeFileTool("Write", { file_path: "/work/app/.claude/settings.json" }, gate)).allow).toBe(false);
    expect((await judgeFileTool("Write", { file_path: "/work/app/src/a.js", content: "1" }, gate)).allow).toBe(true);
    expect((await judgeFileTool("Write", { file_path: "a.js", content: "1" }, { ...gate, readOnly: true })).allow).toBe(false);
    expect((await judgeFileTool("Glob", { pattern: "/proc/*/environ" }, gate)).allow).toBe(false);
  });
  it("asks before an Edit that drops a table", async () => {
    const root = await mkdtemp(join(tmpdir(), "codaq-"));
    await writeProject(root, { "db/schema.sql": "create table a(id int);" });
    const files = { "db/schema.sql": "create table a(id int);" };
    const verdict = await judgeFileTool("Edit", { file_path: "db/schema.sql", old_string: "create table a(id int);", new_string: "drop table a;" }, { ...gate, root, permissions: () => ({ startFiles: files, files }) });
    expect(verdict.allow).toBe(false);
  });
});

describe("instructions", () => {
  it("keep the house rules and leave out general method", () => {
    expect(codaqInstructions()).toContain("## Security rules");
    expect(codaqInstructions()).not.toContain("## How to work");
    expect(designSkill()).toContain("name: codaq-design");
  });
});
