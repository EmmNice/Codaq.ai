/**
 * Deployment blocking: before publishing to Codaq hosting or deploying to Vercel/Netlify/Railway,
 * the exact files being shipped are scanned. Unresolved Critical or
 * High findings block the deployment; Medium and Low are reported only.
 */
import { isBlocking, type GateReport } from "@codaq/core";
import { securityGate, type GateDeps } from "../security/gate.js";
import { getSecurityReport, saveSecurityReport } from "./security-reports.js";
import { HttpError } from "./http.js";

/** Stays inside the API's 29 s limit; slow scanners are reported as "not checked". */
const DEPLOY_SCAN_MS = 20_000;

export async function assertDeployable(ownerSub: string, projectId: string, version: number, files: Record<string, string>, deps: GateDeps = {}): Promise<GateReport> {
  const timeout = new Promise<null>((r) => setTimeout(() => r(null), DEPLOY_SCAN_MS));
  const report = await Promise.race([securityGate(files, "deploy", deps), timeout]);
  const previous = await getSecurityReport(projectId, version).catch(() => null);
  if (!report) {
    // No answer in time: rely on a complete scan of this exact version, if there is one.
    if (previous && previous.tools.every((t) => t.ok) && !previous.blocked) return previous;
    throw new HttpError(503, "SECURITY_SCAN_UNAVAILABLE", "The security check couldn't finish right now, so nothing was published. Please try again in a minute.");
  }
  await saveSecurityReport(ownerSub, projectId, version, report, { stage: "deploy" }).catch((e) => console.warn("deploy report not saved", e));
  const coreFailed = report.tools.filter((t) => !t.ok && ["gitleaks", "opengrep", "osv"].includes(t.tool));
  if (coreFailed.length && !(previous && previous.tools.every((t) => t.ok) && !previous.blocked)) {
    console.warn("deploy gate: core scanners failed", coreFailed.map((t) => t.tool));
    throw new HttpError(503, "SECURITY_SCAN_UNAVAILABLE", "The security check couldn't run right now, so nothing was published. Please try again in a minute.");
  }
  if (report.blocked) {
    const top = report.findings.filter(isBlocking).slice(0, 5);
    throw new HttpError(409, "SECURITY_BLOCKED", `${report.summary} Ask Codaq to fix them: fixes for security findings are free.`, {
      counts: report.counts,
      findings: top.map((f) => ({ severity: f.severity, title: f.title, file: f.file, line: f.line, fix: f.fix })),
      version,
    });
  }
  return report;
}
