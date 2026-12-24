"use client";

import { useEffect, useRef } from "react";

/**
 * Cloudflare Turnstile, shown only when the server asks for it on a high-risk sign-up (most people
 * never see it). `requestTurnstile(siteKey)` opens it and resolves with the token, or null if the
 * person closes it.
 */
declare global {
  interface Window {
    turnstile?: { render: (el: HTMLElement, o: Record<string, unknown>) => string; remove: (id: string) => void };
  }
}

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<void> | null = null;
function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SCRIPT;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => ((loading = null), reject(new Error("The security check couldn't load. Check your connection and try again.")));
    document.head.appendChild(s);
  });
  return loading;
}

export function TurnstileBox({ siteKey, onToken, onClose }: { siteKey: string; onToken: (t: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // Latest callbacks without re-rendering the widget when the page re-renders.
  const cb = useRef({ onToken, onClose });
  useEffect(() => {
    cb.current = { onToken, onClose };
  });
  useEffect(() => {
    let id: string | null = null;
    let gone = false;
    loadScript()
      .then(() => {
        if (gone || !ref.current || !window.turnstile) return;
        id = window.turnstile.render(ref.current, { sitekey: siteKey, action: "signup", callback: (t: string) => cb.current.onToken(t), "error-callback": () => undefined, theme: "dark" });
      })
      .catch(() => cb.current.onClose());
    return () => {
      gone = true;
      if (id && window.turnstile) window.turnstile.remove(id);
    };
  }, [siteKey]);
  return (
    <div role="dialog" aria-modal="true" aria-label="Security check" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-sm rounded-2xl border border-line bg-charcoal p-6 text-center">
        <p className="text-sm font-semibold text-white">One quick check</p>
        <p className="mt-1 text-xs text-slate">We see a lot of sign-ups from your network right now. This keeps fake accounts out.</p>
        <div ref={ref} className="mt-4 flex min-h-[65px] justify-center" />
        <button type="button" className="mt-4 text-xs text-slate underline" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
