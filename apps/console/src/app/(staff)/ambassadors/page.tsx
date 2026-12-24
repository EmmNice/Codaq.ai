"use client";

import { useState } from "react";
import { Alert, cn } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, inputClass, Loading, Pill, ReasonDialog, Table, Tabs, Td, useLoad, when } from "@/components/ui";
import { adminApi, can, type AmbassadorApplication } from "@/lib/admin-api";

const TABS = [
  { id: "pending", label: "To review" },
  { id: "approved", label: "Approved" },
  { id: "rejected", label: "Rejected" },
  { id: "all", label: "All" },
] as const;
type Tab = (typeof TABS)[number]["id"];

/** Codaq Ambassador applications from the Community page: read, then approve or reject (emails the applicant). */
export default function AmbassadorsPage() {
  const { staff } = useStaff();
  const allowed = can.readSupport(staff.role);
  const [tab, setTab] = useState<Tab>("pending");
  const [open, setOpen] = useState<AmbassadorApplication | null>(null);
  const { data, error, loading, refresh } = useLoad(() => (allowed ? adminApi.ambassadors(tab === "all" ? {} : { status: tab }) : Promise.resolve(null)), [allowed, tab]);
  if (!allowed)
    return (
      <Shell title="Ambassadors">
        <Alert kind="info">Your role doesn&apos;t include community applications.</Alert>
      </Shell>
    );
  return (
    <Shell title="Ambassadors">
      <ErrorNote error={error} />
      {open ? (
        <Application app={open} canWrite={can.writeSupport(staff.role)} onBack={() => (setOpen(null), void refresh())} onChange={setOpen} />
      ) : (
        <div className="space-y-4">
          <Tabs value={tab} options={TABS as unknown as { id: Tab; label: string }[]} onChange={setTab} />
          <Loading show={!data && loading}>
            {data && (
              <Card title={`${TABS.find((t) => t.id === tab)?.label} (${data.applications.length})`}>
                <Table head={["Name", "Email", "Role", "Country", "Status", "Applied"]} empty={data.applications.length === 0 && "No applications here."} minWidth={760}>
                  {data.applications.map((a) => (
                    <tr key={a.sub} className="cursor-pointer hover:bg-white/[0.03]" onClick={() => setOpen(a)}>
                      <Td className="text-white">{a.fullName}</Td>
                      <Td className="text-xs">{a.email}</Td>
                      <Td className="text-xs capitalize">{a.role}</Td>
                      <Td className="text-xs">{a.country}</Td>
                      <Td><Pill value={a.status} /></Td>
                      <Td className="text-xs text-slate">{when(a.createdAt)}</Td>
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

function Application({ app, canWrite, onBack, onChange }: { app: AmbassadorApplication; canWrite: boolean; onBack: () => void; onChange: (a: AmbassadorApplication) => void }) {
  const [decision, setDecision] = useState<"approved" | "rejected" | null>(null);
  const [note, setNote] = useState("");
  const rows: [string, string][] = [
    ["What they're building", app.building],
    ["What they hope to achieve", app.goals],
    ["How Codaq can help", app.howCodaqHelps],
    ["Why they want to be an Ambassador", app.whyAmbassador],
    ["Their community / audience", app.community || "—"],
  ];
  return (
    <div className="space-y-4">
      <button type="button" onClick={onBack} className="text-xs text-accent-300 hover:underline">← All applications</button>
      <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
        <Card title={app.fullName}>
          <dl className="divide-y divide-line-soft">
            {rows.map(([k, v]) => (
              <div key={k} className="px-4 py-3">
                <dt className="text-[11px] font-medium text-slate">{k}</dt>
                <dd className="mt-1 text-sm whitespace-pre-wrap text-slate-2">{v}</dd>
              </div>
            ))}
            {app.links.length > 0 && (
              <div className="px-4 py-3">
                <dt className="text-[11px] font-medium text-slate">Links</dt>
                <dd className="mt-1 space-y-1 text-sm">
                  {app.links.map((l) => (
                    <a key={l} href={l} target="_blank" rel="noreferrer noopener" className="block truncate text-accent-300 hover:underline">{l}</a>
                  ))}
                </dd>
              </div>
            )}
          </dl>
        </Card>
        <Card title="Details">
          <dl className="space-y-2.5 p-4 text-xs">
            {([["Email", app.email], ["Username", app.username ? `@${app.username}` : "—"], ["Role", app.role], ["Country", app.country], ["Time per week", `${app.hoursPerWeek} h`], ["Applied", when(app.createdAt)]] as [string, string][]).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-2"><dt className="text-slate">{k}</dt><dd className="truncate text-white capitalize">{v}</dd></div>
            ))}
            <div className="flex justify-between gap-2"><dt className="text-slate">Status</dt><dd><Pill value={app.status} /></dd></div>
            {app.decidedBy && <div className="flex justify-between gap-2"><dt className="text-slate">Decided by</dt><dd className="truncate text-white">{app.decidedBy}</dd></div>}
          </dl>
          {canWrite && (
            <div className="space-y-3 border-t border-line-soft p-4">
              <label className="block text-[11px] text-slate">
                Message to include in the email (optional)
                <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={1000} className={cn(inputClass, "mt-1 text-xs")} placeholder="e.g. Welcome! We'll add you to the ambassadors channel this week." />
              </label>
              <div className="flex gap-2">
                <button type="button" onClick={() => setDecision("approved")} disabled={app.status === "approved"} className="flex-1 rounded-md border border-success/40 px-3 py-1.5 text-xs text-success hover:bg-success/10 disabled:opacity-40">Approve</button>
                <button type="button" onClick={() => setDecision("rejected")} disabled={app.status === "rejected"} className="flex-1 rounded-md border border-danger/40 px-3 py-1.5 text-xs text-danger hover:bg-danger/10 disabled:opacity-40">Reject</button>
              </div>
            </div>
          )}
        </Card>
      </div>
      <ReasonDialog
        open={decision !== null}
        title={decision === "approved" ? `Approve ${app.fullName}?` : `Reject ${app.fullName}?`}
        description={decision === "approved" ? "They'll get a welcome email." : "They'll get a kind email saying we can't offer a place right now, and that they can apply again."}
        confirmLabel={decision === "approved" ? "Approve" : "Reject"}
        danger={decision === "rejected"}
        onClose={() => setDecision(null)}
        onConfirm={async (reason) => {
          const r = await adminApi.decideAmbassador(app.sub, { decision: decision!, note: note.trim() || undefined, reason });
          onChange(r.application);
        }}
      />
    </div>
  );
}
