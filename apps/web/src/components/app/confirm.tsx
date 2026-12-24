"use client";

import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";

interface ConfirmOptions {
  title: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button, for things that can't be undone. */
  danger?: boolean;
}

/**
 * Codaq's own confirmation dialog, used instead of the browser's confirm() (which shows the site's
 * raw address, "d2yvy….cloudfront.net says", and can't be styled). Resolves true on confirm.
 */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  if (typeof document === "undefined") return Promise.resolve(false);
  return new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = (value: boolean) => {
      root.unmount();
      host.remove();
      resolve(value);
    };
    root.render(<ConfirmDialog {...opts} onDone={done} />);
  });
}

function ConfirmDialog({ title, body, confirmLabel = "Continue", cancelLabel = "Cancel", danger, onDone }: ConfirmOptions & { onDone: (v: boolean) => void }) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    confirmRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDone(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDone]);
  return (
    <div className="fixed inset-0 z-[100] flex items-end justify-center p-4 sm:items-center" role="presentation">
      <button type="button" aria-label={cancelLabel} className="absolute inset-0 bg-black/60 backdrop-blur-[2px]" onClick={() => onDone(false)} />
      <div role="alertdialog" aria-modal="true" aria-labelledby="codaq-confirm-title" className="relative w-full max-w-sm rounded-2xl border border-line bg-charcoal p-5 shadow-2xl shadow-black/50">
        <h2 id="codaq-confirm-title" className="text-base font-semibold text-white">
          {title}
        </h2>
        {body && <p className="mt-2 text-sm leading-relaxed text-slate-2">{body}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={() => onDone(false)} className="btn-outline px-4 py-2 text-sm">
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={() => onDone(true)}
            className={danger ? "inline-flex items-center justify-center rounded-xl bg-danger px-4 py-2 text-sm font-medium text-white hover:bg-danger/90" : "btn-primary px-4 py-2 text-sm"}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
