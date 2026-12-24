import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectRunPlan } from "./detect.js";
import { tarGz } from "./tar.js";

describe("run plan detection", () => {
  it("runs FastAPI with uvicorn on $PORT", () => {
    const plan = detectRunPlan({ "main.py": "from fastapi import FastAPI\napp = FastAPI()", "requirements.txt": "fastapi==0.115.0\nuvicorn==0.30.6" });
    expect(plan).toMatchObject({ language: "python", workdir: "", start: "python -m uvicorn main:app --host 0.0.0.0 --port $PORT" });
    expect((plan as { install: string }).install).not.toContain("pip install -q uvicorn");
  });

  it("adds uvicorn when FastAPI is used without it", () => {
    const plan = detectRunPlan({ "app/main.py": "from fastapi import FastAPI", "requirements.txt": "fastapi" });
    expect(plan).toMatchObject({ start: "python -m uvicorn app.main:app --host 0.0.0.0 --port $PORT" });
    expect((plan as { install: string }).install).toContain("pip install -q uvicorn");
  });

  it("prefers the server/ folder of a full-stack project", () => {
    const plan = detectRunPlan({
      "package.json": JSON.stringify({ dependencies: { react: "18" }, scripts: { dev: "vite" } }),
      "src/main.jsx": "",
      "server/package.json": JSON.stringify({ dependencies: { express: "^4" }, scripts: { start: "node index.js" } }),
      "server/index.js": "",
    });
    expect(plan).toMatchObject({ language: "node", workdir: "server", start: "npm start" });
  });

  it("runs Go modules", () => {
    expect(detectRunPlan({ "go.mod": "module x", "main.go": "package main" })).toMatchObject({ language: "go", start: "go run ." });
  });

  it("explains when there is nothing to run", () => {
    expect(detectRunPlan({ "package.json": JSON.stringify({ dependencies: { react: "18" } }), "src/App.jsx": "" })).toHaveProperty("error");
  });
});

describe("tar.gz packaging", () => {
  it("produces an archive the system tar can extract", () => {
    const dir = mkdtempSync(join(tmpdir(), "codaq-tar-"));
    const files = { "main.py": "print('hi')\n", "app/routes/users.py": "x = 1\n", [`deep/${"a".repeat(120)}/f.txt`]: "long path" };
    writeFileSync(join(dir, "p.tgz"), tarGz(files));
    execFileSync("tar", ["xzf", "p.tgz"], { cwd: dir });
    expect(readFileSync(join(dir, "main.py"), "utf8")).toBe("print('hi')\n");
    expect(readFileSync(join(dir, "app/routes/users.py"), "utf8")).toBe("x = 1\n");
    expect(readFileSync(join(dir, `deep/${"a".repeat(120)}/f.txt`), "utf8")).toBe("long path");
  });
});
