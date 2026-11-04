/**
 * "Check project": a paid scan a customer runs on demand. It builds the app, opens it in a real
 * browser, and runs the full security gate (Codaq checks, Gitleaks, Opengrep, OSV, Trivy and Amazon
 * Inspector). Every problem gets a severity, a plain explanation and a suggested fix, and can be
 * sent to the agent.
 *
 * Price: what the scan really cost on AWS (measured Lambda time + Inspector calls) × the
 * diagnostics markup staff set in the Console (default 3×). Charged to the same balance as its own
 * ledger line (DIAGNOSTIC), outside the customer's monthly AI spending limit.
 */
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { buildApp } from "@codaq/core/preview";
import { multiplierOf, rateForPlan } from "@codaq/core";
import type { BrowserReport } from "../agent/browser-check.js";
import { ddb, newId, nowIso, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import { HttpError, type AuthedEvent } from "../lib/http.js";
import { chargeUsage, getProfile } from "../lib/ledger.js";
import { platformConfig } from "../lib/platform-config.js";
import { getFiles } from "../lib/projects.js";
import { hit, HOUR, MINUTE } from "../lib/rate.js";
import { projectAccess, projectWith } from "../lib/workspaces.js";
import { billedInspector, securityGate } from "../security/gate.js";

const lambda = new LambdaClient({});

/** AWS Lambda arm64, us-east-1, per GB-second. */
const LAMBDA_GB_SECOND_USD = 0.0000133334;
/** Inspector SBOM scan, per call (closest published rate; checked against the bill). */
const INSPECTOR_SCAN_USD = 0.03;
/** Memory of the functions a scan uses (GB). */
const MEM = { self: 1.024, scanner: 3.008, scannerIac: 2.048, browser: 2.048 } as const;
/** The most one scan can cost a customer; refused below this balance. */
export const DIAGNOSE_MAX_CHARGE_MICRO = 500_000;

export type IssueSeverity = "critical" | "high" | "medium" | "low";
export interface DiagnosticIssue {
  severity: IssueSeverity;
  category: "build" | "runtime" | "layout" | "security" | "dependency" | "scan";
  title: string;
  explanation: string;
  fix: string;
  file?: string;
  line?: number;
}

const ORDER: Record<IssueSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

async function browserCheck(files: Record<string, string>): Promise<{ report: BrowserReport | null; ms: number; note?: string }> {
  if (!env.browserCheckFunctionOrNull) return { report: null, ms: 0, note: "browser check not configured" };
  const t = Date.now();
  try {
    const res = await lambda.send(new InvokeCommand({ FunctionName: env.browserCheckFunctionOrNull, Payload: Buffer.from(JSON.stringify({ files, audit: true })) }));
    const ms = Date.now() - t;
    if (res.FunctionError) return { report: null, ms, note: "the browser check failed to run" };
    return { report: JSON.parse(Buffer.from(res.Payload ?? []).toString()) as BrowserReport, ms };
  } catch (e) {
    return { report: null, ms: Date.now() - t, note: (e as Error).message.slice(0, 120) };
  }
}

/** POST /projects/{projectId}/diagnose */
export async function diagnose(me: { sub: string }, event: AuthedEvent) {
  const projectId = event.pathParameters?.projectId ?? "";
  const access = await projectWith(me.sub, projectId, "edit");
  if ((await hit("DIAGNOSE", me.sub, HOUR)) > 20) throw new HttpError(429, "RATE_LIMITED", "You've run a lot of checks this hour. Please try again later.");
  // The balance check below isn't a hold, so checks started together could each pass it: at most
  // two a minute keeps that to a couple of checks' worth of credit.
  if ((await hit("DIAGNOSE_MIN", me.sub, MINUTE)) > 2) throw new HttpError(429, "RATE_LIMITED", "A check is already running. Wait for it to finish.");
  const [profile, config] = await Promise.all([getProfile(me.sub), platformConfig()]);
  if (!profile) throw new HttpError(404, "NOT_FOUND");
  if (profile.balanceMicro < DIAGNOSE_MAX_CHARGE_MICRO) throw new HttpError(402, "INSUFFICIENT_BALANCE", `A project check costs up to $${(DIAGNOSE_MAX_CHARGE_MICRO / 1e6).toFixed(2)}. Add credit to run one.`);

  const started = Date.now();
  const files = await getFiles(access.ownerSub, projectId);
  if (!Object.keys(files).length) throw new HttpError(400, "EMPTY_PROJECT", "This project has no files to check yet.");
  const issues: DiagnosticIssue[] = [];
  const notes: string[] = [];

  // 1. Build (the same build the preview and publishing use).
  const build = buildApp(files, "preview");
  for (const e of build.errors.slice(0, 15)) issues.push({ severity: "high", category: "build", title: "The app doesn't build", explanation: e.message, fix: "Fix this error so the app can build and be published.", file: e.file });
  const isWeb = Boolean(build.entry);

  // 2. Real browser (web apps that build) and 3. the security gate, in parallel.
  const insp = billedInspector();
  const gateStarted = Date.now();
  const [browser, gate] = await Promise.all([
    isWeb && build.errors.length === 0 ? browserCheck(files) : Promise.resolve({ report: null, ms: 0, note: isWeb ? "skipped because the app doesn't build" : "not a web app" }),
    securityGate(files, "deploy", { inspector: insp.inspect }).catch((e) => {
      console.warn("diagnose: security scan failed", (e as Error).message);
      notes.push("Part of the security scan didn't finish. Run the check again in a few minutes.");
      return null;
    }),
  ]);
  const gateMs = Date.now() - gateStarted;
  if (browser.note) notes.push(`Browser check: ${browser.note}.`);
  const b = browser.report;
  if (b) {
    if (!b.rendered) issues.push({ severity: "critical", category: "runtime", title: "The page is blank", explanation: "The app loads but shows nothing in the browser.", fix: "Check the error below (if any) and make sure the main component renders." });
    for (const e of b.pageErrors.slice(0, 5)) issues.push({ severity: "high", category: "runtime", title: "Error when the page loads", explanation: e.split("\n")[0]!.slice(0, 300), fix: "Fix the code that throws this error." });
    for (const e of b.consoleErrors.slice(0, 5)) issues.push({ severity: "medium", category: "runtime", title: "Console error", explanation: e.slice(0, 300), fix: "Find where this error comes from and handle it." });
    for (const u of b.brokenImages.slice(0, 5)) issues.push({ severity: "low", category: "layout", title: "Image doesn't load", explanation: u.slice(0, 200), fix: "Replace the image address with one that works." });
    if (b.horizontalOverflowPx > 2) issues.push({ severity: "low", category: "layout", title: "Page is wider than the screen", explanation: `Content overflows sideways by ${b.horizontalOverflowPx}px.`, fix: "Make the wide element responsive (max-width: 100%, wrapping)." });
  }
  if (gate) {
    for (const f of gate.findings.slice(0, 60)) issues.push({ severity: f.severity, category: f.category === "dependency" ? "dependency" : "security", title: f.title, explanation: f.explanation, fix: f.fix, file: f.file, line: f.line });
    // Which scanner had trouble is internal; customers only learn that a part didn't complete.
    const incomplete = gate.tools.filter((t) => !t.ok && t.note);
    for (const t of incomplete) console.warn("diagnose: scanner incomplete", { tool: t.tool, note: t.note });
    if (incomplete.length) notes.push("Part of the security scan didn't finish. Everything else was checked; run it again later for a complete scan.");
  }
  issues.sort((x, y) => ORDER[x.severity] - ORDER[y.severity]);

  // Real cost of this scan, then the price.
  const totalSec = (Date.now() - started) / 1000;
  const iac = gate?.tools.some((t) => t.tool === "trivy" && t.findings >= 0 && !/no Dockerfile/.test(t.note ?? "")) ?? false;
  const rawUsd =
    MEM.self * totalSec * LAMBDA_GB_SECOND_USD +
    (gate ? MEM.scanner * (gateMs / 1000) * LAMBDA_GB_SECOND_USD : 0) +
    (iac ? MEM.scannerIac * (gateMs / 1000) * LAMBDA_GB_SECOND_USD : 0) +
    MEM.browser * (browser.ms / 1000) * LAMBDA_GB_SECOND_USD +
    insp.billed() * INSPECTOR_SCAN_USD;
  const rawMicro = Math.max(1, Math.ceil(rawUsd * 1e6));
  // Never below the plan's own rate (Pay as you go 4×) or the margin floor.
  const markup = Math.max(config.diagnosticsMarkupX, multiplierOf(rateForPlan(config, profile.plan)));
  if (rawMicro * markup > DIAGNOSE_MAX_CHARGE_MICRO) console.warn("diagnose: price capped below the markup", { rawMicro, markup });
  const chargeMicro = Math.min(DIAGNOSE_MAX_CHARGE_MICRO, Math.max(rawMicro, Math.ceil(rawMicro * markup)));
  const id = newId();
  const charged = await chargeUsage({ sub: me.sub, kind: "DIAGNOSTIC", chargeMicro, rawMicro, idempotencyKey: `diag:${id}`, details: { projectId, note: "Project check" } });

  const counts = { critical: 0, high: 0, medium: 0, low: 0 } as Record<IssueSeverity, number>;
  for (const i of issues) counts[i.severity]++;
  const summary =
    issues.length === 0
      ? "No problems found."
      : `${issues.length} problem${issues.length === 1 ? "" : "s"} found${counts.critical + counts.high ? `, ${counts.critical + counts.high} serious` : ""}.`;
  const report = {
    id,
    projectId,
    createdAt: nowIso(),
    summary,
    counts,
    issues,
    notes,
    checks: { build: build.errors.length === 0 ? "passed" : "failed", browser: b ? (b.rendered && !b.pageErrors.length ? "passed" : "failed") : "not run", security: gate ? (gate.blocked ? "failed" : "passed") : "not run" },
    price: { chargedMicro: charged.charged, rawMicro, markupX: markup, breakdown: { seconds: Math.round(totalSec * 10) / 10, inspectorScans: insp.billed() } },
    by: me.sub,
  };
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { PK: `PROJECT#${projectId}`, SK: `DIAG#${report.createdAt}#${id}`, type: "DIAGNOSTIC", ...report, ttl: ttlIn(180 * 86400) } }));
  return forCustomer(report);
}

/** What the customer sees: their price only. Real cost, markup and which services ran stay internal. */
function forCustomer<T extends { price?: { chargedMicro?: number } }>(r: T): Omit<T, "price"> & { price: { chargedMicro: number } } {
  return { ...r, price: { chargedMicro: Number(r.price?.chargedMicro ?? 0) } };
}

/** GET /projects/{projectId}/diagnostics: the latest checks, newest first. */
export async function listDiagnostics(me: { sub: string }, projectId: string) {
  await projectAccess(me.sub, projectId);
  const r = await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :d)", ExpressionAttributeValues: { ":p": `PROJECT#${projectId}`, ":d": "DIAG#" }, ScanIndexForward: false, Limit: 10 }));
  return { reports: (r.Items ?? []).map(({ PK: _p, SK: _s, ttl: _t, type: _ty, by: _b, ...rest }) => forCustomer(rest as { price?: { chargedMicro?: number } })), maxChargeMicro: DIAGNOSE_MAX_CHARGE_MICRO };
}
