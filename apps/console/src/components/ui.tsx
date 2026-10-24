"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, RefreshCw, X } from "lucide-react";
import { formatUsd } from "@codaq/core";
import { Alert, cn, Spinner } from "@codaq/ui";

// ───────────────────────── Data loading ─────────────────────────

/** Loads data for a page, with refresh and an optional auto-refresh interval. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], refreshMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const loader = useRef(load);
  // Keep the latest loader without resubscribing effects; a ref must be written after commit, not in render.
  useEffect(() => {
    loader.current = load;
  });

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setData(await loader.current());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Intentional load on mount / deps change (loading starts true, so this doesn't cascade).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    if (!refreshMs) return;
    const t = setInterval(() => void refresh(), refreshMs);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, setData, error, loading, refresh };
}

/** Accumulating pagination: the first page replaces, "Load more" appends. */
export function usePaged<T>(load: (cursor: string | null) => Promise<{ items: T[]; cursor: string | null }>, deps: unknown[]) {
  const [items, setItems] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const loader = useRef(load);
  // Keep the latest loader without resubscribing effects; a ref must be written after commit, not in render.
  useEffect(() => {
    loader.current = load;
  });

  const fetchPage = useCallback(async (from: string | null) => {
    setLoading(true);
    try {
      const r = await loader.current(from);
      setItems((prev) => (from ? [...prev, ...r.items] : r.items));
      setCursor(r.cursor);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Intentional load on mount / deps change (loading starts true, so this doesn't cascade).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchPage(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { items, cursor, error, loading, reload: () => fetchPage(null), more: () => cursor && fetchPage(cursor) };
}

// ───────────────────────── Formatting ─────────────────────────

export const usd = (micro: number | null | undefined, precision = 2) => formatUsd(micro ?? 0, { precision });
export const num = (n: number | null | undefined) => (n ?? 0).toLocaleString("en-US");
export const pct = (n: number | null | undefined) => (n == null ? "—" : `${n}%`);
export const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—");
export const ago = (iso?: string | null) => {
  if (!iso) return "—";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
/** Amount in a currency's minor unit: "$12.00" for USD, "1,234.00 NGN" otherwise. */
export const money = (minor: number | null | undefined, currency = "USD") => {
  const v = ((minor ?? 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency === "USD" ? `$${v}` : `${v} ${currency}`;
};
/** Plain dollars (not micro-USD), e.g. AWS figures: "$1,234.56". */
export const dollars = (n: number | null | undefined, precision = 2) => `$${(n ?? 0).toLocaleString("en-US", { minimumFractionDigits: precision, maximumFractionDigits: precision })}`;
export const day = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" }) : "—");
export const shortId = (id?: string | null) => (id ? `${id.slice(0, 8)}…` : "—");

// ───────────────────────── Layout pieces ─────────────────────────

export function Card({ title, children, className, actions }: { title?: string; children: React.ReactNode; className?: string; actions?: React.ReactNode }) {
  return (
    <section className={cn("min-w-0 rounded-xl border border-line-soft bg-charcoal", className)}>
      {title && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft px-4 py-3">
          <h2 className="text-xs font-semibold tracking-wider text-slate uppercase">{title}</h2>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Metric({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "good" | "warn" | "bad" }) {
  return (
    <Card className="p-4">
      <p className="text-xs text-slate">{label}</p>
      <p className={cn("mt-2 font-mono text-2xl tabular-nums", tone === "bad" ? "text-danger" : tone === "warn" ? "text-warning" : tone === "good" ? "text-success" : "text-white")}>{value}</p>
      {hint && <p className="mt-1 text-[11px] text-slate">{hint}</p>}
    </Card>
  );
}

export function MetricGrid({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">{children}</div>;
}

export function RefreshButton({ onClick, loading }: { onClick: () => void; loading?: boolean }) {
  return (
    <button type="button" className="btn-ghost px-2.5 py-1.5 text-xs" onClick={onClick} disabled={loading}>
      <RefreshCw className={cn("size-3.5", loading && "animate-spin")} /> Refresh
    </button>
  );
}

export function Loading({ show, children }: { show: boolean; children: React.ReactNode }) {
  if (!show) return <>{children}</>;
  return (
    <div className="flex justify-center py-20">
      <Spinner className="size-7" />
    </div>
  );
}

export function ErrorNote({ error }: { error: string | null }) {
  return error ? (
    <div className="mb-4">
      <Alert>{error}</Alert>
    </div>
  ) : null;
}

export function Tabs<T extends string>({ value, options, onChange }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="flex max-w-full overflow-x-auto rounded-lg border border-line-soft bg-obsidian p-0.5 text-xs" role="tablist">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="tab"
          aria-selected={value === o.id}
          onClick={() => onChange(o.id)}
          className={cn("shrink-0 rounded-md px-3 py-1.5 whitespace-nowrap", value === o.id ? "bg-accent/15 text-accent-300" : "text-slate hover:text-white")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Horizontally scrollable table that stays readable on phones. */
export function Table({ head, children, empty, minWidth = 640 }: { head: string[]; children: React.ReactNode; empty?: string | false; minWidth?: number }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left" style={{ minWidth }}>
        <thead>
          <tr className="border-b border-line-soft text-[11px] tracking-wider text-slate uppercase">
            {head.map((h) => (
              <th key={h} className="px-4 py-2.5 font-medium whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line-soft">
          {empty ? (
            <tr>
              <td colSpan={head.length} className="px-4 py-10 text-center text-slate">
                {empty}
              </td>
            </tr>
          ) : (
            children
          )}
        </tbody>
      </table>
    </div>
  );
}

export function Td({ children, className, mono, title }: { children: React.ReactNode; className?: string; mono?: boolean; title?: string }) {
  return (
    <td title={title} className={cn("px-4 py-2.5 align-top", mono && "font-mono text-xs", className)}>
      {children}
    </td>
  );
}

export function LoadMore({ cursor, loading, onClick }: { cursor: string | null; loading: boolean; onClick: () => void }) {
  if (!cursor) return null;
  return (
    <div className="flex justify-center border-t border-line-soft p-3">
      <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={onClick} disabled={loading}>
        {loading && <Loader2 className="size-3.5 animate-spin" />} Load more
      </button>
    </div>
  );
}

const PILL: Record<string, string> = {
  ok: "border-success/40 text-success",
  passed: "border-success/40 text-success",
  succeeded: "border-success/40 text-success",
  running: "border-success/40 text-success",
  active: "border-success/40 text-success",
  available: "border-success/40 text-success",
  on: "border-success/40 text-success",
  starting: "border-accent/50 text-accent-300",
  stopping: "border-warning/50 text-warning",
  open: "border-warning/50 text-warning",
  paused: "border-warning/50 text-warning",
  flagged_for_fraud: "border-warning/50 text-warning",
  attention: "border-warning/50 text-warning",
  "pending confirmation": "border-warning/50 text-warning",
  past_due: "border-danger/40 text-danger",
  canceled: "border-warning/50 text-warning",
  ended: "border-line text-slate",
  investigating: "border-accent/50 text-accent-300",
  solved: "border-success/40 text-success",
  done: "border-success/40 text-success",
  published: "border-success/40 text-success",
  draft: "border-line text-slate",
  queued: "border-line text-slate-2",
  sending: "border-accent/50 text-accent-300",
  insufficient_data: "border-line text-slate",
  failed: "border-danger/40 text-danger",
  alarm: "border-danger/50 bg-danger/10 text-danger",
  suspended: "border-danger/40 text-danger",
  banned: "border-danger/60 bg-danger/10 text-danger",
  off: "border-danger/40 text-danger",
};

export function Pill({ value }: { value: string | null | undefined }) {
  const v = String(value ?? "—");
  return <span className={cn("inline-flex rounded-full border px-2 py-0.5 text-[11px] whitespace-nowrap", PILL[v.toLowerCase()] ?? "border-line text-slate-2")}>{v.replace(/_/g, " ").toLowerCase()}</span>;
}

/** Simple bar chart (one or two series) for daily data. */
export function Bars({ data, a, b, labelA, labelB, format }: { data: Record<string, any>[]; a: string; b?: string; labelA: string; labelB?: string; format: (n: number) => string }) {
  const max = Math.max(1, ...data.map((d) => Math.max(d[a] ?? 0, b ? (d[b] ?? 0) : 0)));
  return (
    <div className="p-4">
      <div className="flex h-40 items-end gap-[3px]" role="img" aria-label={`${labelA}${labelB ? ` and ${labelB}` : ""} per day`}>
        {data.map((d) => (
          <div key={d.day} className="group relative flex h-full flex-1 items-end gap-px" title={`${d.day}: ${labelA} ${format(d[a] ?? 0)}${b ? `, ${labelB} ${format(d[b] ?? 0)}` : ""}`}>
            <div className="w-full rounded-t-sm bg-accent/80" style={{ height: `${((d[a] ?? 0) / max) * 100}%` }} />
            {b && <div className="w-full rounded-t-sm bg-slate/50" style={{ height: `${((d[b] ?? 0) / max) * 100}%` }} />}
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-4 text-[11px] text-slate">
        <span className="flex items-center gap-1.5">
          <span className="size-2 rounded-sm bg-accent" /> {labelA}
        </span>
        {b && (
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-sm bg-slate/50" /> {labelB}
          </span>
        )}
        <span className="ml-auto">{data[0]?.day} – {data.at(-1)?.day}</span>
      </div>
    </div>
  );
}

export function KV({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="grid gap-px bg-line-soft sm:grid-cols-2 xl:grid-cols-3">
      {items.map(([k, v]) => (
        <div key={k} className="min-w-0 bg-charcoal px-4 py-3">
          <dt className="text-[11px] text-slate">{k}</dt>
          <dd className="mt-0.5 truncate text-white">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export const inputClass = "w-full rounded-lg border border-line bg-obsidian px-3 py-2 text-base text-white outline-none focus:border-accent/70 sm:text-sm";

/**
 * Confirmation dialog that requires a written reason (saved to the audit log).
 * `onConfirm` receives the reason; errors are shown in the dialog.
 */
export function ReasonDialog({
  open,
  title,
  description,
  confirmLabel,
  danger,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description?: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    // Reset the form each time the dialog opens — intentional state sync to the `open` prop.
    /* eslint-disable react-hooks/set-state-in-effect */
    setReason("");
    setError(null);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/60" onClick={() => !busy && onClose()} />
      <form
        className="relative w-full max-w-md rounded-t-2xl border border-line bg-charcoal p-5 sm:rounded-2xl"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await onConfirm(reason.trim());
            onClose();
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-semibold text-white">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-slate hover:text-white" disabled={busy}>
            <X className="size-4" />
          </button>
        </div>
        {description && <div className="mt-2 text-sm text-slate-2">{description}</div>}
        <label className="mt-4 block">
          <span className="text-xs font-medium text-slate-2">Reason (required, saved to the audit log)</span>
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} autoFocus className={cn(inputClass, "mt-1.5")} placeholder="e.g. Ticket #1234: customer request" />
        </label>
        {error && (
          <div className="mt-3">
            <Alert>{error}</Alert>
          </div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="btn-ghost px-3 py-2 text-xs" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" disabled={busy || reason.trim().length < 3} className={cn("btn px-4 py-2 text-xs text-white", danger ? "bg-danger hover:bg-danger/80" : "bg-accent hover:bg-accent-600")}>
            {busy && <Loader2 className="size-3.5 animate-spin" />} {confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
