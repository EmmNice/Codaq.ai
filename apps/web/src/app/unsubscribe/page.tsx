"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { getConfig } from "@/lib/config";
import { Logo } from "@codaq/ui";

type State = "checking" | "ready" | "working" | "done" | "invalid" | "error";

/**
 * The unsubscribe link at the bottom of outreach emails. Opening the page changes nothing (mail
 * scanners open links); the button does. No sign-in needed: the link's signed token names who.
 */
function Unsubscribe() {
  const token = useSearchParams().get("t") ?? "";
  const [checked, setState] = useState<State>("checking");
  const state: State = token ? checked : "invalid";

  const call = async (method: "GET" | "POST") => {
    const { unsubscribeUrl } = (await getConfig()) as { unsubscribeUrl?: string };
    if (!unsubscribeUrl) throw new Error("not configured");
    const res = await fetch(method === "GET" ? `${unsubscribeUrl}?t=${encodeURIComponent(token)}` : unsubscribeUrl, {
      method,
      ...(method === "POST" ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ t: token }) } : {}),
    });
    return res.ok;
  };

  useEffect(() => {
    if (!token) return;
    call("GET")
      .then((ok) => setState(ok ? "ready" : "invalid"))
      .catch(() => setState("error"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const confirm = async () => {
    setState("working");
    try {
      setState((await call("POST")) ? "done" : "invalid");
    } catch {
      setState("error");
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-obsidian px-6">
      <div className="w-full max-w-md space-y-5 rounded-2xl border border-line-soft bg-charcoal p-8 text-center">
        <div className="flex justify-center">
          <Logo />
        </div>
        {state === "checking" && <p className="text-slate-2">Checking your link…</p>}
        {(state === "ready" || state === "working") && (
          <>
            <h1 className="text-xl font-semibold text-white">Stop these emails?</h1>
            <p className="text-sm text-slate-2">You won&apos;t get personal emails from the Codaq team any more. Emails about your account, billing and security still come.</p>
            <button type="button" onClick={() => void confirm()} disabled={state === "working"} className="btn-primary w-full rounded-xl px-4 py-2.5 font-medium disabled:opacity-60">
              {state === "working" ? "Unsubscribing…" : "Unsubscribe"}
            </button>
          </>
        )}
        {state === "done" && (
          <>
            <h1 className="text-xl font-semibold text-white">You&apos;re unsubscribed</h1>
            <p className="text-sm text-slate-2">You won&apos;t get these emails again.</p>
          </>
        )}
        {state === "invalid" && <p className="text-slate-2">This unsubscribe link isn&apos;t valid. If you keep getting emails you don&apos;t want, reply to one and we&apos;ll take you off.</p>}
        {state === "error" && <p className="text-slate-2">Something went wrong. Please try again in a minute.</p>}
        <Link href="/" className="inline-block text-sm text-slate hover:text-white">
          Go to Codaq
        </Link>
      </div>
    </main>
  );
}

export default function UnsubscribePage() {
  return (
    <Suspense>
      <Unsubscribe />
    </Suspense>
  );
}
