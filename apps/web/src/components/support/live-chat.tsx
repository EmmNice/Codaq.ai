"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp, Loader2, Lock, MessageCircle } from "lucide-react";
import { cn } from "@codaq/ui";
import { api, ApiError } from "@/lib/api";
import { timeAgo } from "@/lib/time";

interface LiveMessage {
  id: string;
  author: "customer" | "staff";
  authorName: string;
  body: string;
  createdAt: string;
}
interface LiveState {
  available: boolean;
  chat: { ticket: { id: string; ref: string; status: string }; messages: LiveMessage[]; agent?: { firstName: string } | null } | null;
}

/**
 * Live chat with the Codaq team (paid plans; the server enforces it). New replies appear within a
 * few seconds while the chat is open. Free plans see what it is and an upgrade link.
 */
export function LiveChat() {
  const [state, setState] = useState<LiveState | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  // A failed poll clears itself on the next good one; a failed send stays until the next send.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const load = useCallback(() => api<LiveState>("/support/live").then((s) => { setState(s); setLoadError(null); }, (e) => setLoadError((e as Error).message)), []);
  useEffect(() => {
    void load();
  }, [load]);
  const open = Boolean(state?.chat);
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 3000);
    return () => clearInterval(t);
  }, [open, load]);
  const count = state?.chat?.messages.length ?? 0;
  useEffect(() => bottom.current?.scrollIntoView({ block: "nearest" }), [count]);

  const send = async () => {
    const body = text.trim();
    if (!body) return;
    setBusy(true);
    setError(null);
    try {
      const chat = await api<LiveState["chat"]>("/support/live", { body: { body } });
      setState((s) => ({ available: true, chat: chat ?? s?.chat ?? null }));
      setText("");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "That didn't send. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  if (!state) return null;
  if (!state.available)
    return (
      <div className="card flex flex-wrap items-center gap-4 p-5">
        <span className="flex size-10 items-center justify-center rounded-full bg-pink/15 text-pink">
          <Lock className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-medium text-white">Live chat with our team</p>
          <p className="mt-0.5 text-sm text-slate">Talk to a real person in real time. Included in the paid plans.</p>
        </div>
        <Link href="/billing" className="btn-primary px-4 py-2 text-sm">
          Upgrade
        </Link>
      </div>
    );

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center gap-2 border-b border-line-soft px-5 py-3">
        <span className="relative flex size-2">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
          <span className="relative inline-flex size-2 rounded-full bg-success" />
        </span>
        <p className="shrink-0 font-medium whitespace-nowrap text-white">Live chat</p>
        <span className="min-w-0 truncate text-xs text-slate">
          {state.chat?.agent ? (
            <>
              <span className="text-white">{state.chat.agent.firstName}</span> from the Codaq team is helping you
            </>
          ) : state.chat ? (
            "Waiting for the next available person on our team…"
          ) : (
            "A person from the Codaq team replies here"
          )}
        </span>
      </div>
      <div className="max-h-80 space-y-3 overflow-y-auto px-5 py-4">
        {!state.chat && <p className="flex items-center gap-2 text-sm text-slate"><MessageCircle className="size-4" /> Say hello, tell us what you need, and we&apos;ll reply right here.</p>}
        {state.chat?.messages.map((m) => (
          <div key={m.id} className={cn("flex flex-col", m.author === "customer" ? "items-end" : "items-start")}>
            {m.author === "staff" && (
              <span className="mb-1 flex items-center gap-1.5 text-[11px] text-slate-2">
                <span className="grid size-5 place-items-center rounded-full bg-pink/20 text-[10px] font-semibold text-pink">{staffFirst(m.authorName).charAt(0)}</span>
                {staffFirst(m.authorName)} · Codaq team
              </span>
            )}
            <div className={cn("max-w-[85%] rounded-2xl px-3.5 py-2 text-sm whitespace-pre-wrap", m.author === "customer" ? "bg-pink/15 text-white" : "border border-line bg-white/[0.04] text-slate-2")}>{m.body}</div>
            <span className="mt-1 text-[11px] text-slate">{m.author === "staff" ? "" : "You · "}{timeAgo(m.createdAt)}</span>
          </div>
        ))}
        <div ref={bottom} />
      </div>
      {(error ?? loadError) && <p className="px-5 pb-2 text-sm text-[#ffb3c1]">{error ?? loadError}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        className="flex items-end gap-2 border-t border-line-soft p-3"
      >
        <textarea
          value={text}
          rows={1}
          maxLength={4000}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder="Message the Codaq team…"
          className="block flex-1 resize-none rounded-xl border border-line bg-obsidian px-3.5 py-2.5 text-sm text-white outline-none focus:border-pink/60"
        />
        <button type="submit" disabled={busy || !text.trim()} aria-label="Send" className="flex size-10 items-center justify-center rounded-full bg-pink text-white disabled:opacity-40">
          {busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
        </button>
      </form>
    </div>
  );
}

/** "Grace from Codaq Support" → "Grace"; older replies just say "Codaq Support". */
function staffFirst(authorName: string): string {
  const m = /^(.+?) from Codaq Support$/.exec(authorName ?? "");
  return m ? m[1]! : "Codaq Support";
}
