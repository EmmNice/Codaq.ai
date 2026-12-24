import type { RunLanguage } from "@codaq/core";

/**
 * Works out how to run a project: which runtime image, how to install dependencies and how
 * to start it. The app must listen on $PORT (8080) on 0.0.0.0 to be reachable from the preview.
 */
export interface RunPlan {
  language: RunLanguage;
  /** Folder (relative to the project root) the commands run in. */
  workdir: string;
  install: string;
  start: string;
  port: number;
}

export const RUN_PORT = 8080;

const has = (files: Record<string, string>, p: string) => p in files;

function pyEntry(files: Record<string, string>, dir: string): string | null {
  const prefix = dir ? `${dir}/` : "";
  for (const f of ["main.py", "app.py", "server.py", "app/main.py", "src/main.py"]) {
    if (has(files, prefix + f)) return f;
  }
  return null;
}

export function detectRunPlan(files: Record<string, string>): RunPlan | { error: string } {
  // Prefer a backend folder when the project is full-stack.
  for (const dir of ["server", "backend", "api", ""]) {
    const p = dir ? `${dir}/` : "";

    // Python
    const entry = pyEntry(files, dir);
    if (entry || has(files, `${p}requirements.txt`) || has(files, `${p}pyproject.toml`)) {
      if (!entry) continue;
      const source = files[p + entry] ?? "";
      const module = entry.replace(/\.py$/, "").replace(/\//g, ".");
      const install = has(files, `${p}requirements.txt`) ? "pip install --no-cache-dir -q -r requirements.txt" : "true";
      let start = `python ${entry}`;
      if (/FastAPI\(|from fastapi/.test(source)) start = `python -m uvicorn ${module}:app --host 0.0.0.0 --port $PORT`;
      else if (/Flask\(/.test(source)) start = `python -m flask --app ${module} run --host 0.0.0.0 --port $PORT`;
      const needs = /fastapi/.test(source) && !/uvicorn/.test(files[`${p}requirements.txt`] ?? "") ? " && pip install -q uvicorn" : "";
      return { language: "python", workdir: dir, install: install + needs, start, port: RUN_PORT };
    }

    // Go
    if (has(files, `${p}go.mod`)) {
      return { language: "go", workdir: dir, install: "go mod download", start: "go run .", port: RUN_PORT };
    }

    // Node (only for a real server, not a frontend-only Vite app in the root)
    if (has(files, `${p}package.json`)) {
      let pkg: { scripts?: Record<string, string>; dependencies?: Record<string, string> } = {};
      try {
        pkg = JSON.parse(files[`${p}package.json`]!);
      } catch {
        return { error: `${p}package.json is not valid JSON.` };
      }
      const deps = pkg.dependencies ?? {};
      const isServer = ["express", "fastify", "koa", "hono", "@nestjs/core"].some((d) => d in deps) || Boolean(pkg.scripts?.start && !/vite|next|react-scripts/.test(pkg.scripts.start));
      if (!isServer && dir === "") continue;
      if (!isServer) continue;
      const start = pkg.scripts?.start ? "npm start" : ["index.js", "server.js", "src/index.js", "app.js"].map((f) => p + f).find((f) => has(files, f))?.slice(p.length);
      if (!start) return { error: `Add a "start" script to ${p}package.json.` };
      return { language: "node", workdir: dir, install: "npm install --no-audit --no-fund --silent", start: start === "npm start" ? start : `node ${start}`, port: RUN_PORT };
    }
  }
  return { error: "No backend to run. Codaq can run Python (FastAPI, Flask), Node (Express, Fastify) and Go servers." };
}
