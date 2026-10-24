"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { ArrowLeft, Loader2 } from "lucide-react";
import { Alert, cn } from "@codaq/ui";
import { SEVERITIES, Severity } from "@/components/cases";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, inputClass, Loading, Pill, Td, Table, useLoad, when } from "@/components/ui";
import { adminApi, can, type CaseDetail, type CaseEvent, type CaseSeverity } from "@/lib/admin-api";

function describe(e: CaseEvent): string {
  switch (e.kind) {
    case "created":
      return "opened the case";
    case "note":
      return "added a note";
    case "status":
      return `changed status ${e.from ?? "—"} → ${e.to ?? "—"}`;
    case "severity":
      return `changed severity ${e.from ?? "—"} → ${e.to ?? "—"}`;
    case "assignee":
      return e.to ? `assigned it to ${e.to}` : "unassigned it";
    case "link":
      return `linked ticket #${e.ticket}`;
    default:
      return e.kind;
  }
}

function CaseView() {
  const id = useSearchParams().get("id") ?? "";
  const { staff } = useStaff();
  const allowed = can.readCases(staff.role);
  const canWrite = can.writeCases(staff.role);
  const { data, setData, error, loading } = useLoad(() => (allowed && id ? adminApi.case(id) : Promise.resolve(null)), [allowed, id]);
  const [note, setNote] = useState("");
  const [resolution, setResolution] = useState<string | null>(null);
  const [ticket, setTicket] = useState("");
  const [busy, setBusy] = useState(false);
  const [actError, setActError] = useState<string | null>(null);

  const act = async (fn: () => Promise<CaseDetail>, after?: () => void) => {
    setBusy(true);
    setActError(null);
    try {
      setData(await fn());
      after?.();
    } catch (e) {
      setActError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const back = (
    <Link href="/cases" className="btn-ghost px-2.5 py-1.5 text-xs">
      <ArrowLeft className="size-3.5" /> All cases
    </Link>
  );

  if (!allowed) {
    return (
      <Shell title="Case">
        <Alert kind="info">Your role doesn&apos;t include cases.</Alert>
      </Shell>
    );
  }

  const c = data?.case;
  const done = c?.status === "solved" || c?.status === "closed";
  return (
    <Shell title={c ? `#${c.ref} · ${c.title}` : "Case"} actions={back}>
      <ErrorNote error={error ?? (!id ? "No case selected." : null)} />
      <Loading show={!data && loading}>
        {data && c && (
          <div className="space-y-4">
            {actError && <Alert>{actError}</Alert>}
            <div className="flex flex-wrap items-center gap-2">
              <Pill value={c.status} />
              <Severity value={c.severity} />
              <span className="text-xs text-slate">
                {c.assignee ? `Assigned to ${c.assignee}` : "Unassigned"} · opened by {c.createdBy} {when(c.createdAt)}
              </span>
            </div>
            {c.status === "solved" && c.resolution && (
              <Alert kind="success">
                Solved{c.solvedBy ? ` by ${c.solvedBy}` : ""}
                {c.solvedAt ? ` ${when(c.solvedAt)}` : ""}: {c.resolution}
              </Alert>
            )}

            <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
              <div className="space-y-4">
                <Card title="Description">
                  <p className="p-4 text-sm whitespace-pre-wrap text-slate-2">{c.description}</p>
                </Card>

                <Card title={`Timeline (${data.timeline.length})`}>
                  <ol className="divide-y divide-line-soft">
                    {data.timeline.map((e, i) => (
                      <li key={`${e.at}-${i}`} className={cn("px-4 py-3", e.kind === "note" && "bg-white/[0.02]")}>
                        <p className="text-[11px] text-slate">
                          <span className="font-semibold text-white">{e.by}</span> {describe(e)} · {when(e.at)}
                        </p>
                        {e.text && e.kind !== "created" && <p className="mt-1.5 text-sm whitespace-pre-wrap text-slate-2">{e.text}</p>}
                      </li>
                    ))}
                  </ol>
                  {canWrite ? (
                    <div className="border-t border-line-soft p-4">
                      <label className="block">
                        <span className="sr-only">Add a note</span>
                        <textarea value={note} rows={3} maxLength={8000} onChange={(e) => setNote(e.target.value)} placeholder="Add a note: what you found, what you tried…" className={cn(inputClass, "resize-y")} />
                      </label>
                      <div className="mt-2 flex justify-end">
                        <button
                          type="button"
                          disabled={busy || !note.trim()}
                          onClick={() => act(() => adminApi.addCaseNote(id, note.trim()), () => setNote(""))}
                          className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50"
                        >
                          {busy && <Loader2 className="size-3.5 animate-spin" />} Add note
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="border-t border-line-soft px-4 py-3 text-[11px] text-slate">Read-only: your role can view but not change cases.</p>
                  )}
                </Card>
              </div>

              <div className="space-y-4">
                {canWrite && (
                  <Card title="Actions">
                    <div className="space-y-3 p-4">
                      <div className="flex flex-wrap gap-2">
                        {c.status === "open" && (
                          <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateCase(id, { status: "investigating" }))} className="btn-outline px-2.5 py-1.5 text-xs">
                            Start investigating
                          </button>
                        )}
                        {!done && resolution === null && (
                          <button type="button" disabled={busy} onClick={() => setResolution("")} className="rounded-md border border-success/40 px-2.5 py-1.5 text-xs text-success hover:bg-success/10">
                            Mark solved
                          </button>
                        )}
                        {c.status !== "closed" && (
                          <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateCase(id, { status: "closed" }))} className="btn-ghost px-2.5 py-1.5 text-xs">
                            Close
                          </button>
                        )}
                        {done && (
                          <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateCase(id, { status: "open" }))} className="btn-ghost px-2.5 py-1.5 text-xs">
                            Reopen
                          </button>
                        )}
                        {c.assignee === staff.email ? (
                          <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateCase(id, { unassign: true }))} className="btn-ghost px-2.5 py-1.5 text-xs">
                            Unassign
                          </button>
                        ) : (
                          <button type="button" disabled={busy} onClick={() => act(() => adminApi.updateCase(id, { assignToMe: true }))} className="btn-ghost px-2.5 py-1.5 text-xs">
                            Assign to me
                          </button>
                        )}
                      </div>

                      {resolution !== null && (
                        <div className="rounded-lg border border-success/30 p-3">
                          <label className="block">
                            <span className="text-xs font-medium text-slate-2">What was wrong and what fixed it?</span>
                            <textarea value={resolution} rows={3} maxLength={4000} autoFocus onChange={(e) => setResolution(e.target.value)} className={cn(inputClass, "mt-1.5")} />
                          </label>
                          <div className="mt-2 flex justify-end gap-2">
                            <button type="button" className="btn-ghost px-3 py-1.5 text-xs" disabled={busy} onClick={() => setResolution(null)}>
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={busy || resolution.trim().length < 4}
                              onClick={() => act(() => adminApi.updateCase(id, { status: "solved", resolution: resolution.trim() }), () => setResolution(null))}
                              className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50"
                            >
                              Mark solved
                            </button>
                          </div>
                        </div>
                      )}

                      <label className="block">
                        <span className="text-[11px] text-slate">Severity</span>
                        <select
                          value={c.severity}
                          disabled={busy}
                          onChange={(e) => act(() => adminApi.updateCase(id, { severity: e.target.value as CaseSeverity }))}
                          className={cn(inputClass, "mt-1 py-1.5 text-xs capitalize")}
                        >
                          {SEVERITIES.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                      </label>

                      <form
                        className="flex gap-2"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (ticket.trim()) void act(() => adminApi.updateCase(id, { linkTicketId: ticket.trim() }), () => setTicket(""));
                        }}
                      >
                        <label className="min-w-0 flex-1">
                          <span className="sr-only">Ticket ID to link</span>
                          <input value={ticket} maxLength={64} onChange={(e) => setTicket(e.target.value)} placeholder="Link a ticket by ID" className={cn(inputClass, "py-1.5 font-mono text-xs")} />
                        </label>
                        <button type="submit" disabled={busy || !ticket.trim()} className="btn-outline shrink-0 px-3 py-1.5 text-xs">
                          Link
                        </button>
                      </form>
                    </div>
                  </Card>
                )}

                <Card title={`Customers (${c.customers.length})`}>
                  <ul className="divide-y divide-line-soft">
                    {c.customers.length === 0 && <li className="px-4 py-4 text-center text-xs text-slate">None linked.</li>}
                    {c.customers.map((u) => (
                      <li key={u.sub} className="px-4 py-2.5 text-xs">
                        <Link href={`/users/view?sub=${encodeURIComponent(u.sub)}`} className="text-white hover:text-accent-300">
                          {u.email}
                        </Link>
                        {u.customerId && <p className="font-mono text-[11px] text-slate">{u.customerId}</p>}
                      </li>
                    ))}
                  </ul>
                </Card>

                <Card title={`Tickets (${c.tickets.length})`}>
                  <Table head={["Ref", "Subject"]} empty={c.tickets.length === 0 && "None linked."} minWidth={280}>
                    {c.tickets.map((t) => (
                      <tr key={t.id}>
                        <Td mono>
                          <Link href={`/support?ticket=${encodeURIComponent(t.id)}`} className="text-accent-300 hover:underline">
                            #{t.ref}
                          </Link>
                        </Td>
                        <Td className="max-w-[200px] truncate text-xs">{t.subject}</Td>
                      </tr>
                    ))}
                  </Table>
                </Card>
              </div>
            </div>
          </div>
        )}
      </Loading>
    </Shell>
  );
}

export default function CaseViewPage() {
  return (
    <Suspense>
      <CaseView />
    </Suspense>
  );
}
