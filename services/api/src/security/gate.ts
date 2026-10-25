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
import { buildReport, codaqChecks, type GateFinding, type GateReport, type GateStage, type GateTool, type ToolRun } from "@codaq/core";

export type { GateStage };
import { inspectSbom } from "./inspector.js";
import { resolveDependencies } from "./scanners.js";
import { devOnlyPackages, dependencies } from "./sbom.js";

const lambda = new LambdaClient({});

export interface GateDeps {
  /** Runs scanners (the scanner Lambda in production; local binaries in tests). */
  scan?: (input: { files: Record<string, string>; tools: GateTool[] }, which: "core" | "iac") => Promise<{ findings: GateFinding[]; tools: ToolRun[] }>;
  inspector?: (files: Record<string, string>) => Promise<GateFinding[]>;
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
  if (stage !== "build") {
    const t1 = Date.now();
    jobs.push(
      (deps.inspector ?? defaultInspector)(files).then(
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
  // Build-only packages: what they're flagged for can't reach visitors, so at most Medium.
  const devOnly = devOnlyPackages(allFiles);
  for (const f of findings) {
    if (f.package?.ecosystem !== "npm" || !devOnly.has(f.package.name) || (f.severity !== "critical" && f.severity !== "high")) continue;
    f.severity = "medium";
    f.explanation = `${f.explanation} ${f.package.name} is only used to build or test the app, not in the published app, so this doesn't block publishing.`.trim();
  }
  return buildReport({ findings, files, tools });
}
