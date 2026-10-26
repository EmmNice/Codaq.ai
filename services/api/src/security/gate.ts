/**
 * The security gate for one project version.
 *
 *   Layer 1 (every build, free to the customer): Codaq's app checks in-process, plus Gitleaks,
 *   Opengrep, OSV-Scanner and (for Dockerfiles/IaC) Trivy in the scanner Lambdas.
 *   Layer 2 (on publish/deploy and the weekly rescan): Amazon Inspector on the dependency SBOM.
 *
 * A scanner that can't run is listed as "not checked" in the report; the gate never claims a
 * check passed when it didn't run.
 */
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { buildReport, codaqChecks, hash, type GateFinding, type GateReport, type GateStage, type GateTool, type ToolRun } from "@codaq/core";

export type { GateStage };
import { inspectSbom } from "./inspector.js";
import { ddb, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import { resolveDependencies } from "./scanners.js";
import { devOnlyPackages, dependencies } from "./sbom.js";

const lambda = new LambdaClient({});

export interface GateDeps {
  /** Runs scanners (the scanner Lambda in production; local binaries in tests). */
  scan?: (input: { files: Record<string, string>; tools: GateTool[] }, which: "core" | "iac") => Promise<{ findings: GateFinding[]; tools: ToolRun[] }>;
  inspector?: (files: Record<string, string>) => Promise<GateFinding[]>;
  /** Also ask Amazon Inspector at the build stage (the agent's checks: what will block publishing). */
  withInspector?: boolean;
}

/**
 * Inspector, cached per distinct dependency set for 24 hours (in memory for the task, and in
 * DynamoDB across tasks): agent tasks verify several times and most edits don't change
 * dependencies, while each ScanSbom call is billed (about $0.03). The weekly rescan bypasses this.
 */
export function cachedInspector(): (files: Record<string, string>) => Promise<GateFinding[]> {
  const seen = new Map<string, Promise<GateFinding[]>>();
  return async (files) => {
    const deps = await resolveDependencies(dependencies(files), files);
    if (!deps.length) return [];
    const key = hash(deps.map((d) => `${d.ecosystem}:${d.name}@${d.version}`).sort().join("|"));
    if (!seen.has(key)) seen.set(key, inspectCached(key, deps).catch((e) => (seen.delete(key), Promise.reject(e))));
    return seen.get(key)!;
  };
}

/** Like cachedInspector, and counts the calls that were actually billed (cache misses). */
export function billedInspector(): { inspect: (files: Record<string, string>) => Promise<GateFinding[]>; billed: () => number } {
  let billed = 0;
  return {
    billed: () => billed,
    inspect: async (files) => {
      const deps = await resolveDependencies(dependencies(files), files);
      if (!deps.length) return [];
      const key = hash(deps.map((d) => `${d.ecosystem}:${d.name}@${d.version}`).sort().join("|"));
      return inspectCached(key, deps, () => billed++);
    },
  };
}

async function inspectCached(key: string, deps: Awaited<ReturnType<typeof resolveDependencies>>, onBilled?: () => void): Promise<GateFinding[]> {
  const Key = { PK: `INSPECTOR#${key}`, SK: "RESULT" };
  const hit = await ddb.send(new GetCommand({ TableName: env.tableName, Key })).then((r) => r.Item, () => undefined);
  if (hit?.findings && Number(hit.ttl) > Date.now() / 1000) return JSON.parse(String(hit.findings)) as GateFinding[];
  const findings = await inspectSbom(deps);
  onBilled?.();
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...Key, findings: JSON.stringify(findings).slice(0, 350_000), ttl: ttlIn(86_400) } })).catch(() => undefined);
  return findings;
}

const IAC = /(^|\/)(Dockerfile|Containerfile|docker-compose\.ya?ml|[\w.-]+\.tf)$/i;

async function invokeScanner(input: { files: Record<string, string>; tools: GateTool[] }, which: "core" | "iac") {
  const fn = which === "core" ? process.env.SCANNER_FUNCTION : process.env.SCANNER_IAC_FUNCTION;
  if (!fn) throw new Error("scanner not configured");
  const res = await lambda.send(new InvokeCommand({ FunctionName: fn, Payload: Buffer.from(JSON.stringify(input)) }));
  const body = JSON.parse(Buffer.from(res.Payload ?? new Uint8Array()).toString("utf8") || "{}");
  if (res.FunctionError) throw new Error(`scanner failed: ${String(body.errorMessage ?? res.FunctionError).slice(0, 200)}`);
  return body as { findings: GateFinding[]; tools: ToolRun[] };
}

async function defaultInspector(files: Record<string, string>) {
  return inspectSbom(await resolveDependencies(dependencies(files), files));
}
let deployInspector: ReturnType<typeof cachedInspector> | null = null;

/** Files worth scanning: code and config, not images or the kit's own manifest. */
function scannable(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([p, c]) => c.length <= 400_000 && !/\.(png|jpe?g|gif|webp|ico|svg|woff2?|ttf|mp4|mp3|pdf)$/i.test(p)));
}

export async function securityGate(allFiles: Record<string, string>, stage: GateStage, deps: GateDeps = {}): Promise<GateReport> {
  const files = scannable(allFiles);
  const tools: ToolRun[] = [];
  const findings: GateFinding[] = [];

  const t0 = Date.now();
  try {
    const own = codaqChecks(files);
    findings.push(...own);
    tools.push({ tool: "codaq", ok: true, findings: own.length, ms: Date.now() - t0 });
  } catch (e) {
    tools.push({ tool: "codaq", ok: false, findings: 0, ms: Date.now() - t0, note: String((e as Error).message).slice(0, 200) });
  }

  const scan = deps.scan ?? invokeScanner;
  const jobs: Promise<void>[] = [];
  const runScan = (which: "core" | "iac", list: GateTool[]) =>
    jobs.push(
      scan({ files, tools: list }, which).then(
        (r) => {
          findings.push(...r.findings);
          tools.push(...r.tools);
        },
        (e) => {
          for (const tool of list) tools.push({ tool, ok: false, findings: 0, ms: 0, note: String((e as Error).message).slice(0, 200) });
        },
      ),
    );
  runScan("core", ["gitleaks", "opengrep", "osv"]);
  if (Object.keys(files).some((p) => IAC.test(p))) runScan("iac", ["trivy"]);
  if (stage !== "build" || deps.withInspector) {
    const t1 = Date.now();
    jobs.push(
      (deps.inspector ?? (stage === "deploy" ? (deployInspector ??= cachedInspector()) : defaultInspector))(files).then(
        (r) => {
          findings.push(...r);
          tools.push({ tool: "inspector", ok: true, findings: r.length, ms: Date.now() - t1 });
        },
        (e) => {
          tools.push({ tool: "inspector", ok: false, findings: 0, ms: Date.now() - t1, note: String((e as Error).message).slice(0, 200) });
        },
      ),
    );
  }
  await Promise.all(jobs);
  // A vulnerable sub-dependency (not in any package.json): say how to actually fix it.
  const direct = new Set<string>();
  for (const [p, c] of Object.entries(allFiles)) {
    if (!/(^|\/)package\.json$/.test(p) || /node_modules\//.test(p)) continue;
    try {
      const pkg = JSON.parse(c) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      for (const n of [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]) direct.add(n);
    } catch {
      /* invalid manifest */
    }
  }
  for (const f of findings) {
    if (f.package?.ecosystem !== "npm" || direct.has(f.package.name) || /overrides/.test(f.fix)) continue;
    f.fix = `${f.fix} ${f.package.name} is a sub-dependency: upgrade the package that pulls it in to its latest version (for example express), or add "overrides": { "${f.package.name}": "${f.package.fixedIn ? `^${f.package.fixedIn}` : "<patched version>"}" } to package.json, then run npm install so package-lock.json is updated.`;
  }
  // Build-only packages: what they're flagged for can't reach visitors, so at most Medium.
  const devOnly = devOnlyPackages(allFiles);
  for (const f of findings) {
    if (f.package?.ecosystem !== "npm" || !devOnly.has(f.package.name) || (f.severity !== "critical" && f.severity !== "high")) continue;
    f.severity = "medium";
    f.explanation = `${f.explanation} ${f.package.name} is only used to build or test the app, not in the published app, so this doesn't block publishing.`.trim();
  }
  return buildReport({ findings, files, tools });
}
