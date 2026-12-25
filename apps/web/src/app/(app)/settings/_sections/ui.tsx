"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "@codaq/ui";

export function Panel({
  title,
  description,
  children,
  footer,
  danger,
}: {
  title: string;
  description?: React.ReactNode;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  danger?: boolean;
}) {
  return (
    <section
      className={cn(
        "overflow-hidden rounded-2xl border bg-charcoal",
        danger ? "border-danger/40" : "border-line",
      )}
    >
      <div className="p-5 sm:p-6">
        <h3
          className={cn(
            "font-semibold",
            danger ? "text-[#ffb3c1]" : "text-white",
          )}
        >
          {title}
        </h3>
        {description && (
          <p className="mt-1 text-sm text-slate">{description}</p>
        )}
        {children && <div className="mt-5">{children}</div>}
      </div>
      {footer && (
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line-soft bg-white/[0.02] px-5 py-3 sm:px-6">
          {footer}
        </div>
      )}
    </section>
  );
}

export function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1 border-b border-line-soft py-3 last:border-0 sm:flex-row sm:items-center sm:gap-6">
      <dt className="w-40 shrink-0 text-sm text-slate">{label}</dt>
      <dd className="min-w-0 flex-1 text-sm break-words text-white">
        {children}
      </dd>
    </div>
  );
}

export function CopyButton({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label="Copy"
      onClick={async () => {
        await navigator.clipboard.writeText(value).catch(() => undefined);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
      className="ml-2 inline-flex rounded p-1 text-slate hover:text-white"
    >
      {done ? (
        <Check className="size-3.5 text-success" />
      ) : (
        <Copy className="size-3.5" />
      )}
    </button>
  );
}
