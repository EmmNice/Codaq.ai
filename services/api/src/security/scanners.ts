/**
 * Runs the external scanners on a project written to a temporary folder:
 *  - Gitleaks: secrets anywhere in the files,
 *  - Opengrep: Codaq's data-flow rules (opengrep-rules.ts),
 *  - OSV-Scanner: known vulnerabilities in dependencies (osv.dev),
 *  - Trivy: Dockerfile / infrastructure-as-code misconfigurations (built-in checks, offline).
 * Every result becomes a GateFinding. A tool that isn't installed, times out or crashes is
 * reported as "not run" with the reason; it never silently passes.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import semver from "semver";
import { fingerprintOf, maskSecrets, severityFromCvss, severityFromWord, type GateCategory, type GateFinding, type GateSeverity, type GateTool, type ToolRun } from "@codaq/core";
import { OPENGREP_RULES } from "./opengrep-rules.js";
import { dependencies, syntheticNpmLock, type Dependency } from "./sbom.js";

export interface ScanInput {
  files: Record<string, string>;
  /** Tools to run (default all). */
  tools?: GateTool[];
  /** Per-tool time limit. */
  timeoutMs?: number;
  /** Folder with the binaries (default SCANNER_BIN_DIR or /opt/scanners). */
  binDir?: string;
}

export interface ScanOutput {
  findings: GateFinding[];
  tools: ToolRun[];
}


function run(cmd: string, args: string[], { cwd, timeoutMs, env }: { cwd: string; timeoutMs: number; env?: Record<string, string> }): Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: "/tmp", XDG_CACHE_HOME: "/tmp/.cache", ...env } }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
      resolve({ code: e ? (typeof e.code === "number" ? e.code : -1) : 0, stdout: String(stdout), stderr: String(stderr).slice(-2000), timedOut: Boolean(e?.killed) });
    });
  });
}

const line = (files: Record<string, string>, file: string, n: number) => (files[file]?.split("\n")[n - 1] ?? "").trim().slice(0, 240);

function mk(tool: GateTool, f: Omit<GateFinding, "fingerprint" | "tool">): GateFinding {
  const base = { ...f, tool, snippet: f.snippet === undefined ? undefined : maskSecrets(f.snippet) };
  return { ...base, fingerprint: fingerprintOf(base) };
}

async function timed(tool: GateTool, fn: () => Promise<{ findings: GateFinding[]; note?: string; version?: string }>): Promise<{ findings: GateFinding[]; run: ToolRun }> {
  const t0 = Date.now();
  try {
    const r = await fn();
    return { findings: r.findings, run: { tool, ok: true, findings: r.findings.length, ms: Date.now() - t0, ...(r.note ? { note: r.note } : {}), ...(r.version ? { version: r.version } : {}) } };
  } catch (e) {
    return { findings: [], run: { tool, ok: false, findings: 0, ms: Date.now() - t0, note: String((e as Error).message ?? e).slice(0, 300) } };
  }
}

// ── Gitleaks ─────────────────────────────────────────────────────────────────

const CRITICAL_SECRETS = /aws|private-key|stripe|bachs|payment|secret-key|github|gitlab|openai|anthropic|gcp|google|azure|slack-bot|twilio|sendgrid|mailgun/i;

async function gitleaks(dir: string, files: Record<string, string>, timeoutMs: number, bin: string) {
  const out = join(dir, "..", "gitleaks.json");
  const r = await run(join(bin, "gitleaks"), ["dir", dir, "--report-format", "json", "--report-path", out, "--no-banner", "--exit-code", "0", "--max-target-megabytes", "2"], { cwd: dir, timeoutMs });
  if (r.timedOut) throw new Error("timed out");
  if (r.code !== 0) throw new Error(`exit ${r.code}: ${r.stderr.split("\n").slice(-3).join(" ")}`);
  const { readFile } = await import("node:fs/promises");
  const items = JSON.parse((await readFile(out, "utf8").catch(() => "[]")) || "[]") as { RuleID: string; Description: string; File: string; StartLine: number; Match: string }[];
  return {
    findings: items
      // Example and test fixtures with obvious placeholders aren't real secrets.
      .filter((i) => !/\.env\.example$/.test(i.File) && !/(your[_-]?|example|placeholder|changeme|xxxx|\*\*\*)/i.test(i.Match))
      .map((i) => {
        const file = relative(dir, i.File);
        return mk("gitleaks", {
          rule: `gitleaks.${i.RuleID}`,
          severity: CRITICAL_SECRETS.test(i.RuleID) ? "critical" : "high",
          category: "secret",
          file,
          line: i.StartLine,
          title: `Secret in the code: ${i.Description}`,
          explanation: "A credential is written into the project. Anyone who sees the code (or the published app, for browser files) can use it.",
          fix: "Remove it, revoke/rotate it with the provider, and read it from an environment variable set with request_secret.",
          snippet: line(files, file, i.StartLine),
        });
      }),
  };
}

// ── Opengrep ─────────────────────────────────────────────────────────────────

async function opengrep(dir: string, files: Record<string, string>, timeoutMs: number, bin: string) {
  if (!Object.keys(files).some((p) => /\.(m?[jt]sx?|cjs|py)$/.test(p))) return { findings: [], note: "no JavaScript/TypeScript/Python files" };
  const rules = join(dir, "..", "codaq-rules.yml");
  await writeFile(rules, OPENGREP_RULES);
  const r = await run(join(bin, "opengrep"), ["scan", "--config", rules, "--json", "--quiet", "--timeout", "20", "--max-target-bytes", "300000", dir], { cwd: dir, timeoutMs });
  if (r.timedOut) throw new Error("timed out");
  let parsed: { version?: string; errors?: { message?: string; level?: string }[]; results?: { check_id: string; path: string; start: { line: number }; extra: { message: string; severity: string; metadata?: { category?: string; fix?: string } } }[] };
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    throw new Error(`no JSON output (exit ${r.code}): ${r.stderr.split("\n").slice(-3).join(" ")}`);
  }
  // A broken rule file must fail loudly, never look like a clean scan.
  const fatal = (parsed.errors ?? []).find((e) => /invalid configuration|Invalid YAML|invalid rule/i.test(e.message ?? ""));
  if (fatal) throw new Error(`rules failed to load: ${String(fatal.message).slice(0, 200)}`);
  return {
    version: parsed.version,
    findings: (parsed.results ?? []).map((x) => {
      const file = relative(dir, x.path);
      const id = x.check_id.replace(/^.*?codaq\./, "codaq.");
      return mk("opengrep", {
        rule: `opengrep.${id}`,
        severity: severityFromWord(x.extra.severity, "medium"),
        category: (x.extra.metadata?.category as GateCategory) ?? "injection",
        file,
        line: x.start.line,
        title: x.extra.message,
        explanation: x.extra.message,
        fix: x.extra.metadata?.fix ?? "Fix the flagged code.",
        snippet: line(files, file, x.start.line),
      });
    }),
  };
}

// ── OSV-Scanner ──────────────────────────────────────────────────────────────

/** The versions npm would install today for manifest ranges (no lockfile). */
async function resolveNpm(deps: Dependency[]): Promise<Dependency[]> {
  const out: Dependency[] = [];
  const queue = [...deps];
  const worker = async () => {
    for (let d = queue.shift(); d; d = queue.shift()) {
      if (d.ecosystem !== "npm" || !d.approximate) {
        out.push(d);
        continue;
      }
      try {
        const res = await fetch(`https://registry.npmjs.org/${d.name.replace("/", "%2F")}`, { headers: { accept: "application/vnd.npm.install-v1+json" }, signal: AbortSignal.timeout(4000) });
        if (!res.ok) throw new Error(String(res.status));
        const meta = (await res.json()) as { versions?: Record<string, unknown> };
        const range = d.range ?? `>=${d.version}`;
        const best = semver.maxSatisfying(Object.keys(meta.versions ?? {}), range);
        out.push({ ...d, version: best ?? d.version, approximate: !best });
      } catch {
        out.push(d);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return out;
}

interface OsvPackage {
  package: { name: string; version: string; ecosystem: string };
  vulnerabilities: { id: string; summary?: string; aliases?: string[]; affected?: { ranges?: { events?: { fixed?: string }[] }[] }[]; database_specific?: { severity?: string } }[];
  groups?: { ids: string[]; max_severity?: string }[];
}

/** Dependencies with manifest ranges resolved to the versions npm would install. */
export async function resolveDependencies(deps: Dependency[], files: Record<string, string>): Promise<Dependency[]> {
  return resolveNpm(deps.map((d) => ({ ...d, range: d.approximate ? rangeFor(files, d) : undefined })));
}

async function osv(dir: string, files: Record<string, string>, timeoutMs: number, bin: string) {
  const deps = await resolveDependencies(dependencies(files), files);
  if (!deps.length) return { findings: [], note: "no dependencies" };
  // Real lockfiles are scanned as they are; manifest-only npm projects get a lockfile with the resolved versions.
  const scanDir = join(dir, "..", "osv");
  await mkdir(scanDir, { recursive: true });
  const hasLock = Object.keys(files).some((p) => /(^|\/)(package-lock\.json|requirements\.txt|go\.mod|yarn\.lock|pnpm-lock\.yaml|poetry\.lock)$/.test(p));
  const synthetic = deps.filter((d) => d.ecosystem === "npm" && !files[d.file.replace(/package\.json$/, "package-lock.json")]);
  if (synthetic.length) await writeFile(join(scanDir, "package-lock.json"), syntheticNpmLock(synthetic));
  const targets = [...(hasLock ? [dir] : []), ...(synthetic.length ? [scanDir] : [])];
  if (!targets.length) return { findings: [], note: "no lockfile or manifest versions" };
  const r = await run(join(bin, "osv-scanner"), ["scan", "source", "--format", "json", "--allow-no-lockfiles", ...targets.flatMap((t) => ["-r", t])], { cwd: dir, timeoutMs });
  if (r.timedOut) throw new Error("timed out");
  let parsed: { results?: { source: { path: string }; packages: OsvPackage[] }[] };
  try {
    parsed = JSON.parse(r.stdout || "{}");
  } catch {
    throw new Error(`no JSON output (exit ${r.code}): ${r.stderr.split("\n").slice(-3).join(" ")}`);
  }
  const findings: GateFinding[] = [];
  for (const res of parsed.results ?? []) {
    const srcFile = res.source.path.startsWith(scanDir) ? deps.find((d) => d.ecosystem === "npm")?.file ?? "package.json" : relative(dir, res.source.path);
    for (const p of res.packages) {
      for (const g of p.groups ?? p.vulnerabilities.map((v) => ({ ids: [v.id], max_severity: undefined }))) {
        const v = p.vulnerabilities.find((x) => g.ids.includes(x.id)) ?? p.vulnerabilities[0]!;
        const score = Number(g.max_severity);
        const severity: GateSeverity = Number.isFinite(score) && g.max_severity ? severityFromCvss(score) : severityFromWord(v.database_specific?.severity, "medium");
        const fixed = v.affected?.flatMap((a) => a.ranges ?? []).flatMap((r2) => r2.events ?? []).map((e) => e.fixed).find(Boolean);
        findings.push(
          mk("osv", {
            rule: `osv.${v.id}`,
            severity,
            category: "dependency",
            file: srcFile,
            line: 1,
            title: `${p.package.name}@${p.package.version}: ${v.summary ?? v.id}`,
            explanation: `${p.package.name} ${p.package.version} has a known vulnerability (${[v.id, ...(v.aliases ?? [])].slice(0, 3).join(", ")}).`,
            fix: fixed ? `Upgrade ${p.package.name} to ${fixed} or later.` : `Upgrade ${p.package.name} to a patched version, or replace it.`,
            package: { name: p.package.name, version: p.package.version, ecosystem: p.package.ecosystem, ...(fixed ? { fixedIn: fixed } : {}) },
            ids: [...new Set([...g.ids, ...(v.aliases ?? [])])].slice(0, 8),
          }),
        );
      }
    }
  }
  return { findings };
}

function rangeFor(files: Record<string, string>, d: Dependency): string | undefined {
  try {
    const pkg = JSON.parse(files[d.file] ?? "{}") as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const r = pkg.dependencies?.[d.name] ?? pkg.devDependencies?.[d.name];
    return r && semver.validRange(r) ? r : undefined;
  } catch {
    return undefined;
  }
}

// ── Trivy (misconfiguration) ─────────────────────────────────────────────────

async function trivy(dir: string, files: Record<string, string>, timeoutMs: number, bin: string) {
  if (!Object.keys(files).some((p) => /(^|\/)(Dockerfile|Containerfile|docker-compose\.ya?ml|.*\.tf|.*\.ya?ml)$/i.test(p) && /Dockerfile|Containerfile|compose|\.tf$|apiVersion:|resource\s+"/i.test(p + (files[p] ?? "").slice(0, 2000)))) {
    return { findings: [], note: "no Dockerfile or infrastructure files" };
  }
  const r = await run(join(bin, "trivy"), ["config", "--skip-check-update", "--format", "json", "--quiet", "--cache-dir", "/tmp/.trivy", dir], { cwd: dir, timeoutMs });
  if (r.timedOut) throw new Error("timed out");
  let parsed: { Results?: { Target: string; Misconfigurations?: { ID: string; Title: string; Description: string; Resolution: string; Severity: string; CauseMetadata?: { StartLine?: number } }[] }[] };
  try {
    parsed = JSON.parse(r.stdout || "{}");
  } catch {
    throw new Error(`no JSON output (exit ${r.code}): ${r.stderr.split("\n").slice(-3).join(" ")}`);
  }
  const findings: GateFinding[] = [];
  for (const res of parsed.Results ?? []) {
    for (const m of res.Misconfigurations ?? []) {
      const ln = m.CauseMetadata?.StartLine ?? 1;
      findings.push(
        mk("trivy", {
          rule: `trivy.${m.ID}`,
          severity: severityFromWord(m.Severity, "low"),
          category: "container",
          file: res.Target,
          line: ln,
          title: m.Title,
          explanation: m.Description,
          fix: m.Resolution,
          snippet: line(files, res.Target, ln),
        }),
      );
    }
  }
  return { findings };
}

/** Writes the project to a temp folder, runs the tools in parallel, cleans up. */
export async function runScanners({ files, tools = ["gitleaks", "opengrep", "osv", "trivy"], timeoutMs = 45_000, binDir: bins }: ScanInput): Promise<ScanOutput> {
  const bin = bins || process.env.SCANNER_BIN_DIR || "/opt/scanners";
  const root = await mkdtemp(join(tmpdir(), "scan-"));
  const dir = join(root, "project");
  try {
    for (const [p, c] of Object.entries(files)) {
      if (p.includes("..") || p.startsWith("/")) continue;
      const target = join(dir, p);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, c);
    }
    const jobs: Promise<{ findings: GateFinding[]; run: ToolRun }>[] = [];
    if (tools.includes("gitleaks")) jobs.push(timed("gitleaks", () => gitleaks(dir, files, timeoutMs, bin)));
    if (tools.includes("opengrep")) jobs.push(timed("opengrep", () => opengrep(dir, files, timeoutMs, bin)));
    if (tools.includes("osv")) jobs.push(timed("osv", () => osv(dir, files, timeoutMs, bin)));
    if (tools.includes("trivy")) jobs.push(timed("trivy", () => trivy(dir, files, timeoutMs, bin)));
    const results = await Promise.all(jobs);
    return { findings: results.flatMap((r) => r.findings), tools: results.map((r) => r.run) };
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
}
