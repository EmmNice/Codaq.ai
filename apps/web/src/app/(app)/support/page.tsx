"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Bug, CheckCircle2, LifeBuoy, MessageSquare, Plus, Send } from "lucide-react";
import { cn, Select } from "@codaq/ui";
import { TICKET_CATEGORIES } from "@codaq/core";
import { useSession } from "@/components/app/session";
import { ApiError, support, type SupportMessage, type SupportTicket, type TicketStatus } from "@/lib/api";
import { useBack } from "@/lib/nav";
import { LiveChat } from "@/components/support/live-chat";
import { timeAgo } from "@/lib/time";

const STATUS: Record<TicketStatus, { label: string; cls: string }> = {
  open: { label: "Waiting on Codaq", cls: "bg-pink/15 text-pink" },
  pending_customer: { label: "Replied — your turn", cls: "bg-success/15 text-success" },
  resolved: { label: "Resolved", cls: "bg-white/10 text-slate-2" },
  closed: { label: "Closed", cls: "bg-white/5 text-slate" },
};

const field =
  "block w-full rounded-xl border border-line bg-obsidian px-3.5 py-2.5 text-sm text-white placeholder:text-slate/70 outline-none transition focus:border-pink/70";

/** Diagnostics a bug report benefits from; attached only to bug/build reports, shown to staff only. */
function diagnostics(): string {
  if (typeof window === "undefined") return "";
  return [`page: ${window.location.href}`, `browser: ${navigator.userAgent}`, `viewport: ${window.innerWidth}x${window.innerHeight}`, `time: ${new Date().toISOString()}`].join("\n");
}

export default function SupportPage() {
  const { projects } = useSession();
  const [tickets, setTickets] = useState<SupportTicket[] | null>(null);
  // Built-in list first, so the form never shows an empty dropdown while the server list loads.
  const [categories, setCategories] = useState<Record<string, string>>({ ...TICKET_CATEGORIES });
  // The open view lives in the URL (?new=… or ?t=<ticket>), so the phone/browser Back button
  // returns to the list instead of leaving Support.
  const router = useRouter();
  const params = useSearchParams();
  const back = useBack("/support");
  const view: "list" | "new" | string = params.get("t") ?? (params.get("new") ? "new" : "list");
  const setView = useCallback((v: "list" | "new" | string, replace = false) => {
    const url = v === "list" ? "/support" : v === "new" ? "/support?new=1" : `/support?t=${encodeURIComponent(v)}`;
    if (replace) router.replace(url);
    else router.push(url);
  }, [router]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await support.list();
      setTickets(r.tickets);
      setCategories(r.categories);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    // Intentional load on mount (loading/error state only; doesn't cascade).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  return (
    <>
      <div className="mx-auto max-w-4xl px-5 pt-8 pb-16 lg:pt-12">
        {view === "list" && (
          <>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h1 className="text-2xl font-bold text-white">Help &amp; support</h1>
                <p className="mt-1 text-sm text-slate">Report a bug or ask our team anything. We reply by email and here.</p>
              </div>
              <button type="button" className="btn-primary px-4 py-2 text-sm" onClick={() => setView("new")}>
                <Plus className="size-4" /> New request
              </button>
            </div>
            <div className="mt-6">
              <LiveChat />
            </div>
            {error && <p className="mt-6 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-[#ffb3c1]">{error}</p>}
            {tickets === null ? (
              <p className="mt-8 text-sm text-slate">Loading…</p>
            ) : tickets.length === 0 ? (
              <div className="mt-8 rounded-2xl border border-dashed border-line p-10 text-center">
                <LifeBuoy className="mx-auto size-7 text-pink" />
                <p className="mt-3 text-sm text-slate">No requests yet. If something isn&apos;t working, let us know — we read every report.</p>
                <button type="button" className="btn-outline mt-4 px-4 py-2 text-sm" onClick={() => setView("new")}>
                  <Bug className="size-4" /> Report a bug
                </button>
              </div>
            ) : (
              <ul className="mt-6 space-y-3">
                {tickets.map((t) => (
                  <li key={t.id}>
                    <button type="button" onClick={() => setView(t.id)} className="card flex w-full items-center gap-4 p-4 text-left transition hover:border-slate/50">
                      <MessageSquare className="size-5 shrink-0 text-slate" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-white">{t.subject}</p>
                        <p className="mt-0.5 text-xs text-slate">
                          #{t.ref} · {categories[t.category] ?? t.category} · updated {timeAgo(t.updatedAt)}
                        </p>
                      </div>
                      <span className={cn("shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium", STATUS[t.status].cls)}>{STATUS[t.status].label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {view === "new" && (
          <NewTicket
            categories={categories}
            projects={projects.map((p) => ({ id: p.projectId, name: p.name }))}
            initialCategory={params.get("new") && params.get("new") !== "1" ? params.get("new")! : "bug"}
            initialProject={params.get("project") ?? ""}
            onCancel={() => back()}
            onCreated={async (id) => {
              await load();
              setView(id, true);
            }}
          />
        )}

        {view !== "list" && view !== "new" && <TicketThread id={view} categories={categories} onBack={() => { back(); void load(); }} />}
      </div>
    </>
  );
}

function NewTicket({ categories, projects, initialCategory, initialProject, onCancel, onCreated }: { categories: Record<string, string>; projects: { id: string; name: string }[]; initialCategory: string; initialProject: string; onCancel: () => void; onCreated: (id: string) => void }) {
  const [category, setCategory] = useState(initialCategory in categories ? initialCategory : "bug");
  const [projectId, setProjectId] = useState(initialProject);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState("normal");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isBug = category === "bug" || category === "build";

  const submit = async () => {
    setError(null);
    if (subject.trim().length < 4) return setError("Give your request a short title (at least 4 characters).");
    if (body.trim().length < 10) return setError(isBug ? "Describe what happened and what you expected (at least 10 characters)." : "Tell us a bit more (at least 10 characters).");
    setBusy(true);
    try {
      const r = await support.create({ subject: subject.trim(), body: body.trim(), category, priority, projectId: projectId || undefined, context: isBug ? diagnostics() : undefined });
      onCreated(r.ticket.id);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't send your request. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <button type="button" onClick={onCancel} className="inline-flex items-center gap-1.5 text-sm text-slate hover:text-white">
        <ArrowLeft className="size-4" /> All requests
      </button>
      <h1 className="mt-4 text-2xl font-bold text-white">{isBug ? "Report a bug" : "Contact support"}</h1>
      <p className="mt-1 text-sm text-slate">Our team will reply by email and in this thread. Never include passwords or API keys.</p>

      <div className="card mt-6 space-y-4 p-5">
        {error && <p className="rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-[#ffb3c1]">{error}</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Select label="What is this about?" value={category} onChange={setCategory} options={Object.entries(categories).map(([value, label]) => ({ value, label }))} />
          <Select
            label="Project (optional)"
            value={projectId}
            onChange={setProjectId}
            options={[{ value: "", label: "Not about a specific project" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
          />
        </div>
        <label className="block">
          <span className="text-xs font-medium text-slate-2">Title</span>
          <input value={subject} maxLength={140} onChange={(e) => setSubject(e.target.value)} placeholder={isBug ? "e.g. Preview stays blank after the build finishes" : "e.g. How do I connect my own domain?"} className={cn(field, "mt-1.5")} />
        </label>
        <label className="block">
          <span className="text-xs font-medium text-slate-2">{isBug ? "What happened, and what did you expect?" : "Details"}</span>
          <textarea
            value={body}
            maxLength={8000}
            rows={7}
            onChange={(e) => setBody(e.target.value)}
            placeholder={isBug ? "1. What I did…\n2. What happened…\n3. What I expected…" : "Tell us what you need."}
            className={cn(field, "mt-1.5 resize-y select-text")}
          />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Select
            label="Urgency"
            size="sm"
            className="w-full sm:w-56"
            value={priority}
            onChange={setPriority}
            options={[
              { value: "low", label: "Low", description: "Whenever you get to it" },
              { value: "normal", label: "Normal", description: "It affects my work" },
              { value: "high", label: "High — I'm blocked", description: "I can't continue without help" },
            ]}
          />
          <div className="flex gap-2">
            <button type="button" onClick={onCancel} className="btn-ghost px-4 py-2 text-sm">Cancel</button>
            <button type="button" disabled={busy} onClick={submit} className="btn-primary px-4 py-2 text-sm disabled:opacity-50">
              <Send className="size-4" /> {busy ? "Sending…" : "Send request"}
            </button>
          </div>
        </div>
        {isBug && <p className="text-[11px] text-slate">To help us reproduce it, your browser and current page are attached for our team (nothing else).</p>}
      </div>
    </div>
  );
}

function TicketThread({ id, categories, onBack }: { id: string; categories: Record<string, string>; onBack: () => void }) {
  const [data, setData] = useState<{ ticket: SupportTicket; messages: SupportMessage[] } | null>(null);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    support.get(id).then(setData).catch((e) => setError((e as Error).message));
  }, [id]);

  const send = async () => {
    if (!reply.trim()) return;
    setBusy(true);
    setError(null);
    try {
      setData(await support.reply(id, reply.trim()));
      setReply("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const setStatus = async (status: "closed") => {
    setBusy(true);
    try {
      setData(await support.setStatus(id, status));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!data) return <p className="text-sm text-slate">{error ?? "Loading…"}</p>;
  const t = data.ticket;
  const closed = t.status === "closed" || t.status === "resolved";

  return (
    <div>
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-sm text-slate hover:text-white">
        <ArrowLeft className="size-4" /> All requests
      </button>
      <div className="mt-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-white">{t.subject}</h1>
          <p className="mt-1 text-xs text-slate">#{t.ref} · {categories[t.category] ?? t.category} · opened {timeAgo(t.createdAt)}</p>
        </div>
        <span className={cn("rounded-full px-2.5 py-1 text-[11px] font-medium", STATUS[t.status].cls)}>{STATUS[t.status].label}</span>
      </div>

      <ol className="mt-6 space-y-3">
        {data.messages.map((m) => (
          <li key={m.id} className={cn("rounded-2xl border p-4", m.author === "staff" ? "border-pink/30 bg-pink/[0.06]" : "border-line bg-white/[0.02]")}>
            <p className="text-xs text-slate">
              <span className={cn("font-semibold", m.author === "staff" ? "text-pink" : "text-white")}>{m.author === "staff" ? m.authorName || "Codaq Support" : "You"}</span> · {timeAgo(m.createdAt)}
            </p>
            <p className="mt-2 text-sm whitespace-pre-wrap text-slate-2 select-text">{m.body}</p>
          </li>
        ))}
      </ol>

      {error && <p className="mt-4 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-[#ffb3c1]">{error}</p>}

      {closed ? (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line p-4">
          <p className="text-sm text-slate">This request is {t.status === "resolved" ? "resolved" : "closed"}, so it can&apos;t be replied to or reopened. Still need help? Start a new request.</p>
          <button type="button" onClick={onBack} className="btn-outline px-3 py-1.5 text-xs">New request</button>
        </div>
      ) : (
        <div className="card mt-6 p-4">
          <textarea value={reply} rows={4} maxLength={8000} onChange={(e) => setReply(e.target.value)} placeholder="Add a reply…" className={cn(field, "resize-y select-text")} />
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <button type="button" disabled={busy} onClick={() => void setStatus("closed")} className="btn-ghost px-3 py-1.5 text-xs">
              <CheckCircle2 className="size-4" /> My issue is solved — close
            </button>
            <button type="button" disabled={busy || !reply.trim()} onClick={send} className="btn-primary px-4 py-2 text-sm disabled:opacity-50">
              <Send className="size-4" /> Send reply
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
