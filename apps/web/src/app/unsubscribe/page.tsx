"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { getConfig } from "@/lib/config";
import { Logo } from "@codaq/ui";

type State = "checking" | "ready" | "working" | "done" | "invalid" | "error";
type Scope = "topic" | "all";

/**
 * The Unsubscribe link at the bottom of promotional emails. Opening the page changes nothing (mail
 * scanners open links); a button does. No sign-in needed: the link's signed token names who.
 * Choose: only this kind of email, or every promotional email. Important account, billing and
 * security notices are never affected.
 */
function Unsubscribe() {
  const token = useSearchParams().get("t") ?? "";
  const [checked, setState] = useState<State>("checking");
  const [topic, setTopic] = useState<string | null>(null);
  const [done, setDone] = useState<Scope | null>(null);
  const state: State = token ? checked : "invalid";

  const call = async (method: "GET" | "POST", scope?: Scope) => {
    const { unsubscribeUrl } = (await getConfig()) as { unsubscribeUrl?: string };
    if (!unsubscribeUrl) throw new Error("not configured");
    const res = await fetch(method === "GET" ? `${unsubscribeUrl}?t=${encodeURIComponent(token)}` : unsubscribeUrl, {
      method,
      ...(method === "POST" ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ t: token, scope }) } : {}),
    });
    return res.ok ? ((await res.json().catch(() => ({}))) as { topicLabel?: string | null; scope?: Scope }) : null;
  };

  useEffect(() => {
    if (!token) return;
    call("GET")
      .then((r) => {
        setTopic(r?.topicLabel ?? null);
        setState(r ? "ready" : "invalid");
      })
      .catch(() => setState("error"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const confirm = async (scope: Scope) => {
    setState("working");
    try {
      const r = await call("POST", scope);
      if (!r) return setState("invalid");
      setDone(r.scope ?? scope);
      setState("done");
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
            <h1 className="text-xl font-semibold text-white">Unsubscribe</h1>
            <p className="text-sm text-slate-2">Choose what to stop. Important emails about your account, billing and security still come.</p>
            <div className="space-y-2">
              {topic && (
                <button type="button" onClick={() => void confirm("topic")} disabled={state === "working"} className="btn-primary w-full rounded-xl px-4 py-2.5 font-medium disabled:opacity-60">
                  Stop {topic.toLowerCase()} emails
                </button>
              )}
              <button type="button" onClick={() => void confirm("all")} disabled={state === "working"} className={`${topic ? "btn-outline" : "btn-primary"} w-full rounded-xl px-4 py-2.5 font-medium disabled:opacity-60`}>
                Stop all promotional emails
              </button>
            </div>
          </>
        )}
        {state === "done" && (
          <>
            <h1 className="text-xl font-semibold text-white">You&apos;re unsubscribed</h1>
            <p className="text-sm text-slate-2">{done === "topic" && topic ? `You won't get ${topic.toLowerCase()} emails again.` : "You won't get promotional emails from Codaq again."}</p>
            <p className="text-sm text-slate-2">
              Changed your mind? Choose what you get in{" "}
              <Link href="/settings?tab=notifications" className="text-pink hover:underline">
                Settings → Notifications
              </Link>
              .
            </p>
          </>
        )}
        {state === "invalid" && <p className="text-slate-2">This unsubscribe link isn&apos;t valid. You can choose which emails you get in Settings → Notifications, or reply to any email and we&apos;ll take you off.</p>}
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
