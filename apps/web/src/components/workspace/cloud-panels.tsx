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
  apex: boolean;
}

/** Custom domain for the published app: connect, the one DNS record to add, live status. */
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
              <p className="mb-2 text-slate">Add this record where you bought the domain (DNS settings):</p>
              {[
                ["Type", d.dns.type],
                ["Name / Host", d.dns.name],
                ["Value / Target", d.dns.value],
              ].map(([k, v]) => (
                <div key={k} className="flex items-center justify-between gap-2 py-1">
                  <span className="text-slate">{k}</span>
                  <button type="button" onClick={() => copy(v!)} className="flex min-w-0 items-center gap-1 font-mono text-white hover:text-pink">
                    <span className="truncate">{v}</span> {copied === v ? <Check className="size-3 shrink-0" /> : <Copy className="size-3 shrink-0" />}
                  </button>
                </div>
              ))}
              {d.apex && (
                <p className="mt-2 text-[11px] leading-relaxed text-warning">
                  {d.domain} is a root domain. Many providers don&apos;t allow a CNAME there: use www.{d.domain} instead, or a provider with ALIAS/ANAME records (Cloudflare, Route 53).
                </p>
              )}
              <p className="mt-2 text-[11px] text-slate">On Cloudflare, set the record to &ldquo;DNS only&rdquo; (grey cloud).</p>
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
