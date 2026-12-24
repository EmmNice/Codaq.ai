"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Briefcase, Loader2, Sparkles } from "lucide-react";
import { Alert, cn } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, day, ErrorNote, inputClass, Loading, Pill, ReasonDialog, Table, Tabs, Td, usd, useLoad, when } from "@/components/ui";
import { DEPARTMENT_LABELS, DEPARTMENTS, type Department } from "@codaq/core";
import { adminApi, can, type Assignee, type Investigation, type TicketCustomer, type TicketDetail } from "@/lib/admin-api";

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
  // Queue: everyone's, one department's, or only tickets assigned to me. Starts on my department.
  const myDeps = staff.departments ?? [];
  const [queue, setQueue] = useState<string>(myDeps.length === 1 ? myDeps[0]! : "all");
  const filter = { ...(queue === "mine" ? { mine: "1" as const } : queue !== "all" ? { department: queue } : {}) };
  // Live chats refresh every few seconds so a new conversation shows up while you watch.
  const { data, error, loading, refresh } = useLoad(
    () => (allowed ? adminApi.tickets(tab === "all" ? filter : tab === "live" ? { ...filter, channel: "live" } : { ...filter, status: tab }) : Promise.resolve(null)),
    [allowed, tab, queue],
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
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Tabs value={tab} options={TABS as unknown as { id: Tab; label: string }[]} onChange={setTab} />
            <div className="flex items-center gap-3">
              <select aria-label="Queue" value={queue} onChange={(e) => setQueue(e.target.value)} className={cn(inputClass, "w-auto py-1.5 text-xs")}>
                <option value="all">All departments</option>
                <option value="mine">Assigned to me</option>
                {DEPARTMENTS.map((d) => (
                  <option key={d} value={d}>{DEPARTMENT_LABELS[d]}{myDeps.includes(d) ? " (yours)" : ""}</option>
                ))}
              </select>
              <button type="button" className="text-xs text-accent-300 hover:underline" onClick={() => void refresh()}>Refresh</button>
            </div>
          </div>
          <Loading show={!data && loading}>
            {data && (
              <Card title={`${TABS.find((t) => t.id === tab)?.label} (${data.tickets.length})`}>
                <Table head={["Ref", "Subject", "Customer", "Department", "Assignee", "Priority", "Status", "Updated"]} empty={data.tickets.length === 0 && "Nothing here."} minWidth={1040}>
                  {data.tickets.map((t) => (
                    <tr key={t.id} className="cursor-pointer hover:bg-white/[0.03]" onClick={() => setSelected(t.id)}>
                      <Td className="font-mono text-xs">#{t.ref}</Td>
                      <Td className="max-w-[280px] truncate text-white">{t.channel === "live" && <span className="mr-2 rounded bg-success/20 px-1.5 py-0.5 text-[10px] font-semibold text-success">LIVE</span>}{t.subject}{t.lastAuthor === "customer" && t.status === "open" && <span className="ml-2 inline-block size-1.5 rounded-full bg-accent align-middle" title="Customer is waiting" />}</Td>
                      <Td className="text-xs">{t.email}</Td>
                      <Td className="text-xs">{t.department ? DEPARTMENT_LABELS[t.department] : t.category}</Td>
                      <Td className="text-xs text-slate-2">{t.assigneeName ?? t.assignee ?? <span className="text-slate">Unassigned</span>}</Td>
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
  const { staff } = useStaff();
  const router = useRouter();
  const [opening, setOpening] = useState(false);
  const [data, setData] = useState<TicketDetail | null>(null);
  const [handover, setHandover] = useState(false);
  const [override, setOverride] = useState<"take" | "release" | null>(null);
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

  // While an AI investigation runs, follow its progress; the finished note appears in the thread.
  const investigating = data?.investigation?.status === "running";
  useEffect(() => {
    if (!investigating) return;
    const timer = setInterval(() => void adminApi.ticket(id).then(setData).catch(() => undefined), 3000);
    return () => clearInterval(timer);
  }, [id, investigating]);
  const investigate = async () => {
    setError(null);
    try {
      const r = await adminApi.investigateTicket(id);
      setData((cur) => (cur ? { ...cur, investigation: r.investigation } : cur));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const act = async (fn: () => Promise<TicketDetail>) => {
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
  // Only the staff member who has taken the case writes to the customer.
  const takenByMe = t.assigneeSub ? t.assigneeSub === staff.sub : Boolean(t.assignee) && t.assignee === staff.email;
  const held = Boolean(t.assigneeSub || t.assignee);
  const holder = t.assigneeName ?? t.assignee;
  // A case someone else holds stays theirs until they release or hand it over; supervisors can reassign with a reason.
  const supervisor = can.manageStaff(staff.role);
  const mayManage = !held || takenByMe || supervisor;
  const finished = t.status === "resolved" || t.status === "closed";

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
          {canWrite && finished && (
            <div className="border-t border-line-soft bg-white/[0.03] px-4 py-3 text-xs text-slate-2">
              This case is {t.status}, so nobody can reply to the customer. Reopen it (Details) if they really need another answer; internal notes are still allowed.
            </div>
          )}
          {canWrite && !finished && !takenByMe && (
            <div className="flex flex-wrap items-center gap-3 border-t border-line-soft bg-accent/[0.06] px-4 py-3">
              <p className="min-w-0 flex-1 text-xs text-slate-2">
                {held ? (
                  <>
                    <span className="text-white">{holder}</span> is handling this case. It stays theirs until they release it or hand it to you. You can still add internal notes.
                  </>
                ) : (
                  "Take this case to reply to the customer. The customer will see your first name."
                )}
              </p>
              {!held ? (
                <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateTicket(id, { assignToMe: true }))} className="btn-primary px-3 py-1.5 text-xs">
                  Take the case
                </button>
              ) : supervisor ? (
                <button type="button" disabled={busy} onClick={() => setOverride("take")} className="btn-outline px-3 py-1.5 text-xs" title="Supervisor: reassign with a reason (recorded)">
                  Reassign to me (supervisor)
                </button>
              ) : null}
            </div>
          )}
          {canWrite ? (
            <div className="border-t border-line-soft p-4">
              <textarea value={reply} rows={4} maxLength={8000} disabled={(!takenByMe || finished) && !internal} onChange={(e) => setReply(e.target.value)} placeholder={internal ? "Internal note (customer won't see this)…" : finished ? "This case is finished. Reopen it to reply (or tick Internal note)" : !takenByMe ? "Take the case to reply to the customer (or tick Internal note to leave a note)" : t.channel === "live" ? "Reply in the live chat (the customer sees it within seconds)…" : "Reply to the customer (they'll get it by email)…"} className={cn(inputClass, "resize-y")} />
              <div className="mt-2 flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs text-slate-2">
                  <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Internal note
                </label>
                <button
                  type="button"
                  disabled={busy || !reply.trim() || ((!takenByMe || finished) && !internal)}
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

        <div className="space-y-4">
        {data.supportAgent && data.customer && canWrite && (
          <InvestigationCard
            inv={data.investigation ?? null}
            onStart={() => void investigate()}
            canReply={takenByMe && !finished}
            onUseDraft={(text) => {
              setReply(text);
              setInternal(false);
            }}
          />
        )}
        {data.customer && <CustomerCard c={data.customer} />}
        <Card title="Details">
          <dl className="space-y-2.5 p-4 text-xs">
            <div className="flex justify-between gap-2"><dt className="text-slate">Customer</dt><dd className="truncate text-white"><Link href={`/users/view?sub=${encodeURIComponent(t.sub)}`} className="hover:underline">{t.email}</Link></dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate">Category</dt><dd className="text-white">{t.category}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate">Department</dt><dd className="text-white">{t.department ? DEPARTMENT_LABELS[t.department] : "—"}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate">Status</dt><dd><Pill value={t.status.replace("_", " ")} /></dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate">Assignee</dt><dd className="truncate text-white">{t.assigneeName ?? t.assignee ?? "Unassigned"}</dd></div>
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
                {takenByMe ? (
                  <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateTicket(id, { unassign: true }))} className="btn-ghost px-2 py-1 text-xs" title="Make it available for someone else">Release case</button>
                ) : !held ? (
                  <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateTicket(id, { assignToMe: true }))} className="btn-ghost px-2 py-1 text-xs">Take the case</button>
                ) : supervisor ? (
                  <button type="button" disabled={busy} onClick={() => setOverride("release")} className="btn-ghost px-2 py-1 text-xs">Release (supervisor)</button>
                ) : null}
                {mayManage && <button type="button" disabled={busy} onClick={() => setHandover((v) => !v)} className="rounded-md border border-accent/40 px-2 py-1 text-xs text-accent-300 hover:bg-accent/10">Hand over…</button>}
                {t.status !== "resolved" && t.status !== "closed" && (
                  <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateTicket(id, { status: "resolved" }))} className="rounded-md border border-success/40 px-2 py-1 text-xs text-success hover:bg-success/10">Mark resolved</button>
                )}
                {t.status === "closed" || t.status === "resolved" ? (
                  <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateTicket(id, { status: "open" }))} className="btn-ghost px-2 py-1 text-xs">Reopen</button>
                ) : (
                  <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateTicket(id, { status: "closed" }))} className="btn-ghost px-2 py-1 text-xs">Close</button>
                )}
              </div>
              {handover && (
                <Handover
                  current={t.department}
                  busy={busy}
                  onCancel={() => setHandover(false)}
                  onSubmit={(b) =>
                    act(async () => {
                      const r = await adminApi.transferTicket(id, b);
                      setHandover(false);
                      return r;
                    })
                  }
                />
              )}
            </div>
          )}
          <History events={data.events ?? []} />
          <ReasonDialog
            open={Boolean(override)}
            title={override === "take" ? `Reassign this case to yourself?` : "Release this case?"}
            description={`${data.ticket.assigneeName ?? data.ticket.assignee ?? "Someone"} is handling it. As a supervisor you can ${override === "take" ? "take it" : "release it"}; your reason is recorded in the history and audit log.`}
            confirmLabel={override === "take" ? "Reassign to me" : "Release"}
            onClose={() => setOverride(null)}
            onConfirm={async (reason) => {
              await act(() => adminApi.updateTicket(id, override === "take" ? { assignToMe: true, overrideReason: reason } : { unassign: true, overrideReason: reason }));
              setOverride(null);
            }}
          />
        </Card>
        </div>
      </div>
    </div>
  );
}

/** Hand the ticket to another department, or to a person in it, with a note on what's been done. */
function Handover({ current, busy, onCancel, onSubmit }: { current?: Department; busy: boolean; onCancel: () => void; onSubmit: (b: { department: Department; assigneeSub?: string; note: string }) => void }) {
  const [people, setPeople] = useState<Assignee[] | null>(null);
  const [department, setDepartment] = useState<Department>(current && current !== "support" ? current : "technical");
  const [assigneeSub, setAssigneeSub] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    adminApi.assignees().then((r) => setPeople(r.assignees)).catch(() => setPeople([]));
  }, []);
  const inDept = (people ?? []).filter((p) => !p.departments.length || p.departments.includes(department));
  return (
    <div className="space-y-2.5 rounded-lg border border-line-soft bg-obsidian/60 p-3">
      <p className="text-xs font-medium text-white">Hand over this ticket</p>
      <label className="block">
        <span className="text-[11px] text-slate">To department</span>
        <select value={department} onChange={(e) => (setDepartment(e.target.value as Department), setAssigneeSub(""))} className={cn(inputClass, "mt-1 py-1.5 text-xs")}>
          {DEPARTMENTS.map((d) => <option key={d} value={d}>{DEPARTMENT_LABELS[d]}</option>)}
        </select>
      </label>
      <label className="block">
        <span className="text-[11px] text-slate">To a person (optional)</span>
        <select value={assigneeSub} onChange={(e) => setAssigneeSub(e.target.value)} className={cn(inputClass, "mt-1 py-1.5 text-xs")}>
          <option value="">{people ? `The ${DEPARTMENT_LABELS[department]} queue` : "Loading…"}</option>
          {inDept.map((p) => <option key={p.sub} value={p.sub}>{p.name}{p.title ? ` · ${p.title}` : ""}</option>)}
        </select>
      </label>
      <label className="block">
        <span className="text-[11px] text-slate">Hand-over note (what&apos;s happened, what they need to do)</span>
        <textarea value={note} rows={3} maxLength={2000} onChange={(e) => setNote(e.target.value)} className={cn(inputClass, "mt-1 resize-y text-xs")} />
      </label>
      <div className="flex gap-2">
        <button type="button" disabled={busy || note.trim().length < 3} onClick={() => onSubmit({ department, assigneeSub: assigneeSub || undefined, note: note.trim() })} className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50">
          Hand over
        </button>
        <button type="button" onClick={onCancel} className="btn-ghost px-2 py-1.5 text-xs">Cancel</button>
      </div>
    </div>
  );
}

const EVENT_TEXT: Record<string, string> = { assigned: "took it", unassigned: "unassigned it", transferred: "handed it over", status: "changed the status", priority: "changed the priority" };

/** Who did what on this ticket, newest last. */
function History({ events }: { events: NonNullable<TicketDetail["events"]> }) {
  if (!events.length) return null;
  return (
    <div className="border-t border-line-soft p-4">
      <p className="text-[11px] font-medium text-slate-2">History</p>
      <ol className="mt-2 space-y-2.5">
        {events.map((e) => (
          <li key={e.id} className="text-[11px] text-slate">
            <span className="text-white">{e.byName}</span> {EVENT_TEXT[e.kind] ?? e.kind}
            {e.from || e.to ? <span>: {e.from ?? "—"} → {e.to ?? "—"}</span> : null}
            <span className="block text-slate">{when(e.createdAt)}</span>
            {e.note && <span className="mt-1 block rounded bg-white/[0.04] p-2 whitespace-pre-wrap text-slate-2">{e.note}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Who the agent is helping: the account at a glance, next to the conversation. */
function CustomerCard({ c }: { c: TicketCustomer }) {
  const rows: [string, React.ReactNode][] = [
    ["Name", c.name ?? "—"],
    ["Email", c.email],
    ["Username", c.username ? `@${c.username}` : "—"],
    ["Customer ID", c.customerId ? <span className="font-mono">{c.customerId}</span> : "—"],
    ["Plan", c.subscription ? `${c.plan} · ${c.subscription.interval}ly · ${c.subscription.renews ? "renews" : "ends"} ${day(c.subscription.periodEnd)}` : c.plan],
    ["Account", <Pill key="s" value={c.status} />],
    ["Credit", usd(c.balanceMicro)],
    ["Projects", c.projects ?? "—"],
    ["Other requests", c.otherTickets > 1 ? `${c.otherTickets - 1} more` : "None"],
    ["Customer since", day(c.createdAt)],
  ];
  return (
    <Card title="Customer">
      <dl className="space-y-2 p-4 text-xs">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3">
            <dt className="shrink-0 text-slate">{k}</dt>
            <dd className="min-w-0 truncate text-right text-white">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="border-t border-line-soft px-4 py-2.5">
        <Link href={`/users/view?sub=${encodeURIComponent(c.sub)}`} className="text-xs text-accent-300 hover:underline">Open full customer record →</Link>
      </div>
    </Card>
  );
}

/** The support agent: an AI look into the customer's account, with a reply staff can edit and send. */
function InvestigationCard({ inv, onStart, canReply, onUseDraft }: { inv: Investigation | null; onStart: () => void; canReply: boolean; onUseDraft: (text: string) => void }) {
  const running = inv?.status === "running";
  const r = inv && inv.status === "done" ? inv.result : undefined;
  return (
    <Card
      title="AI investigation"
      actions={
        <button type="button" className="btn-outline px-3 py-1 text-xs" disabled={running} onClick={onStart}>
          {running ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
          {running ? "Investigating…" : inv ? "Investigate again" : "Investigate"}
        </button>
      }
    >
      {!inv && <p className="text-sm text-slate">Looks into the account (plan, credit, billing, projects, recent tasks, deploys, restrictions, earlier requests) and drafts a reply. Read-only: it changes nothing.</p>}
      {running && (
        <div className="space-y-1 text-sm text-slate">
          <p>Started by {inv.byName}, {when(inv.startedAt)}.</p>
          {inv.steps.map((s) => (
            <p key={s}>✓ {s}</p>
          ))}
        </div>
      )}
      {inv?.status === "failed" && <Alert kind="error">{inv.error ?? "The investigation couldn't finish."}</Alert>}
      {r && (
        <div className="space-y-3 text-sm">
          <p className="text-white">{r.summary}</p>
          <div>
            <p className="text-xs font-medium uppercase text-slate">
              Likely cause <Pill value={`${r.confidence} confidence`} />
            </p>
            <p className="mt-1">{r.likelyCause}</p>
          </div>
          {r.evidence.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-slate">
              {r.evidence.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
          {r.proposedActions.length > 0 && (
            <div>
              <p className="text-xs font-medium uppercase text-slate">Proposed (not done; you decide)</p>
              <ul className="mt-1 space-y-1">
                {r.proposedActions.map((a) => (
                  <li key={a.action}>
                    <span className="text-white">{a.action}</span> <span className="text-slate">: {a.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {r.needsEngineering && <Alert kind="info">Looks like a platform bug: hand this over to Technical.</Alert>}
          {r.unverified.length > 0 && <p className="text-xs text-slate">Not verified: {r.unverified.join("; ")}</p>}
          <div>
            <p className="text-xs font-medium uppercase text-slate">Draft reply</p>
            <p className="mt-1 whitespace-pre-wrap rounded border border-line-soft p-2">{r.draftReply}</p>
            <button type="button" className="btn-primary mt-2 px-3 py-1 text-xs" disabled={!canReply} title={canReply ? undefined : "Take the case to reply"} onClick={() => onUseDraft(r.draftReply)}>
              Use as reply
            </button>
            {!canReply && <p className="mt-1 text-xs text-slate">Take the case to send a reply.</p>}
          </div>
          <p className="text-xs text-slate">
            By {inv?.byName}, {when(inv?.finishedAt ?? inv?.startedAt ?? "")}. Also saved as an internal note.
          </p>
        </div>
      )}
    </Card>
  );
}
