"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUp, LifeBuoy, Loader2, X } from "lucide-react";
import { cn } from "@codaq/ui";
import { ApiError, api } from "@/lib/api";
import { idToken } from "@/lib/auth";
import { isPublicPath } from "@/lib/theme-boot";

interface Turn {
  role: "user" | "assistant";
  text: string;
}

interface Reply {
  reply: string;
  topic: "billing" | "account" | "login" | "building" | "other";
  needsHuman: boolean;
  severity?: "simple" | "needs_team";
  /** What would be passed to the team (only when it really needs a person). */
  summary?: string;
  handoff: { available: boolean; reason?: string };
}

const STORE = "codaq-assistant";
const GREETING: Turn = { role: "assistant", text: "Hi! I'm Codaq's assistant. Ask me about plans, billing, building apps, or trouble signing in." };

/** Why a person can't take this one, in the customer's terms. */
const NO_HANDOFF: Record<string, string> = {
  sign_in: "Sign in so we can look at your account.",
  plan: "Help from our team is included in the paid plans (Plus, Scale, Team and Pay as you go). On the Free plan I'm your support; you can upgrade on Plans & credits.",
  pro_billing_only: "Help from our team is included in the paid plans. You can upgrade on Plans & credits.",
  busy: "",
};

/** Public pages and the signed-in app keep separate conversations; account details stay in the app. */
const onPublicPage = () => isPublicPath(window.location.pathname);
const storeKey = () => `${STORE}:${onPublicPage() ? "public" : "app"}`;

function load(): { sessionId: string; turns: Turn[] } {
  try {
    const s = JSON.parse(sessionStorage.getItem(storeKey()) ?? "null");
    if (s?.sessionId && Array.isArray(s.turns)) return s;
  } catch {
    // ignore a corrupt entry
  }
  return { sessionId: crypto.randomUUID(), turns: [GREETING] };
}

/** Support chat: a button in the corner that opens a small conversation panel. */
export function SupportAssistant() {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ sessionId: string; turns: Turn[] }>({ sessionId: "", turns: [GREETING] });
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<Reply | null>(null);
  const [ticket, setTicket] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Restore this tab's conversation (sessionStorage only exists in the browser).
    setState(load());
  }, []);
  useEffect(() => {
    if (state.sessionId) sessionStorage.setItem(storeKey(), JSON.stringify(state));
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [state, open]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const q = text.trim();
    if (!q || busy) return;
    const turns = [...state.turns, { role: "user" as const, text: q }];
    setState({ ...state, turns });
    setText("");
    setBusy(true);
    setLast(null);
    try {
      // Inside the app, answers can use the account. On the landing page and docs they never do.
      const signedIn = !onPublicPage() && Boolean(await idToken().catch(() => null));
      const r = await api<Reply>("/assistant/chat", { body: { sessionId: state.sessionId, turns: turns.filter((t) => t !== GREETING).slice(-12), page: { path: window.location.pathname.slice(0, 200), title: document.title.slice(0, 200) } }, auth: signedIn });
      setState((s) => ({ ...s, turns: [...s.turns, { role: "assistant", text: r.reply }] }));
      setLast(r);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "I couldn't reach the server. Check your connection and try again.";
      setState((s) => ({ ...s, turns: [...s.turns, { role: "assistant", text: msg }] }));
    } finally {
      setBusy(false);
    }
  }

  async function handoff() {
    if (!last) return;
    setBusy(true);
    try {
      const r = await api<{ ticket: { id: string; ref: string }; emailed?: boolean }>("/assistant/handoff", { body: { sessionId: state.sessionId, topic: last.topic, turns: state.turns.filter((t) => t !== GREETING).slice(-20) } });
      setTicket(r.ticket.ref);
      setState((s) => ({ ...s, turns: [...s.turns, { role: "assistant", text: `I've passed this to our team with a summary (request #${r.ticket.ref}). ${r.emailed ? "We've emailed you the request number. " : ""}The team will reply in Help & support.` }] }));
      setLast(null);
    } catch (err) {
      setState((s) => ({ ...s, turns: [...s.turns, { role: "assistant", text: err instanceof ApiError ? err.message : "That didn't work. Please try again." }] }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="fixed right-4 bottom-4 z-40 inline-flex items-center gap-2 rounded-full bg-pink px-4 py-2.5 text-sm font-medium text-white shadow-lg shadow-pink/30 transition hover:brightness-110 sm:right-6 sm:bottom-6"
          aria-label="Open help chat"
        >
          <LifeBuoy className="size-4" /> Help
        </button>
      )}
      {open && (
        <div
          role="dialog"
          aria-label="Codaq support assistant"
          className="fixed inset-x-3 bottom-3 z-50 flex max-h-[min(36rem,calc(100dvh-1.5rem))] flex-col overflow-hidden rounded-2xl border border-line bg-charcoal shadow-2xl shadow-black/60 sm:inset-x-auto sm:right-6 sm:bottom-6 sm:w-[24rem]"
        >
          <div className="flex items-center justify-between border-b border-line-soft px-4 py-3">
            <div>
              <p className="text-sm font-semibold text-white">Codaq support</p>
              <p className="text-[11px] text-slate">AI assistant · answers from our help docs</p>
            </div>
            <button type="button" onClick={() => setOpen(false)} className="rounded-lg p-1.5 text-slate hover:bg-white/5 hover:text-white" aria-label="Close">
              <X className="size-4" />
            </button>
          </div>
          <div ref={scroller} className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
            {state.turns.map((t, i) => (
              <div key={i} className={cn("flex", t.role === "user" ? "justify-end" : "justify-start")}>
                <p className={cn("max-w-[85%] rounded-2xl px-3.5 py-2 text-sm whitespace-pre-wrap", t.role === "user" ? "rounded-br-md bg-pink/15 text-white" : "rounded-bl-md bg-white/[0.05] text-slate-2")}>{t.text}</p>
              </div>
            ))}
            {busy && (
              <p className="flex items-center gap-2 text-xs text-slate">
                <Loader2 className="size-3.5 animate-spin" /> Thinking…
              </p>
            )}
            {last?.needsHuman && !ticket && (
              <div className="rounded-xl border border-line-soft bg-obsidian/60 p-3 text-xs text-slate-2">
                {last.handoff.available ? (
                  <button type="button" className="btn-primary w-full px-3 py-1.5 text-xs" disabled={busy} onClick={() => void handoff()}>
                    Send this to our team
                  </button>
                ) : last.handoff.reason === "sign_in" ? (
                  <VisitorContact
                    transcript={`${last.summary ? `Summary: ${last.summary}\n\n` : ""}${state.turns.filter((t) => t !== GREETING).slice(-12).map((t) => `${t.role === "user" ? "Me" : "Assistant"}: ${t.text}`).join("\n")}`}
                    onSent={(ref) => {
                      setTicket(ref);
                      setState((s) => ({ ...s, turns: [...s.turns, { role: "assistant", text: `Sent to our team (request #${ref}). They'll reply to your email, usually within a day.` }] }));
                      setLast(null);
                    }}
                  />
                ) : (
                  <p>{NO_HANDOFF[last.handoff.reason ?? "plan"]}</p>
                )}
              </div>
            )}
          </div>
          <form onSubmit={(e) => void send(e)} className="flex items-end gap-2 border-t border-line-soft p-3">
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) void send(e);
              }}
              rows={1}
              maxLength={2000}
              placeholder="Ask a question…"
              aria-label="Your question"
              className="max-h-28 min-h-9 flex-1 resize-none rounded-xl border border-line bg-obsidian px-3 py-2 text-base text-white outline-none placeholder:text-slate focus:border-pink/60 sm:text-sm"
            />
            <button type="submit" disabled={busy || !text.trim()} className="flex size-9 shrink-0 items-center justify-center rounded-full bg-pink text-white disabled:opacity-40" aria-label="Send">
              <ArrowUp className="size-4" />
            </button>
          </form>
          <p className="px-4 pb-2 text-[10px] text-slate">Don&apos;t share passwords, card numbers or API keys here.</p>
        </div>
      )}
    </>
  );
}

/**
 * Someone who can't sign in (locked out, forgot the email…) still reaches a person: their email
 * and a few words go to the team's inbox with the conversation so far. No account needed.
 */
function VisitorContact({ transcript, onSent }: { transcript: string; onSent: (ref: string) => void }) {
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ ref: string }>("/contact", {
        auth: false,
        body: {
          name: email.trim().split("@")[0]!.slice(0, 80) || "Visitor",
          email: email.trim(),
          topic: "support",
          subject: "Help from the support chat (not signed in)",
          message: `${note.trim() || "I need help and can't sign in."}\n\n--- Support chat ---\n${transcript}`.slice(0, 5000),
        },
      });
      onSent(r.ref);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "That didn't send. Please try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2">
      <p className="font-medium text-white">Talk to a person</p>
      <p>Can&apos;t sign in? Leave your email and our team will reply there. Or <Link href="/login" className="text-pink hover:underline">sign in</Link> if you can.</p>
      <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Your email" autoComplete="email" className="block w-full rounded-lg border border-line bg-obsidian px-3 py-2 text-sm text-white outline-none focus:border-pink/60" />
      <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000} placeholder="What do you need help with? (optional)" className="block w-full resize-none rounded-lg border border-line bg-obsidian px-3 py-2 text-sm text-white outline-none focus:border-pink/60" />
      {error && <p className="text-[#ffb3c1]">{error}</p>}
      <button type="button" disabled={!ok || busy} onClick={() => void send()} className="btn-primary w-full px-3 py-1.5 text-xs disabled:opacity-50">
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : null} Send to the team
      </button>
    </div>
  );
}
