"use client";

import { can } from "@codaq/core";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Check, Copy, ExternalLink, Globe, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { formatUsd } from "@codaq/core";
import { Alert, cn } from "@codaq/ui";
import { api } from "@/lib/api";
import type { Generation, Project } from "@/lib/api";
import { confirmDialog } from "@/components/app/confirm";

interface Analytics {
  published: boolean;
  days: { day: string; views: number; errors: number }[];
  totals: { views7: number; views30: number; errors7: number };
  recentErrors: { at: string; message: string; path: string; count: number }[];
  /** Present when the stage offers the Monitoring Agent. */
  monitoring?: MonitoringInfo;
}

interface MonitoringSettings {
  enabled: boolean;
  autoPublish: boolean;
  dailyBudgetUsd: number;
  maxFixesPerDay: number;
}

interface MonitoringInfo {
  available: boolean;
  planOk: boolean;
  priceMultiplier: number;
  settings: MonitoringSettings;
  today: { fixes: number; chargedMicro: number };
  incidents: { incidentId: string; message: string; path: string; status: string; summary?: string; chargedMicro?: number; createdAt: string; publishedVersion?: number }[];
}

const INCIDENT_LABEL: Record<string, string> = {
  investigating: "Investigating",
  fixed: "Fix ready to publish",
  published: "Fixed and published",
  held: "Fix didn't pass its checks",
  no_change: "No code change needed",
  failed: "Couldn't fix",
  skipped: "Not investigated",
};

/**
 * Monitoring Agent: when the published app hits an error, Codaq investigates, tests a fix and
 * emails a summary. Auto-publish puts a fix that passed every check live straight away.
 */
function MonitoringAgentCard({ project, info, onChange }: { project: Project; info: MonitoringInfo; onChange: (m: MonitoringInfo) => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canEdit = can(project.role ?? "owner", "settings");
  const s = info.settings;
  const save = async (patch: Partial<MonitoringSettings>) => {
    setSaving(true);
    setError(null);
    try {
      const r = await api<{ monitoring: MonitoringSettings }>(`/projects/${project.projectId}/settings`, { method: "PUT", body: { monitoring: { ...s, ...patch } } });
      onChange({ ...info, settings: r.monitoring });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  if (!info.available) return null;
  return (
    <div className="space-y-3 rounded-xl border border-line-soft bg-obsidian p-4" data-testid="monitoring-agent">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-white">Monitoring Agent</p>
          <p className="mt-0.5 text-xs text-slate">When visitors hit an error, Codaq finds the cause, tests a fix and emails you what happened.</p>
        </div>
        {saving && <Loader2 className="size-4 animate-spin text-slate" />}
      </div>
      {error && <Alert>{error}</Alert>}
      {!info.planOk ? (
        <p className="text-xs text-slate">
          Available on paid plans. <Link href="/pricing" className="text-pink hover:underline">See plans</Link>
        </p>
      ) : (
        <>
          <label className="flex items-center gap-2 text-sm text-white">
            <input type="checkbox" checked={s.enabled} disabled={!canEdit || saving} onChange={(e) => void save({ enabled: e.target.checked })} />
            Fix errors before users report them
          </label>
          <label className="flex items-start gap-2 text-sm text-white">
            <input type="checkbox" className="mt-1" checked={s.autoPublish} disabled={!canEdit || saving || !s.enabled} onChange={(e) => void save({ autoPublish: e.target.checked })} />
            <span>
              Publish fixes automatically
              <span className="block text-xs text-slate">Only fixes that pass every check. Off: you get an email and publish the fix yourself.</span>
            </span>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-xs text-slate">
              Daily budget (USD)
              <input type="number" min={1} max={100} defaultValue={s.dailyBudgetUsd} disabled={!canEdit || saving || !s.enabled} onBlur={(e) => Number(e.target.value) !== s.dailyBudgetUsd && void save({ dailyBudgetUsd: Number(e.target.value) })} className="mt-1 w-full rounded-lg border border-line bg-charcoal px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-pink/60 disabled:opacity-50" />
            </label>
            <label className="block text-xs text-slate">
              Fixes per day
              <input type="number" min={1} max={20} defaultValue={s.maxFixesPerDay} disabled={!canEdit || saving || !s.enabled} onBlur={(e) => Number(e.target.value) !== s.maxFixesPerDay && void save({ maxFixesPerDay: Math.round(Number(e.target.value)) })} className="mt-1 w-full rounded-lg border border-line bg-charcoal px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-pink/60 disabled:opacity-50" />
            </label>
          </div>
          <p className="text-[11px] text-slate">
            Charged at {info.priceMultiplier}× the normal rate for this work. Today: {info.today.fixes} of {s.maxFixesPerDay} fixes, {formatUsd(info.today.chargedMicro)} of ${s.dailyBudgetUsd}.
          </p>
        </>
      )}
      {info.incidents.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-medium tracking-wide text-slate uppercase">Recent fixes</p>
          {info.incidents.map((i) => (
            <div key={i.incidentId} className="rounded-lg border border-line-soft px-3 py-2 text-xs">
              <p className="flex items-center justify-between gap-2">
                <span className={cn("font-medium", i.status === "published" || i.status === "fixed" ? "text-success" : i.status === "investigating" || i.status === "no_change" ? "text-white" : "text-warning")}>{INCIDENT_LABEL[i.status] ?? i.status}</span>
                <span className="text-[11px] text-slate">{new Date(i.createdAt).toLocaleString()}</span>
              </p>
              <p className="mt-1 break-words text-white/85">{i.message}</p>
              {i.summary && <p className="mt-1 break-words whitespace-pre-line text-slate">{i.summary.slice(0, 400)}</p>}
              {i.chargedMicro ? <p className="mt-1 text-[11px] text-slate">Cost {formatUsd(i.chargedMicro)}</p> : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Visitors and errors of the published app (from the beacon in published pages), plus project stats. */
export function MonitoringPanel({ project, generations }: { project: Project; generations: Generation[] }) {
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const fetchData = useCallback(
    () => api<Analytics>(`/projects/${project.projectId}/analytics`).then(setData, (e) => setError((e as Error).message)),
    [project.projectId],
  );
  useEffect(() => {
    void fetchData();
  }, [fetchData]);
  const load = () => {
    setLoading(true);
    void fetchData().finally(() => setLoading(false));
  };
  const spent = generations.reduce((s, g) => s + g.chargedMicro, 0);
  const max = Math.max(1, ...(data?.days.map((d) => d.views) ?? [1]));

  return (
    <div className="space-y-4">
      {error && <Alert>{error}</Alert>}
      {!project.publishedUrl ? (
        <p className="rounded-xl border border-dashed border-line px-4 py-3 text-sm text-slate">Publish the app to see its visitors and errors here.</p>
      ) : !data ? (
        <div className="flex justify-center py-8">
          <Loader2 className="size-5 animate-spin text-slate" />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2">
            {[
              ["Visits, 7 days", data.totals.views7],
              ["Visits, 30 days", data.totals.views30],
              ["Errors, 7 days", data.totals.errors7],
            ].map(([k, v]) => (
              <div key={k as string} className="rounded-xl border border-line-soft bg-obsidian px-3 py-3">
                <p className="text-[11px] text-slate">{k}</p>
                <p className={cn("mt-1 font-mono text-lg", k === "Errors, 7 days" && Number(v) > 0 ? "text-warning" : "text-white")}>{Number(v).toLocaleString()}</p>
              </div>
            ))}
          </div>
          <div className="rounded-xl border border-line-soft bg-obsidian p-3">
            <div className="flex items-center justify-between">
              <p className="text-xs text-slate">Visits per day (30 days)</p>
              <button type="button" onClick={load} className="btn-ghost p-1" aria-label="Refresh">
                <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
              </button>
            </div>
            <div className="mt-3 flex h-20 items-end gap-[2px]" role="img" aria-label="Visits per day chart">
              {data.days.map((d) => (
                <div key={d.day} title={`${d.day}: ${d.views} visits${d.errors ? `, ${d.errors} errors` : ""}`} className="flex-1 rounded-t-sm bg-pink/70" style={{ height: `${Math.max(2, (d.views / max) * 100)}%`, opacity: d.views ? 1 : 0.25 }} />
              ))}
            </div>
          </div>
          {data.monitoring && <MonitoringAgentCard project={project} info={data.monitoring} onChange={(m) => setData({ ...data, monitoring: m })} />}
          {data.recentErrors.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium tracking-wide text-slate uppercase">Errors visitors hit</p>
              {data.recentErrors.map((e) => (
                <div key={e.message} className="rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 text-xs">
                  <p className="flex items-start gap-1.5 text-white">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
                    <span className="break-words">{e.message}</span>
                  </p>
                  <p className="mt-1 text-[11px] text-slate">
                    {e.count}× · last {new Date(e.at).toLocaleString()} · {e.path}
                  </p>
                </div>
              ))}
            </div>
          )}
          <p className="text-[11px] text-slate">Counted anonymously in visitors&apos; browsers: no cookies, no personal data.</p>
        </>
      )}
      <div className="space-y-2">
        {[
          ["Version", `v${project.version}`],
          ["Files", String(project.fileCount)],
          ["AI tasks", String(generations.length)],
          ["AI credit used", formatUsd(spent, { precision: 4 })],
        ].map(([k, v]) => (
          <div key={k} className="flex items-center justify-between rounded-xl border border-line-soft bg-obsidian px-4 py-2.5 text-sm">
            <span className="text-slate">{k}</span>
            <span className="font-mono text-white">{v}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

interface DomainState {
  domain: string;
  status: "dns_needed" | "certificate_pending" | "active" | "failed" | "removing";
  message: string;
  dns: { type: "CNAME"; name: string; value: string };
  verify?: { type: "TXT"; name: string; value: string };
  apex: boolean;
}

/** Custom domain for the published app: connect, the DNS records to add, live status. */
export function DomainsPanel({ project }: { project: Project }) {
  const [info, setInfo] = useState<{ available: boolean; planOk: boolean; domain: DomainState | null } | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const owner = can(project.role ?? "owner", "publish");

  const load = useCallback(() => api<NonNullable<typeof info>>(`/projects/${project.projectId}/domain`).then(setInfo, (e) => setError((e as Error).message)), [project.projectId]);
  useEffect(() => {
    void load();
  }, [load]);
  // While waiting for DNS or the certificate, check again every 20 seconds.
  useEffect(() => {
    const s = info?.domain?.status;
    if (s !== "dns_needed" && s !== "certificate_pending" && s !== "removing") return;
    const t = setInterval(() => void load(), 20_000);
    return () => clearInterval(t);
  }, [info?.domain?.status, load]);

  const act = async (body: Record<string, string>) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ domain: DomainState | null }>(`/projects/${project.projectId}/domain`, { method: "POST", body });
      setInfo((i) => (i ? { ...i, domain: r.domain } : i));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const copy = async (v: string) => {
    await navigator.clipboard.writeText(v);
    setCopied(v);
    setTimeout(() => setCopied(null), 1500);
  };

  if (!info && !error)
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="size-5 animate-spin text-slate" />
      </div>
    );
  const d = info?.domain;
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate">Put your app on your own address, like app.yourbusiness.com, with a free SSL certificate that renews itself.</p>
      {error && <Alert>{error}</Alert>}
      {info && !info.available && <Alert>Custom domains aren&apos;t available right now.</Alert>}

      {d ? (
        <div className={cn("space-y-3 rounded-xl border p-4", d.status === "active" ? "border-success/30 bg-success/5" : d.status === "failed" ? "border-danger/30 bg-danger/5" : "border-line-soft bg-obsidian")}>
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-2 font-mono text-sm break-all text-white">
              <Globe className="size-4 shrink-0 text-pink" /> {d.domain}
            </p>
            <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px]", d.status === "active" ? "bg-success/15 text-success" : d.status === "failed" ? "bg-danger/15 text-danger" : "bg-warning/15 text-warning")}>
              {{ active: "Live", dns_needed: "Waiting for DNS", certificate_pending: "Issuing SSL", failed: "Failed", removing: "Removing" }[d.status]}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-slate-2">{d.message}</p>
          {d.status !== "active" && d.status !== "removing" && (
            <div className="rounded-lg border border-line bg-charcoal p-3 text-xs">
              <p className="mb-2 text-slate">{d.verify ? "Add these two records" : "Add this record"} where you bought the domain (DNS settings):</p>
              {[d.dns, ...(d.verify ? [d.verify] : [])].map((record) => (
                <div key={record.type} className="border-line-soft py-1 [&+&]:mt-2 [&+&]:border-t [&+&]:pt-3">
                  {[
                    ["Type", record.type],
                    ["Name / Host", record.name],
                    ["Value / Target", record.value],
                  ].map(([k, v]) => (
                    <div key={k} className="flex items-center justify-between gap-2 py-1">
                      <span className="text-slate">{k}</span>
                      <button type="button" onClick={() => copy(v!)} className="flex min-w-0 items-center gap-1 font-mono text-white hover:text-pink">
                        <span className="truncate">{v}</span> {copied === v ? <Check className="size-3 shrink-0" /> : <Copy className="size-3 shrink-0" />}
                      </button>
                    </div>
                  ))}
                </div>
              ))}
              {d.apex && (
                <p className="mt-2 text-[11px] leading-relaxed text-warning">
                  {d.domain} is a root domain. Many providers don&apos;t allow a CNAME there: use www.{d.domain} instead, or a provider with ALIAS/ANAME records (Cloudflare, Route 53).
                </p>
              )}
              <p className="mt-2 text-[11px] text-slate">On Cloudflare, set the CNAME record to &ldquo;DNS only&rdquo; (grey cloud).</p>
            </div>
          )}
          <div className="flex gap-2">
            {d.status === "active" && (
              <a href={`https://${d.domain}`} target="_blank" rel="noreferrer" className="btn-outline flex-1 px-3 py-1.5 text-xs">
                Open <ExternalLink className="size-3.5" />
              </a>
            )}
            {d.status !== "active" && (
              <button type="button" onClick={() => void load()} className="btn-outline flex-1 px-3 py-1.5 text-xs">
                <RefreshCw className="size-3.5" /> Check now
              </button>
            )}
            {owner && d.status !== "removing" && (
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  if (await confirmDialog({ title: `Disconnect ${d.domain}?`, body: "The app stays live at its Codaq address.", confirmLabel: "Disconnect", danger: true })) void act({ action: "remove" });
                }}
                className="btn-outline px-3 py-1.5 text-xs"
              >
                <Trash2 className="size-3.5" /> Disconnect
              </button>
            )}
          </div>
        </div>
      ) : !project.publishedUrl ? (
        <p className="rounded-xl border border-dashed border-line px-4 py-3 text-sm text-slate">Publish the app first, then connect your domain.</p>
      ) : info && !info.planOk ? (
        <div className="rounded-xl border border-line-soft bg-obsidian p-4 text-sm text-slate">
          Custom domains are included in paid plans.{" "}
          <Link href="/billing" className="text-pink hover:underline">
            See plans
          </Link>
        </div>
      ) : owner ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (input.trim()) void act({ action: "connect", domain: input.trim() });
          }}
        >
          <label className="block text-xs text-slate-2" htmlFor="custom-domain">
            Your domain
          </label>
          <input
            id="custom-domain"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="app.yourbusiness.com"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="block w-full rounded-lg border border-line bg-obsidian px-3 py-2 font-mono text-sm text-white outline-none focus:border-pink/60"
          />
          <button type="submit" disabled={busy || !input.trim() || !info?.available} className="btn-primary w-full py-2.5">
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Globe className="size-4" />} Connect domain
          </button>
        </form>
      ) : (
        <p className="text-sm text-slate">Only the project owner can connect a domain.</p>
      )}
    </div>
  );
}
