import { forwardRef, useId } from "react";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { cn } from "./cn";

export const Input = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }>(
  function Input({ label, hint, className, id, ...props }, ref) {
    const auto = useId();
    const inputId = id ?? auto;
    return (
      <div className="space-y-1.5">
        <label htmlFor={inputId} className="block text-sm font-medium text-slate-2">
          {label}
        </label>
        <input
          ref={ref}
          id={inputId}
          className={cn(
            "block w-full rounded-xl border border-line bg-obsidian px-3.5 py-2.5 text-base text-white sm:text-sm placeholder:text-slate/70 transition outline-none focus:border-pink/70 focus:shadow-[0_0_0_3px_rgb(255_19_240/0.15)]",
            className,
          )}
          {...props}
        />
        {hint && <p className="text-xs text-slate">{hint}</p>}
      </div>
    );
  },
);

export function Alert({ kind = "error", children }: { kind?: "error" | "success" | "info"; children: React.ReactNode }) {
  const Icon = kind === "success" ? CheckCircle2 : AlertCircle;
  return (
    <div
      role={kind === "error" ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-sm",
        kind === "error" && "border-danger/40 bg-danger/10 text-[#ffb3c1]",
        kind === "success" && "border-success/40 bg-success/10 text-[#a8f5d8]",
        kind === "info" && "border-line bg-charcoal text-slate-2",
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div>{children}</div>
    </div>
  );
}

export function SubmitButton({ busy, children, className }: { busy?: boolean; children: React.ReactNode; className?: string }) {
  return (
    <button type="submit" disabled={busy} className={cn("btn-primary w-full py-3", className)}>
      {busy && <Loader2 className="size-4 animate-spin" />}
      {children}
    </button>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn("size-5 animate-spin text-pink", className)} aria-label="Loading" />;
}
