/**
 * Platform-side backend verification (E3). Before, backends were only "verified" if the model
 * chose to call http_request, and start_server counted any HTTP status (even 500) as ready.
 * Now, after an agent task that changed a backend, the platform itself installs dependencies,
 * starts the server exactly as the Console runner would (detectRunPlan), and requires a 2xx
 * from a health route. Failures feed the repair loop like web build/browser failures do.
 */
import { detectRunPlan, type RunPlan } from "../runner/detect.js";

export interface BackendWorkspace {
  exec(command: string, opts: { cwd?: string; timeoutSec?: number }): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }>;
  startBackground(name: string, command: string, cwd?: string): Promise<unknown>;
  backgroundLogs(name: string): Promise<{ running: boolean; exitCode: number | null; output: string }>;
  stopBackground(name: string): Promise<unknown>;
  http(req: { port?: number; path: string }): Promise<{ status: number; body?: string; error?: string }>;
}

export interface BackendCheckResult {
  ran: boolean;
  ok: boolean;
  plan?: Pick<RunPlan, "language" | "workdir" | "start">;
  /** Route that answered 2xx, when ok. */
  path?: string;
  status?: number;
  failures: string[];
}

const HEALTH_PATHS = ["/health", "/api/health", "/healthz", "/"];
const tail = (s: string, n = 1200) => s.slice(-n).trim();

/** Whether this task's changes touch the backend the runner would start. */
export function backendTouched(plan: RunPlan, changed: Iterable<string>): boolean {
  const prefix = plan.workdir ? `${plan.workdir}/` : "";
  for (const p of changed) if (!prefix || p.startsWith(prefix)) return true;
  return false;
}

export async function checkBackend(
  files: Record<string, string>,
  changed: Iterable<string>,
  ws: () => Promise<BackendWorkspace>,
  opts: { timeLeftSec: () => number; waitSec?: number; pollMs?: number } = { timeLeftSec: () => 600 },
): Promise<BackendCheckResult> {
  const plan = detectRunPlan(files);
  if ("error" in plan || !backendTouched(plan, changed)) return { ran: false, ok: true, failures: [] };
  const where = { language: plan.language, workdir: plan.workdir, start: plan.start };
  const cwd = plan.workdir || ".";
  const w = await ws();
  // The agent's own dev server may hold the port.
  await w.stopBackground("server").catch(() => undefined);

  const installSec = Math.min(240, opts.timeLeftSec() - 30);
  if (installSec < 10) return { ran: false, ok: true, plan: where, failures: [] };
  const install = await w.exec(plan.install, { cwd, timeoutSec: installSec });
  if (install.exitCode !== 0) {
    return { ran: true, ok: false, plan: where, failures: [`backend: dependency install failed (\`${plan.install}\`, exit ${install.exitCode}): ${tail(install.stderr || install.stdout)}`] };
  }

  await w.startBackground("platform-check", plan.start, cwd);
  const deadline = Date.now() + Math.min(opts.waitSec ?? 60, Math.max(5, opts.timeLeftSec() - 10)) * 1000;
  let last = { path: "/", status: 0 };
  try {
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, opts.pollMs ?? 2_000));
      const logs = await w.backgroundLogs("platform-check");
      if (!logs.running) {
        return { ran: true, ok: false, plan: where, failures: [`backend: the server exited (code ${logs.exitCode}) when started with \`${plan.start}\`: ${tail(logs.output)}`] };
      }
      for (const path of HEALTH_PATHS) {
        const r = await w.http({ port: plan.port, path });
        if (r.status >= 200 && r.status < 300) return { ran: true, ok: true, plan: where, path, status: r.status, failures: [] };
        if (r.status > 0) last = { path, status: r.status };
      }
    }
    const logs = await w.backgroundLogs("platform-check").catch(() => ({ output: "" }));
    const what = last.status ? `answered HTTP ${last.status} on ${last.path} but no health route returned 2xx` : `never answered on port ${plan.port}`;
    return {
      ran: true,
      ok: false,
      plan: where,
      status: last.status || undefined,
      failures: [`backend: started with \`${plan.start}\`, ${what}. Add GET /health returning 200, listen on 0.0.0.0:$PORT, and fix any startup errors: ${tail(logs.output, 800)}`],
    };
  } finally {
    await w.stopBackground("platform-check").catch(() => undefined);
  }
}
