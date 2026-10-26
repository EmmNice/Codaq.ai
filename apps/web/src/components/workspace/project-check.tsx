"use client";

import { useEffect, useState } from "react";
import { CircleCheck, Loader2, ShieldAlert, Stethoscope, Wrench, X } from "lucide-react";
import { formatUsd } from "@codaq/core";
import { cn } from "@codaq/ui";
import { api, ApiError } from "@/lib/api";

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
export interface DiagnosticReport {
  id: string;
  createdAt: string;
  summary: string;
  counts: Record<IssueSeverity, number>;
  issues: DiagnosticIssue[];
  notes: string[];
  checks: { build: string; browser: string; security: string };
  price: { chargedMicro: number; rawMicro: number; markupX: number };
}

const SEV: Record<IssueSeverity, string> = { critical: "text-danger", high: "text-danger", medium: "text-warning", low: "text-slate" };

/**
 * "Check project": a paid scan (build, real browser, full security gate) with severities and
 * suggested fixes. "Fix with Codaq" sends the problems to the agent: Critical/High security
 * problems go to the free security fix, everything else to a normal task.
 */
export function ProjectCheck({ projectId, onClose, onFix }: { projectId: string; onClose: () => void; onFix: (problems: string[], securityOnly: boolean) => void }) {
  const [report, setReport] = useState<DiagnosticReport | null>(null);
  const [maxCharge, setMaxCharge] = useState(500_000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());

  useEffect(() => {
    api<{ reports: DiagnosticReport[]; maxChargeMicro: number }>(`/projects/${projectId}/diagnostics`)
      .then((r) => {
        setMaxCharge(r.maxChargeMicro);
        if (r.reports[0]) {
          setReport(r.reports[0]);
          setSelected(new Set(r.reports[0].issues.map((_, i) => i).filter((i) => ["critical", "high"].includes(r.reports[0]!.issues[i]!.severity))));
        }
      })
      .catch(() => undefined);
  }, [projectId]);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ report: DiagnosticReport }>(`/projects/${projectId}/diagnose`, { method: "POST", body: {} });
      setReport(r.report);
      setSelected(new Set(r.report.issues.map((_, i) => i).filter((i) => ["critical", "high"].includes(r.report.issues[i]!.severity))));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The check couldn't run. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const chosen = report ? report.issues.filter((_, i) => selected.has(i)) : [];
  const securityOnly = chosen.length > 0 && chosen.every((i) => (i.category === "security" || i.category === "dependency") && (i.severity === "critical" || i.severity === "high"));
  const send = () => onFix(chosen.map((i) => `[${i.severity}] ${i.title}${i.file ? ` (${i.file}${i.line ? `:${i.line}` : ""})` : ""}: ${i.explanation} Suggested fix: ${i.fix}`), securityOnly);

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Check project">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <aside className="absolute inset-y-0 right-0 flex w-full max-w-lg flex-col border-l border-line-soft bg-charcoal shadow-2xl">
        <div className="flex items-center justify-between border-b border-line-soft px-5 py-4">
          <h2 className="flex items-center gap-2 font-semibold text-white">
            <Stethoscope className="size-4 text-pink" /> Check project
          </h2>
          <button type="button" onClick={onClose} className="btn-ghost p-1.5" aria-label="Close">
            <X className="size-4" />
          </button>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <p className="text-sm text-slate-2">
            Builds your app, opens it in a real browser and runs a full security scan (leaked keys, unsafe code, vulnerable packages). Each problem comes with a suggested fix you can send to Codaq.
          </p>
          <p className="text-xs text-slate">
            Price: what the scan costs Codaq on AWS × 3, usually a few cents and never more than {formatUsd(maxCharge, { precision: 2 })}. It&apos;s taken from your balance as its own line and doesn&apos;t count toward your spending limit.
          </p>
          <button type="button" onClick={() => void run()} disabled={busy} className="btn-primary w-full py-2.5">
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Stethoscope className="size-4" />}
            {busy ? "Checking… (up to 30 seconds)" : report ? "Check again" : "Check my project"}
          </button>
          {error && <p className="text-sm text-danger">{error}</p>}

          {report && (
            <section className="space-y-3">
              <div className="rounded-xl border border-line-soft bg-obsidian/60 p-4">
                <p className={cn("flex items-center gap-2 text-sm font-medium", report.issues.length ? (report.counts.critical + report.counts.high ? "text-danger" : "text-warning") : "text-success")}>
                  {report.issues.length ? <ShieldAlert className="size-4" /> : <CircleCheck className="size-4" />} {report.summary}
                </p>
                <p className="mt-1 text-xs text-slate">
                  Build {report.checks.build} · Browser {report.checks.browser} · Security {report.checks.security} · {new Date(report.createdAt).toLocaleString()} · cost {formatUsd(report.price.chargedMicro, { precision: 4 })}
                </p>
                <div className="mt-2 flex gap-3 text-xs">
                  {(["critical", "high", "medium", "low"] as const).map((s) => (
                    <span key={s} className={SEV[s]}>
                      {report.counts[s]} {s}
                    </span>
                  ))}
                </div>
              </div>
              <ul className="space-y-2">
                {report.issues.map((i, n) => (
                  <li key={n} className="rounded-lg border border-line-soft p-3">
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={selected.has(n)}
                        onChange={(e) => {
                          const next = new Set(selected);
                          if (e.target.checked) next.add(n);
                          else next.delete(n);
                          setSelected(next);
                        }}
                      />
                      <span className="min-w-0 text-sm">
                        <span className={cn("mr-1.5 text-xs font-semibold uppercase", SEV[i.severity])}>{i.severity}</span>
                        <span className="text-white">{i.title}</span>
                        {i.file && (
                          <span className="block font-mono text-[11px] text-slate">
                            {i.file}
                            {i.line ? `:${i.line}` : ""}
                          </span>
                        )}
                        <span className="mt-1 block text-xs text-slate-2">{i.explanation}</span>
                        <span className="mt-1 block text-xs text-slate-2">
                          <span className="text-slate">Fix: </span>
                          {i.fix}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              {report.notes.length > 0 && <p className="text-[11px] text-slate">Not fully checked: {report.notes.join(" ")}</p>}
            </section>
          )}
        </div>
        {report && report.issues.length > 0 && (
          <div className="border-t border-line-soft p-4">
            <button type="button" onClick={send} disabled={chosen.length === 0} className="btn-primary w-full py-2.5">
              <Wrench className="size-4" /> Fix {chosen.length} with Codaq{securityOnly ? " (free)" : ""}
            </button>
            <p className="mt-1.5 text-center text-[11px] text-slate">
              {securityOnly ? "Serious security problems are fixed for free." : "Codaq fixes them as a normal task, using your AI credit."}
            </p>
          </div>
        )}
      </aside>
    </div>
  );
}
