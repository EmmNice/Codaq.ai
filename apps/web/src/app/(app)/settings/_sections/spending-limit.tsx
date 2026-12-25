"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { formatUsd } from "@codaq/core";
import { cn, Input } from "@codaq/ui";
import { api } from "@/lib/api";
import { Panel } from "./ui";

interface SpendingStatus {
  enabled: boolean;
  capMicro: number | null;
  usedMicro: number;
  remainingMicro: number | null;
  paused: boolean;
  warnAtPct: number[];
  maxConcurrent: number | null;
  planMaxConcurrent: number;
  resetsAt: string;
  options: { presetsUsd: number[]; minUsd: number; maxUsd: number; allowCustom: boolean; maxWarnings: number };
}

/** The customer's own monthly AI spending limit: usage, what's left, warnings, tasks at once. */
export function SpendingLimitSection() {
  const [st, setSt] = useState<SpendingStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<string>("none"); // "none" | preset | "custom"
  const [custom, setCustom] = useState("");
  const [warn, setWarn] = useState("");
  const [conc, setConc] = useState<string>("");
  const load = useCallback(async () => {
    const s = await api<SpendingStatus>("/me/spending");
    setSt(s);
    const usd = s.capMicro ? s.capMicro / 1e6 : null;
    setChoice(usd === null ? "none" : s.options.presetsUsd.includes(usd) ? String(usd) : "custom");
    setCustom(usd !== null && !s.options.presetsUsd.includes(usd) ? String(usd) : "");
    setWarn(s.warnAtPct.join(", "));
    setConc(s.maxConcurrent ? String(s.maxConcurrent) : "");
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load().catch((e) => setError((e as Error).message));
  }, [load]);
  if (error && !st) return <Panel title="Spending limit"><p className="text-sm text-danger">{error}</p></Panel>;
  if (!st) return <Panel title="Spending limit"><Loader2 className="size-4 animate-spin text-slate" /></Panel>;
  if (!st.enabled) return null;
  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const capUsd = choice === "none" ? null : choice === "custom" ? Number(custom) : Number(choice);
      const warnAtPct = warn.split(",").map((x) => Math.round(Number(x.trim()))).filter((x) => x >= 1 && x <= 100);
      const s = await api<SpendingStatus>("/me/spending", { method: "PUT", body: { capUsd, warnAtPct, maxConcurrent: conc ? Number(conc) : null } });
      setSt(s);
      setSaved("Saved.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const pct = st.capMicro ? Math.min(100, Math.round((st.usedMicro / st.capMicro) * 100)) : 0;
  return (
    <Panel
      title="Spending limit"
      description="Set the most you want to spend on AI building each month. When it's reached, new AI tasks pause until you raise it or the month resets. Free security fixes don't count."
      footer={
        <button type="button" className="btn-primary px-4 py-2 text-sm" disabled={busy} onClick={() => void save()}>
          {busy && <Loader2 className="size-4 animate-spin" />} Save limit
        </button>
      }
    >
      <div className="rounded-lg border border-line-soft bg-obsidian/60 p-3">
        <div className="flex items-baseline justify-between text-sm">
          <span className="text-slate-2">Used this month</span>
          <span className="font-mono text-white">
            {formatUsd(st.usedMicro)}
            {st.capMicro ? ` of ${formatUsd(st.capMicro, { precision: 0 })}` : ""}
          </span>
        </div>
        {st.capMicro && (
          <>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/[0.06]">
              <div className={cn("h-full rounded-full", st.paused ? "bg-danger" : pct >= 80 ? "bg-warning" : "bg-pink")} style={{ width: `${pct}%` }} />
            </div>
            <p className={cn("mt-2 text-xs", st.paused ? "text-danger" : "text-slate")}>
              {st.paused ? "Limit reached: new AI tasks are paused. " : `${formatUsd(st.remainingMicro ?? 0)} left. `}
              Resets {new Date(st.resetsAt).toLocaleDateString()}.
            </p>
          </>
        )}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {[["none", "No limit"], ...st.options.presetsUsd.map((p) => [String(p), `$${p}`]), ...(st.options.allowCustom ? [["custom", "Custom"]] : [])].map(([id, label]) => (
          <button key={id} type="button" onClick={() => setChoice(id!)} className={cn("rounded-full border px-3.5 py-1.5 text-sm transition", choice === id ? "border-pink bg-pink/15 text-white" : "border-line text-slate-2 hover:text-white")}>
            {label}
          </button>
        ))}
      </div>
      {choice === "custom" && (
        <div className="mt-3 max-w-xs">
          <Input label={`Amount in USD ($${st.options.minUsd}–$${st.options.maxUsd})`} type="number" min={st.options.minUsd} max={st.options.maxUsd} value={custom} onChange={(e) => setCustom(e.target.value)} />
        </div>
      )}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Input label={`Warn me at (% of the limit, up to ${st.options.maxWarnings})`} className="font-mono" value={warn} onChange={(e) => setWarn(e.target.value)} placeholder="50, 80, 100" />
        <label className="block">
          <span className="text-xs text-slate">Tasks at once (your plan allows {st.planMaxConcurrent})</span>
          <select value={conc} onChange={(e) => setConc(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-charcoal px-3 py-2 text-sm text-white">
            <option value="">Plan maximum</option>
            {Array.from({ length: st.planMaxConcurrent }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </label>
      </div>
      {error && <p className="mt-3 text-sm text-danger">{error}</p>}
      {saved && <p className="mt-3 text-sm text-success">{saved}</p>}
    </Panel>
  );
}
