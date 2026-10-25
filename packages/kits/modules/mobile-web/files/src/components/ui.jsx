// Small, fast UI building blocks (Tailwind, no icon fonts or images). Sized for thumbs: tap
// targets are at least 44px tall. Codaq module: mobile-web.
import { useOnline } from "../hooks/useOnline.js";
import { backendMode } from "../lib/api.js";
import { formatMoney } from "../../shared/money.js";

const cx = (...c) => c.filter(Boolean).join(" ");

export function Button({ variant = "primary", className, loading, children, ...props }) {
  const styles = {
    primary: "bg-brand text-on-brand hover:opacity-90",
    secondary: "bg-white text-slate-900 ring-1 ring-slate-300 hover:bg-slate-50",
    ghost: "text-slate-700 hover:bg-slate-100",
    danger: "bg-red-600 text-white hover:bg-red-700",
  };
  return (
    <button
      className={cx("inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition focus-ring disabled:cursor-not-allowed disabled:opacity-60", styles[variant], className)}
      disabled={loading || props.disabled}
      {...props}
    >
      {loading && <Spinner className="h-4 w-4" />}
      {children}
    </button>
  );
}

export function Field({ label, hint, error, id, children }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium text-slate-800">
        {label}
      </label>
      {children}
      {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : hint ? <p className="text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}

export function Input({ className, ...props }) {
  return <input className={cx("block min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-base text-slate-900 placeholder:text-slate-400 input-focus", className)} {...props} />;
}

export function Select({ className, children, ...props }) {
  return (
    <select className={cx("block min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-base text-slate-900 input-focus", className)} {...props}>
      {children}
    </select>
  );
}

export function Card({ className, children, ...props }) {
  return (
    <div className={cx("rounded-2xl border border-slate-200 bg-white p-4 shadow-sm", className)} {...props}>
      {children}
    </div>
  );
}

export function Badge({ tone = "slate", children }) {
  const tones = { slate: "bg-slate-100 text-slate-700", green: "bg-emerald-100 text-emerald-800", amber: "bg-amber-100 text-amber-800", red: "bg-red-100 text-red-700", blue: "bg-sky-100 text-sky-800" };
  return <span className={cx("inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold", tones[tone])}>{children}</span>;
}

export function Spinner({ className = "h-5 w-5" }) {
  return (
    <svg className={cx("animate-spin", className)} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity=".25" strokeWidth="4" />
      <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

export function Empty({ title, children }) {
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-center">
      <p className="font-semibold text-slate-800">{title}</p>
      {children && <div className="mt-1 text-sm text-slate-500">{children}</div>}
    </div>
  );
}

export function ErrorNote({ error }) {
  if (!error) return null;
  return (
    <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
      {error.message ?? String(error)}
    </p>
  );
}

export function Money({ minor, currency = "NGN", className }) {
  return <span className={cx("tabular-nums", className)}>{formatMoney(minor, currency)}</span>;
}

/** Shown when the device is offline, and in demo mode so nobody mistakes sample data for real. */
export function StatusBar() {
  const online = useOnline();
  if (!online) return <div className="bg-amber-500 px-4 py-2 text-center text-sm font-medium text-white" role="status">You're offline. We'll keep what you've done and retry when you're back.</div>;
  if (backendMode === "demo") return <div className="bg-slate-900 px-4 py-1.5 text-center text-xs text-white/80">Demo mode: sample data on this device. Payments are simulated.</div>;
  return null;
}
