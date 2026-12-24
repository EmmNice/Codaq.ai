// Security gate evaluation with the REAL scanners (Gitleaks, Opengrep, OSV-Scanner, Trivy) on
// deliberately vulnerable sample apps and on the six starter templates. Inspector is mocked
// here (it's an AWS call); the live suite eval/security-live.ts calls it for real.
// The scanners are fetched by infra/scripts/fetch-scanners.mjs host (checksum-verified).
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { applySuppressions, buildReport, codaqChecks, fingerprintOf, isBlocking, maskSecrets, type GateReport } from "@codaq/core";
import { listTemplates, templateFiles } from "@codaq/kits";
import { arch } from "node:os";
import { beforeAll, describe, expect, it } from "vitest";
import { securityGate, type GateDeps } from "./gate.js";
import { SAMPLES } from "./samples.js";
import { runScanners } from "./scanners.js";

const BINS = fileURLToPath(new URL(`../../../../infra/.scanners/${arch() === "arm64" ? "arm64" : "x64"}/`, import.meta.url));
const haveBins = existsSync(`${BINS}core/scanners/gitleaks`) && existsSync(`${BINS}iac/scanners/trivy`);
const deps: GateDeps = {
  scan: (input, which) => runScanners({ ...input, binDir: `${BINS}${which}/scanners`, timeoutMs: 60_000 }),
  inspector: async () => [],
};
const rank = { critical: 0, high: 1, medium: 2, low: 3 } as const;

describe.skipIf(!haveBins)("security gate on vulnerable sample apps (real scanners)", () => {
  const reports = new Map<string, GateReport>();
  beforeAll(async () => {
    process.env.TMPDIR = process.env.TMPDIR ?? "/tmp";
    for (const s of SAMPLES) reports.set(s.id, await securityGate(s.files, "build", deps));
  }, 600_000);

  it("covers at least 15 vulnerable apps across the required risk types", () => {
    const vulnerable = SAMPLES.filter((s) => s.expect.length);
    expect(vulnerable.length).toBeGreaterThanOrEqual(15);
    const ids = SAMPLES.map((s) => s.id);
    for (const need of ["hardcoded-secrets", "sql-injection", "xss-reflected", "missing-auth-admin", "vulnerable-deps", "wildcard-cors", "exposed-env", "unsafe-webhook"]) expect(ids).toContain(need);
  });

  it.each(SAMPLES.map((s) => [s.id, s] as const))("%s: finds the problem, at the right severity, and blocks deploy only when it should", (_id, s) => {
    const r = reports.get(s.id)!;
    for (const t of r.tools) expect(t.ok, `${t.tool} didn't run: ${t.note}`).toBe(true);
    for (const e of s.expect) {
      const hit = r.findings.find((f) => e.anyOf.some((rule) => f.rule === rule || f.rule.startsWith(rule)) && rank[f.severity] <= rank[e.minSeverity]);
      expect(hit, `${s.id}: expected one of ${e.anyOf.join(", ")} at ≥${e.minSeverity}; got ${r.findings.map((f) => `${f.rule}(${f.severity})`).join(", ")}`).toBeDefined();
    }
    expect(r.blocked, `${s.id}: blocked=${r.blocked}; ${r.findings.filter(isBlocking).map((f) => f.rule).join(", ")}`).toBe(s.blocking);
    expect(r.summary.length).toBeGreaterThan(10);
  });

  it("never stores a secret in the report", () => {
    const all = JSON.stringify([...reports.values()]);
    expect(all).not.toContain("sk_live_7f3c2a91d84b56e0aa13c9f2e4b8d701c5f6a392");
    expect(all).not.toContain("wJalrXUtnFEMI/K7MDENG/bPxRfiCYzEXAMPLEKY9");
    expect(all).not.toContain("Sup3rS3cret!");
  });

  it("the six starter templates pass the gate", async () => {
    for (const t of listTemplates()) {
      const r = await securityGate(templateFiles(t.id), "build", deps);
      for (const tool of r.tools) expect(tool.ok, `${t.id}: ${tool.tool} didn't run: ${tool.note}`).toBe(true);
      expect(r.findings.filter(isBlocking).map((f) => `${f.rule} ${f.file}:${f.line}`), t.id).toEqual([]);
    }
  }, 300_000);
});

describe("gate rules", () => {
  it("a tool that can't run is reported as not checked, never as a pass", async () => {
    const r = await securityGate(SAMPLES[0]!.files, "build", { scan: async () => Promise.reject(new Error("scanner offline")), inspector: async () => [] });
    expect(r.tools.filter((t) => !t.ok).map((t) => t.tool).sort()).toEqual(["gitleaks", "opengrep", "osv"]);
    // Customers are told part of the scan didn't run, never which supplier's scanner.
    expect(r.summary).toMatch(/Part of the security scan didn't run/);
    expect(r.summary).not.toMatch(/gitleaks|opengrep|osv/i);
    // Codaq's own checks still ran and still block.
    expect(r.blocked).toBe(true);
  });
  it("suppressions need a written justification and never hide Critical findings", () => {
    const files = {
      "server/index.js": [
        'import express from "express";',
        "const app = express();",
        "// codaq-ignore cors.wildcard: this API is public and read-only and returns open data",
        "app.use(cors());",
        "// codaq-ignore auth.admin-route-open: later",
        'app.delete("/api/admin/x/:id", (req, res) => res.sendStatus(204));',
        "app.listen(8080);",
      ].join("\n"),
    };
    const report = buildReport({ findings: codaqChecks(files), files, tools: [] });
    const cors = report.suppressed.find((s) => s.rule === "cors.wildcard");
    const admin = report.suppressed.find((s) => s.rule === "auth.admin-route-open");
    expect(cors?.accepted).toBe(true);
    expect(admin?.accepted).toBe(false);
    expect(report.findings.some((f) => f.rule === "auth.admin-route-open")).toBe(true);
    expect(report.findings.some((f) => f.rule === "cors.wildcard")).toBe(false);
    expect(report.blocked).toBe(true);
    const short = { "server/a.js": 'import express from "express";\n// codaq-ignore cors.wildcard: ok\napp.use(cors());\napp.listen(1)' };
    const unjustified = applySuppressions(codaqChecks(short), short);
    expect(unjustified.suppressed[0]?.accepted).toBe(false);
  });
  it("a justified comment above a multi-line statement covers it, but not the next statement", () => {
    const sql = (between: string[]) => ({
      "server/routes.js": [
        'import express from "express";',
        "const sets = cols.map((c, i) => `${c} = $${i + 2}`).join(\", \");",
        "// codaq-ignore sqli.interpolated-query: cols comes from a hardcoded column whitelist, never user input",
        ...between,
        "  `UPDATE staff SET ${sets} WHERE id = $1 RETURNING *`,",
        "  params,",
        ");",
      ].join("\n"),
    });
    const covered = sql(["const updated = await query("]);
    const r1 = applySuppressions(codaqChecks(covered), covered);
    expect(r1.findings.some((f) => f.rule === "sqli.interpolated-query")).toBe(false);
    expect(r1.suppressed[0]?.accepted).toBe(true);
    const other = sql(["const x = 1;", "const updated = await query("]);
    expect(applySuppressions(codaqChecks(other), other).findings.some((f) => f.rule === "sqli.interpolated-query")).toBe(true);
  });
  it("fingerprints survive line moves; secrets are masked", () => {
    const a = fingerprintOf({ tool: "codaq", rule: "x", file: "a.js", snippet: "  db.query(`SELECT ${req.query.q}`)" });
    const b = fingerprintOf({ tool: "codaq", rule: "x", file: "a.js", snippet: "db.query(`SELECT ${req.query.q}`)" });
    expect(a).toBe(b);
    expect(maskSecrets('const k = "AKIAQ3EGVP4XCAAB7Z2K"; const s = "sk_live_abcdef123456"')).not.toMatch(/AKIAQ3EGVP4XCAAB7Z2K|abcdef123456/);
  });
});
