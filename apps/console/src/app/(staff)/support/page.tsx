"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Briefcase, Loader2 } from "lucide-react";
import { Alert, cn } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, inputClass, Loading, Pill, Table, Tabs, Td, useLoad, when } from "@/components/ui";
import { adminApi, can, type Ticket, type TicketMessage } from "@/lib/admin-api";

const TABS = [
  { id: "live", label: "Live chats" },
  { id: "open", label: "Needs reply" },
  { id: "pending_customer", label: "Waiting on customer" },
  { id: "resolved", label: "Resolved" },
  { id: "closed", label: "Closed" },
  { id: "all", label: "All" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const PRIORITY_TONE: Record<string, string> = { urgent: "text-danger", high: "text-warning", normal: "text-slate-2", low: "text-slate" };

export default function SupportInboxPage() {
  return (
    <Suspense>
      <SupportInbox />
    </Suspense>
  );
}

function SupportInbox() {
  const { staff } = useStaff();
  const router = useRouter();
  // Bug-report emails link to /support?ticket=<id>.
  const fromUrl = useSearchParams().get("ticket");
  const allowed = can.readSupport(staff.role);
  const [tab, setTab] = useState<Tab>("open");
  const [selected, setSelected] = useState<string | null>(fromUrl);
  // Live chats refresh every few seconds so a new conversation shows up while you watch.
  const { data, error, loading, refresh } = useLoad(
    () => (allowed ? adminApi.tickets(tab === "all" ? {} : tab === "live" ? { channel: "live" } : { status: tab }) : Promise.resolve(null)),
    [allowed, tab],
    tab === "live" ? 4000 : undefined,
  );

  if (!allowed) {
    return (
      <Shell title="Support inbox">
        <Alert kind="info">Your role doesn&apos;t include the support inbox.</Alert>
      </Shell>
    );
  }

  return (
    <Shell title="Support inbox">
      <ErrorNote error={error} />
      {selected ? (
        <TicketView
          key={selected}
          id={selected}
          canWrite={can.writeSupport(staff.role)}
          canCase={can.writeCases(staff.role)}
          onBack={() => {
            setSelected(null);
            if (fromUrl) router.replace("/support");
            void refresh();
          }}
        />
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <Tabs value={tab} options={TABS as unknown as { id: Tab; label: string }[]} onChange={setTab} />
            <button type="button" className="text-xs text-accent-300 hover:underline" onClick={() => void refresh()}>Refresh</button>
          </div>
          <Loading show={!data && loading}>
            {data && (
              <Card title={`${TABS.find((t) => t.id === tab)?.label} (${data.tickets.length})`}>
                <Table head={["Ref", "Subject", "Customer", "Category", "Priority", "Status", "Updated"]} empty={data.tickets.length === 0 && "Nothing here."} minWidth={900}>
                  {data.tickets.map((t) => (
                    <tr key={t.id} className="cursor-pointer hover:bg-white/[0.03]" onClick={() => setSelected(t.id)}>
                      <Td className="font-mono text-xs">#{t.ref}</Td>
                      <Td className="max-w-[280px] truncate text-white">{t.channel === "live" && <span className="mr-2 rounded bg-success/20 px-1.5 py-0.5 text-[10px] font-semibold text-success">LIVE</span>}{t.subject}{t.lastAuthor === "customer" && t.status === "open" && <span className="ml-2 inline-block size-1.5 rounded-full bg-accent align-middle" title="Customer is waiting" />}</Td>
                      <Td className="text-xs">{t.email}</Td>
                      <Td className="text-xs">{t.category}</Td>
                      <Td className={cn("text-xs font-medium capitalize", PRIORITY_TONE[t.priority])}>{t.priority}</Td>
                      <Td><Pill value={t.status.replace("_", " ")} /></Td>
                      <Td className="text-xs text-slate">{when(t.updatedAt)}</Td>
                    </tr>
                  ))}
                </Table>
              </Card>
            )}
          </Loading>
        </div>
      )}
    </Shell>
  );
}

function TicketView({ id, canWrite, canCase, onBack }: { id: string; canWrite: boolean; canCase: boolean; onBack: () => void }) {
  const router = useRouter();
  const [opening, setOpening] = useState(false);
  const [data, setData] = useState<{ ticket: Ticket; messages: TicketMessage[] } | null>(null);
  const [reply, setReply] = useState("");
  const [internal, setInternal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    adminApi.ticket(id).then(setData).catch((e) => setError((e as Error).message));
  }, [id]);
  // Live chat: new customer messages appear within a few seconds, no refresh needed.
  const live = data?.ticket.channel === "live" && data.ticket.status !== "closed";
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => void adminApi.ticket(id).then((d) => setData((cur) => (cur && cur.messages.length === d.messages.length && cur.ticket.status === d.ticket.status ? cur : d))).catch(() => undefined), 3000);
    return () => clearInterval(timer);
  }, [id, live]);

  const act = async (fn: () => Promise<{ ticket: Ticket; messages: TicketMessage[] }>) => {
    setBusy(true);
    setError(null);
    try {
      setData(await fn());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!data) return <p className="text-sm text-slate">{error ?? "Loading…"}</p>;
  const t = data.ticket;

  const openCase = async () => {
    setOpening(true);
    setError(null);
    try {
      const first = data.messages.find((m) => m.author === "customer" && !m.internal)?.body.trim();
      const { case: c } = await adminApi.createCase({
        title: t.subject.length >= 4 ? t.subject.slice(0, 160) : `Ticket #${t.ref}: ${t.subject}`,
        description: (first && first.length >= 4 ? first : t.subject).slice(0, 8000).padEnd(4, "."),
        severity: t.priority === "urgent" ? "high" : "medium",
        ticketId: t.id,
      });
      router.push(`/cases/view?id=${encodeURIComponent(c.id)}`);
    } catch (e) {
      setError((e as Error).message);
      setOpening(false);
    }
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={onBack} className="text-xs text-accent-300 hover:underline">← Back to inbox</button>
        {canCase && (
          <button type="button" disabled={opening} onClick={() => void openCase()} className="btn-outline px-3 py-1.5 text-xs" title="Start an investigation case linked to this ticket">
            {opening ? <Loader2 className="size-3.5 animate-spin" /> : <Briefcase className="size-3.5" />} Open a case
          </button>
        )}
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      <div className="grid gap-4 xl:grid-cols-[1fr_300px]">
        <Card title={`#${t.ref} · ${t.subject}${live ? " · live" : ""}`}>
          <ol className="divide-y divide-line-soft">
            {data.messages.map((m) => (
              <li key={m.id} className={cn("px-4 py-3", m.internal && "bg-warning/[0.06]")}>
                <p className="text-[11px] text-slate">
                  <span className={cn("font-semibold", m.author === "staff" ? "text-accent-300" : "text-white")}>{m.author === "staff" ? m.authorName : t.email}</span>
                  {m.internal && <span className="ml-2 rounded bg-warning/20 px-1.5 py-0.5 text-[10px] font-semibold text-warning">INTERNAL NOTE</span>} · {when(m.createdAt)}
                </p>
                <p className="mt-1.5 text-sm whitespace-pre-wrap text-slate-2">{m.body}</p>
                {m.context && <pre className="mt-2 overflow-x-auto rounded-md border border-line-soft bg-obsidian p-2 text-[11px] text-slate">{m.context}</pre>}
              </li>
            ))}
          </ol>
          {canWrite ? (
            <div className="border-t border-line-soft p-4">
              <textarea value={reply} rows={4} maxLength={8000} onChange={(e) => setReply(e.target.value)} placeholder={internal ? "Internal note (customer won't see this)…" : t.channel === "live" ? "Reply in the live chat (the customer sees it within seconds)…" : "Reply to the customer (they'll get it by email)…"} className={cn(inputClass, "resize-y")} />
              <div className="mt-2 flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs text-slate-2">
                  <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Internal note
                </label>
                <button
                  type="button"
                  disabled={busy || !reply.trim()}
                  onClick={() => act(async () => { const r = await adminApi.replyTicket(id, reply.trim(), internal); setReply(""); return r; })}
                  className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50"
                >
                  {internal ? "Add note" : "Send reply"}
                </button>
              </div>
            </div>
          ) : (
            <p className="border-t border-line-soft px-4 py-3 text-[11px] text-slate">Read-only: your role can view but not reply to tickets.</p>
          )}
        </Card>

        <Card title="Details">
          <dl className="space-y-2.5 p-4 text-xs">
            <div className="flex justify-between gap-2"><dt className="text-slate">Customer</dt><dd className="truncate text-white"><Link href={`/users/view?sub=${encodeURIComponent(t.sub)}`} className="hover:underline">{t.email}</Link></dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate">Category</dt><dd className="text-white">{t.category}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate">Status</dt><dd><Pill value={t.status.replace("_", " ")} /></dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate">Assignee</dt><dd className="truncate text-white">{t.assignee ?? "Unassigned"}</dd></div>
            {t.projectId && <div className="flex justify-between gap-2"><dt className="text-slate">Project</dt><dd className="truncate font-mono text-white">{t.projectId.slice(0, 10)}…</dd></div>}
            <div className="flex justify-between gap-2"><dt className="text-slate">Opened</dt><dd className="text-white">{when(t.createdAt)}</dd></div>
          </dl>
          {canWrite && (
            <div className="space-y-3 border-t border-line-soft p-4">
              <label className="block">
                <span className="text-[11px] text-slate">Priority</span>
                <select value={t.priority} disabled={busy} onChange={(e) => act(() => adminApi.updateTicket(id, { priority: e.target.value }))} className={cn(inputClass, "mt-1 py-1.5 text-xs")}>
                  {["low", "normal", "high", "urgent"].map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </label>
              <div className="flex flex-wrap gap-2">
                {t.assignee ? (
                  <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateTicket(id, { unassign: true }))} className="btn-ghost px-2 py-1 text-xs">Unassign</button>
                ) : (
                  <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateTicket(id, { assignToMe: true }))} className="btn-ghost px-2 py-1 text-xs">Assign to me</button>
                )}
                {t.status !== "resolved" && t.status !== "closed" && (
                  <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateTicket(id, { status: "resolved" }))} className="rounded-md border border-success/40 px-2 py-1 text-xs text-success hover:bg-success/10">Mark resolved</button>
                )}
                {t.status === "closed" || t.status === "resolved" ? (
                  <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateTicket(id, { status: "open" }))} className="btn-ghost px-2 py-1 text-xs">Reopen</button>
                ) : (
                  <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateTicket(id, { status: "closed" }))} className="btn-ghost px-2 py-1 text-xs">Close</button>
                )}
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
