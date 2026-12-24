"use client";

import { forwardRef, useId, useState } from "react";
import { AlertCircle, CheckCircle2, Eye, EyeOff, Loader2 } from "lucide-react";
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

/** Password field with a show/hide toggle and a Caps Lock warning. */
export const PasswordInput = forwardRef<HTMLInputElement, Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> & { label: string; hint?: string; labelAside?: React.ReactNode }>(
  function PasswordInput({ label, hint, labelAside, className, id, onKeyUp, ...props }, ref) {
    const auto = useId();
    const inputId = id ?? auto;
    const [show, setShow] = useState(false);
    const [caps, setCaps] = useState(false);
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={inputId} className="block text-sm font-medium text-slate-2">
            {label}
          </label>
          {labelAside}
        </div>
        <div className="relative">
          <input
            ref={ref}
            id={inputId}
            type={show ? "text" : "password"}
            onKeyUp={(e) => {
              setCaps(e.getModifierState?.("CapsLock") ?? false);
              onKeyUp?.(e);
            }}
            className={cn(
              "block w-full rounded-xl border border-line bg-obsidian py-2.5 pr-11 pl-3.5 text-base text-white sm:text-sm placeholder:text-slate/70 transition outline-none focus:border-pink/70 focus:shadow-[0_0_0_3px_rgb(255_19_240/0.15)]",
              className,
            )}
            {...props}
          />
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            aria-label={show ? "Hide password" : "Show password"}
            aria-pressed={show}
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-slate transition hover:text-white"
          >
            {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </button>
        </div>
        {caps && <p className="text-xs text-warning">Caps Lock is on.</p>}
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
