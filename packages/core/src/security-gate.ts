/**
 * Security gate: one finding format for every scanner (Codaq checks, Gitleaks, Opengrep, OSV,
 * Trivy, Amazon Inspector), stable fingerprints, the deploy decision and a plain-language report.
 *
 * Rules:
 *  - Critical and High findings block deployment; Medium and Low are reported, not blocking.
 *  - A finding can be suppressed only with a written justification on the same line or the line
 *    above: `codaq-ignore <rule-id>: <why, at least 20 characters>`. Suppressions are listed in
 *    the report. Suppressing Critical findings is never allowed.
 */

export type GateSeverity = "critical" | "high" | "medium" | "low";
export type GateStage = "build" | "deploy" | "schedule";
export type GateTool = "codaq" | "gitleaks" | "opengrep" | "osv" | "trivy" | "inspector";

export type GateCategory =
  | "secret"
  | "injection"
  | "xss"
  | "auth"
  | "authorization"
  | "validation"
  | "headers"
  | "cors"
  | "dependency"
  | "container"
  | "config"
  | "webhook"
  | "payment"
  | "crypto"
  | "exposure";

export interface GateFinding {
  /** Stable across line moves: tool + rule + file + the matched code (normalized). */
  fingerprint: string;
  tool: GateTool;
  rule: string;
  severity: GateSeverity;
  category: GateCategory;
  file: string;
  line: number;
  /** Short title for people. */
  title: string;
  /** What's wrong and why it matters, in plain words. */
  explanation: string;
  /** What to change. */
  fix: string;
  /** The matched code (one line, trimmed, secrets masked). */
  snippet?: string;
  /** Dependency findings. */
  package?: { name: string; version: string; ecosystem: string; fixedIn?: string };
  ids?: string[];
}

export interface Suppression {
  rule: string;
  file: string;
  line: number;
  justification: string;
  /** Accepted (had a justification and wasn't Critical) or rejected (finding still counts). */
  accepted: boolean;
}

export interface ToolRun {
  tool: GateTool;
  ok: boolean;
  findings: number;
  ms: number;
  /** Why it didn't run or failed (e.g. no lockfile, timed out). */
  note?: string;
  version?: string;
}

export interface GateReport {
  version: 1;
  scannedAt: string;
  files: number;
  findings: GateFinding[];
  suppressed: Suppression[];
  tools: ToolRun[];
  counts: Record<GateSeverity, number>;
  /** True when unresolved Critical/High findings exist: deployment is blocked. */
  blocked: boolean;
  /** One or two plain sentences for the user. */
  summary: string;
}

export const SEVERITY_ORDER: Record<GateSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 };
export const BLOCKING: GateSeverity[] = ["critical", "high"];

/** Small, dependency-free string hash (FNV-1a 64 via two 32-bit halves), hex. */
export function hash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

/** Masks anything that looks like a credential in a snippet before it is stored or shown. */
export function maskSecrets(text: string): string {
  return text
    .replace(/\b(AKIA|ASIA)[0-9A-Z]{12}([0-9A-Z]{4})\b/g, "$1************$2")
    .replace(/\b((?:sk|rk|pk)_(?:live|test)_)[0-9A-Za-z]{6,}/g, "$1****")
    .replace(/\b(FLWSECK(?:_TEST)?-)[0-9A-Za-z]{6,}/g, "$1****")
    .replace(/\b(gh[pousr]_|github_pat_|xox[baprs]-|sk-(?:proj-)?)[0-9A-Za-z_-]{6,}/g, "$1****")
    .replace(/(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]*/g, "$1 …")
    .replace(/([\w-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[\w-]*["']?\s*[:=]\s*["'])[^"']{4,}(["'])/gi, "$1****$2")
    // Long random-looking quoted strings (keys) even without a telling name.
    .replace(/(["'`])(?=[A-Za-z0-9+/=_-]{28,}\1)(?=[^"'`]*\d)(?=[^"'`]*[a-z])(?=[^"'`]*[A-Z])[A-Za-z0-9+/=_-]{28,}\1/g, "$1****$1")
    // Credentials inside URLs (postgres://user:pass@host) and values in KEY=value env lines.
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^:/\s@]+:)[^@\s]+@/gi, "$1****@")
    .replace(/^(\s*(?:export\s+)?[A-Z][A-Z0-9_]*=).+$/gm, "$1****");
}

export function fingerprintOf(f: Pick<GateFinding, "tool" | "rule" | "file" | "snippet" | "package">): string {
  const code = (f.snippet ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const pkg = f.package ? `${f.package.ecosystem}:${f.package.name}@${f.package.version}` : "";
  return hash(`${f.rule}|${f.file}|${code}|${pkg}`);
}

const SUPPRESS = /codaq-ignore\s+([\w.\-/]+)\s*:\s*(.+?)\s*(?:\*\/|-->|$)/;

/**
 * Applies justified suppressions. Returns the findings that still count and the list of
 * suppressions (accepted and rejected) for the report.
 */
export function applySuppressions(findings: GateFinding[], files: Record<string, string>): { findings: GateFinding[]; suppressed: Suppression[] } {
  const kept: GateFinding[] = [];
  const suppressed: Suppression[] = [];
  for (const f of findings) {
    const lines = files[f.file]?.split("\n") ?? [];
    // The comment may sit on the line, the line above, or above the start of the same statement when
    // it spans lines (live, clinic acceptance 2026-10-31: a justified comment above
    // `const updated = await query(` didn't count for the SQL on the next line, and three parts in a
    // row ran out of time "fixing" an already-safe query).
    const candidates = [lines[f.line - 1] ?? "", lines[f.line - 2] ?? ""];
    for (let i = f.line - 2; i >= Math.max(1, f.line - 4); i--) {
      const prev = (lines[i - 1] ?? "").trim();
      if (!prev || /[;}]$/.test(prev) || SUPPRESS.test(prev)) {
        if (SUPPRESS.test(prev)) candidates.push(prev);
        break;
      }
    }
    const here = candidates.map((l) => SUPPRESS.exec(l)).find((m) => m && (m[1] === f.rule || f.rule.endsWith(`.${m[1]}`) || m[1] === f.rule.split(".").pop()));
    if (!here) {
      kept.push(f);
      continue;
    }
    const justification = here[2]!.trim();
    const accepted = f.severity !== "critical" && justification.length >= 20;
    suppressed.push({ rule: f.rule, file: f.file, line: f.line, justification: justification.slice(0, 300), accepted });
    if (!accepted) kept.push(f);
  }
  return { findings: kept, suppressed };
}

/** Same problem found by two tools (same file, category, line ±1): keep the most severe. */
export function dedupe(findings: GateFinding[]): GateFinding[] {
  const out: GateFinding[] = [];
  const sorted = [...findings].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (a.tool === "codaq" ? -1 : 1));
  for (const f of sorted) {
    const dup = out.find((o) =>
      o.fingerprint === f.fingerprint ||
      // The same issue reported by two tools on the same line (e.g. Codaq and Opengrep on one query).
      (o.file === f.file && o.category === f.category && o.line === f.line && o.tool !== f.tool && !f.package && !o.package) ||
      (o.package && f.package && o.package.name === f.package.name && o.package.version === f.package.version && (o.ids ?? []).some((id) => (f.ids ?? []).includes(id))),
    );
    if (dup) {
      dup.ids = [...new Set([...(dup.ids ?? []), ...(f.ids ?? [])])];
      continue;
    }
    out.push({ ...f });
  }
  return out.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.file.localeCompare(b.file) || a.line - b.line);
}

export function countBySeverity(findings: GateFinding[]): Record<GateSeverity, number> {
  const c: Record<GateSeverity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of findings) c[f.severity]++;
  return c;
}

export function isBlocking(f: GateFinding): boolean {
  return BLOCKING.includes(f.severity);
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function summarize(counts: Record<GateSeverity, number>, tools: ToolRun[]): string {
  const failed = tools.filter((t) => !t.ok);
  const blocking = counts.critical + counts.high;
  const parts: string[] = [];
  if (blocking) parts.push(`${plural(blocking, "serious problem")} (${counts.critical} critical, ${counts.high} high) must be fixed before this app can be published.`);
  else parts.push("No critical or high-risk problems found.");
  if (counts.medium + counts.low) parts.push(`${plural(counts.medium + counts.low, "smaller issue")} (${counts.medium} medium, ${counts.low} low) to look at when you can.`);
  if (failed.length) parts.push("Part of the security scan didn't run this time; Codaq checks again on the next build.");
  return parts.join(" ");
}

export function buildReport(input: { findings: GateFinding[]; files: Record<string, string>; tools: ToolRun[]; scannedAt?: string }): GateReport {
  const { findings, suppressed } = applySuppressions(dedupe(input.findings), input.files);
  const counts = countBySeverity(findings);
  return {
    version: 1,
    scannedAt: input.scannedAt ?? new Date().toISOString(),
    files: Object.keys(input.files).length,
    findings: findings.slice(0, 300),
    suppressed,
    tools: input.tools,
    counts,
    blocked: counts.critical + counts.high > 0,
    summary: summarize(counts, input.tools),
  };
}

/** The blocking findings as instructions for the agent's repair round. */
export function repairBrief(findings: GateFinding[]): string[] {
  return findings
    .filter(isBlocking)
    .slice(0, 12)
    .map((f) => `security [${f.severity}] ${f.title} (${f.file}${f.line ? `:${f.line}` : ""}, rule ${f.rule}): ${f.fix}`);
}

/** CVSS score → severity (FIRST CVSS v3 bands). */
export function severityFromCvss(score: number | undefined | null): GateSeverity {
  if (score === undefined || score === null || Number.isNaN(score)) return "medium";
  if (score >= 9) return "critical";
  if (score >= 7) return "high";
  if (score >= 4) return "medium";
  return "low";
}

export function severityFromWord(word: string | undefined | null, fallback: GateSeverity = "medium"): GateSeverity {
  const w = String(word ?? "").toLowerCase();
  if (w === "critical") return "critical";
  if (w === "high" || w === "error") return "high";
  if (w === "medium" || w === "moderate" || w === "warning") return "medium";
  if (w === "low" || w === "info" || w === "note" || w === "informational") return "low";
  return fallback;
}

/**
 * What the editor shows for a build's security scan. `summary` and each finding's `message` keep
 * the older report shape, so clients built before the gate (the mobile app) still read it.
 */
export interface GateReportView {
  counts: Record<GateSeverity, number>;
  blocked: boolean;
  /** Legacy counts (high includes critical). */
  summary: { high: number; medium: number; low: number };
  /** One or two plain sentences for the user. */
  text: string;
  findings: (GateFinding & { message: string })[];
  tools: ToolRun[];
  suppressed: Suppression[];
  /** What the agent fixed automatically (free to the customer). */
  autoFix?: { rounds: number; fixed: number; stop?: string; rawMicro: number };
}

export function gateView(report: Pick<GateReport, "counts" | "blocked" | "summary" | "findings" | "tools" | "suppressed">, autoFix?: GateReportView["autoFix"], maxFindings = 50): GateReportView {
  return {
    counts: report.counts,
    blocked: report.blocked,
    summary: { high: report.counts.critical + report.counts.high, medium: report.counts.medium, low: report.counts.low },
    text: report.summary,
    findings: report.findings.slice(0, maxFindings).map((f) => ({ ...f, message: f.title })),
    tools: report.tools,
    suppressed: report.suppressed,
    ...(autoFix ? { autoFix } : {}),
  };
}

/** Scanner names in rule ids ("gitleaks.x") are internal; customers see Codaq's own rule ids. */
const INTERNAL_RULE_PREFIX = /^(gitleaks|opengrep|semgrep|osv|trivy|inspector)\./i;

/**
 * The security result as a customer may see it: which tools ran, their raw cost and which
 * scanner found what are internal (Codaq's suppliers are confidential). Findings keep their
 * severity, plain explanation, fix, file and line.
 */
export function customerSecurity<T>(view: T): T {
  if (!view || typeof view !== "object") return view;
  const v = view as Record<string, unknown>;
  const out: Record<string, unknown> = { ...v };
  if ("tools" in out) out.tools = [];
  if (out.autoFix && typeof out.autoFix === "object") {
    const { rawMicro: _raw, ...rest } = out.autoFix as Record<string, unknown>;
    out.autoFix = rest;
  }
  if (Array.isArray(out.findings)) {
    out.findings = (out.findings as Record<string, unknown>[]).map((f) => ({
      ...f,
      ...(typeof f.tool === "string" ? { tool: "codaq" } : {}),
      ...(typeof f.rule === "string" ? { rule: (f.rule as string).replace(INTERNAL_RULE_PREFIX, "codaq.") } : {}),
    }));
  }
  if (typeof out.summary === "string") out.summary = (out.summary as string).replace(/Not checked this time: [^.]*\./, "Part of the security scan didn't run this time; Codaq checks again on the next build.");
  if (typeof out.text === "string") out.text = (out.text as string).replace(/Not checked this time: [^.]*\./, "Part of the security scan didn't run this time; Codaq checks again on the next build.");
  return out as T;
}
