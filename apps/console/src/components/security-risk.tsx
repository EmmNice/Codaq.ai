"use client";

import Link from "next/link";
import { useState } from "react";
import { Alert } from "@codaq/ui";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, inputClass, KV, Loading, Metric, MetricGrid, Pill, ReasonDialog, Table, Td, num, useLoad, when } from "@/components/ui";
import { adminApi, can, type SubjectDetail } from "@/lib/admin-api";

const subjectLabel = (s: string) => (s.startsWith("user:") ? `Account ${s.slice(5, 18)}…` : s.startsWith("ip:") ? `IP ${s.slice(3)}` : s.startsWith("net:") ? `Network ${s.slice(4)}` : s);

/** Risk overview: automated responses today, risky subjects (with any AI assessment), restrictions, events. */
export function RiskOverview() {
  const { staff } = useStaff();
  const { data, error, loading, refresh } = useLoad(() => adminApi.securityOverview(), [], 30_000);
  const [open, setOpen] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ sub: string; action: "lift" | "restrict" | "throttle" } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <Loading show={!data && loading}>
      <ErrorNote error={error} />
      {data && (
        <div className="space-y-4">
          {notice && <Alert kind="success">{notice}</Alert>}
          {(data.mode === "monitor" || data.emergencyStop || data.pauseFreeAi) && (
            <Alert kind="info">
              {data.mode === "monitor" && "Monitor mode: automated throttles and restrictions are recorded (as shadow outcomes) but not applied. "}
              {data.emergencyStop && "EMERGENCY STOP is on: no new AI/compute tasks start. "}
              {data.pauseFreeAi && "New AI tasks on the Free plan are paused. "}
              Change in the Policy tab.
            </Alert>
          )}
          <MetricGrid>
            <Metric label="Security events today" value={num(data.today.events)} />
            <Metric label="Challenged / throttled today" value={`${num(data.today.challenged)} / ${num(data.today.throttled)}`} hint="Sign-up checks and temporary slow-downs" />
            <Metric label="Automatic restrictions today" value={num(data.today.restricted)} tone={data.today.restricted ? "warn" : "good"} hint="Temporary; each opens a review case" />
            <Metric
              label="AI-assisted analysis"
              value={data.ai.enabled ? (data.ai.available ? "On" : `Paused (${data.ai.unavailableReason})`) : "Off"}
              tone={data.ai.available ? "good" : "warn"}
              hint={`${data.ai.today.analyses}/${data.ai.today.maxPerDay} today · $${data.ai.today.usd.toFixed(3)} of $${data.ai.today.maxDailyUsd} · ${data.ai.model}`}
            />
          </MetricGrid>

          <Card title="Active restrictions">
            <Table head={["Account", "Level", "Until", "Reason", "By", "Appeal", ""]} empty={data.restrictions.length === 0 && "No accounts are restricted."} minWidth={900}>
              {data.restrictions.map((r) => (
                <tr key={r.sub}>
                  <Td mono>
                    <Link href={`/users/view?sub=${encodeURIComponent(r.sub!)}`} className="text-accent-300 hover:underline">
                      {r.sub!.slice(0, 13)}…
                    </Link>
                  </Td>
                  <Td>
                    <Pill value={r.level.toUpperCase()} />
                  </Td>
                  <Td className="text-xs whitespace-nowrap">{when(r.until)}</Td>
                  <Td className="max-w-xs text-xs text-slate-2">{r.reason}</Td>
                  <Td className="text-xs">{r.auto ? "Automatic" : r.by}</Td>
                  <Td className="max-w-xs truncate text-xs" title={r.appeal?.message}>
                    {r.appeal ? r.appeal.message : "—"}
                  </Td>
                  <Td className="space-x-1 text-right whitespace-nowrap">
                    <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setOpen(`user:${r.sub}`)}>
                      Case
                    </button>
                    {can.fraudWrite(staff.role) && (
                      <button type="button" className="btn-outline px-2 py-1 text-xs" onClick={() => setDialog({ sub: r.sub!, action: "lift" })}>
                        Lift
                      </button>
                    )}
                  </Td>
                </tr>
              ))}
            </Table>
          </Card>

          <Card title="Highest risk now">
            <Table head={["Subject", "Score", "Signals", "AI assessment", "Updated", ""]} empty={data.riskySubjects.length === 0 && "Nothing above the monitor threshold."} minWidth={900}>
              {data.riskySubjects.map((r) => (
                <tr key={r.subject}>
                  <Td className="text-white">{subjectLabel(r.subject)}</Td>
                  <Td mono>{r.score}</Td>
                  <Td className="max-w-xs text-xs text-slate-2">{Object.entries(r.kinds ?? {}).map(([k, n]) => `${data.signals[k] ?? k} ×${n}`).join(" · ")}</Td>
                  <Td className="max-w-sm text-xs" title={r.ai?.summary}>
                    {r.ai ? `${r.ai.riskLevel} (${Math.round(r.ai.confidence * 100)}%): ${r.ai.summary}` : "—"}
                  </Td>
                  <Td className="text-xs whitespace-nowrap">{when(r.updatedAt)}</Td>
                  <Td className="text-right">
                    <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setOpen(r.subject)}>
                      Open
                    </button>
                  </Td>
                </tr>
              ))}
            </Table>
          </Card>

          <Card title="Recent security events (today)">
            <Table head={["When", "Signal", "Subject", "Outcome", "Score", "Note"]} empty={data.recentEvents.length === 0 && "No events today."} minWidth={900}>
              {data.recentEvents.map((e, i) => (
                <tr key={`${e.at}-${i}`}>
                  <Td className="text-xs whitespace-nowrap">{when(e.at)}</Td>
                  <Td className="text-white">{e.label ?? e.kind}</Td>
                  <Td className="text-xs">
                    <button type="button" className="text-accent-300 hover:underline" onClick={() => setOpen(e.subject)}>
                      {subjectLabel(e.subject)}
                    </button>
                  </Td>
                  <Td className="text-xs">
                    {e.outcome ?? "—"}
                    {e.shadowOutcome ? ` (would ${e.shadowOutcome})` : ""}
                    {e.allowlisted ? " · allowlisted" : ""}
                  </Td>
                  <Td mono>{e.score ?? ""}</Td>
                  <Td className="max-w-xs truncate text-xs text-slate" title={e.note}>
                    {e.note}
                  </Td>
                </tr>
              ))}
            </Table>
          </Card>

          {open && <SubjectCase subject={open} onClose={() => (setOpen(null), void refresh())} />}
          <RestrictionDialog dialog={dialog} onClose={() => setDialog(null)} onDone={async (msg) => (setNotice(msg), await refresh())} />
        </div>
      )}
    </Loading>
  );
}

function RestrictionDialog({ dialog, onClose, onDone }: { dialog: { sub: string; action: "lift" | "restrict" | "throttle" } | null; onClose: () => void; onDone: (msg: string) => Promise<void> }) {
  const [hours, setHours] = useState(72);
  const a = dialog?.action;
  return (
    <ReasonDialog
      open={Boolean(dialog)}
      title={a === "lift" ? "Lift this restriction?" : a === "restrict" ? "Restrict this account?" : "Throttle this account?"}
      description={
        <span>
          {a === "lift" && "The customer can start tasks, publish and pay again immediately. Their risk score is kept (clear it separately if it was a false positive)."}
          {a === "restrict" && "New tasks, publishing, deploys and payments pause; the customer can still sign in, view and export their work, contact support and appeal."}
          {a === "throttle" && "One task at a time and a lower prompt rate."}
          {a !== "lift" && (
            <label className="mt-3 block text-xs">
              Hours{" "}
              <input type="number" min={1} max={720} value={hours} onChange={(e) => setHours(Number(e.target.value))} className={`${inputClass} ml-2 w-24 py-1 text-xs`} />
            </label>
          )}
        </span>
      }
      confirmLabel={a === "lift" ? "Lift" : a === "restrict" ? "Restrict" : "Throttle"}
      danger={a === "restrict"}
      onClose={onClose}
      onConfirm={async (reason) => {
        await adminApi.restriction(dialog!.sub, dialog!.action, reason, a === "lift" ? undefined : hours);
        await onDone(a === "lift" ? "Restriction lifted." : a === "restrict" ? "Account restricted." : "Account throttled.");
      }}
    />
  );
}

/** One subject's case: score, evidence, AI assessment, restriction, notes, actions. */
export function SubjectCase({ subject, onClose }: { subject: string; onClose: () => void }) {
  const { staff } = useStaff();
  const { data, error, loading, refresh } = useLoad<SubjectDetail>(() => adminApi.securitySubject(subject), [subject]);
  const [note, setNote] = useState("");
  const [dialog, setDialog] = useState<null | "clear" | "analyse">(null);
  const [rdialog, setRDialog] = useState<{ sub: string; action: "lift" | "restrict" | "throttle" } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const sub = data?.account?.sub ?? (subject.startsWith("user:") ? subject.slice(5) : null);
  return (
    <Card
      title={`Case: ${subjectLabel(subject)}`}
      actions={
        <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={onClose}>
          Close
        </button>
      }
    >
      <ErrorNote error={error} />
      <Loading show={!data && loading}>
        {data && (
          <div className="space-y-4 p-4">
            {msg && <Alert kind="success">{msg}</Alert>}
            <KV
              items={[
                ["Risk score", `${data.score} (throttle ≥ ${data.thresholds.throttle}, restrict ≥ ${data.thresholds.restrict})`],
                ["Signals", Object.entries(data.kinds ?? {}).map(([k, n]) => `${k} ×${n}`).join(", ") || "—"],
                ...(data.account
                  ? ([
                      ["Account", <Link key="a" href={`/users/view?sub=${encodeURIComponent(data.account.sub)}`} className="text-accent-300 hover:underline">{data.account.email}</Link>],
                      ["Status / plan", `${data.account.status} · ${data.account.plan}`],
                      ["Created", when(data.account.createdAt)],
                      ["Sign-up network", data.account.signupNetwork ?? "—"],
                    ] as [string, React.ReactNode][])
                  : []),
                ["Restriction", data.restriction ? `${data.restriction.level} until ${when(data.restriction.until)} (${data.restriction.auto ? "automatic" : data.restriction.by}): ${data.restriction.reason}` : "None"],
                ...(data.restriction?.appeal ? ([["Appeal", data.restriction.appeal.message]] as [string, React.ReactNode][]) : []),
                ["AI assessment", data.ai ? `${data.ai.riskLevel} · ${Math.round(data.ai.confidence * 100)}% · recommends ${data.ai.recommendedAction} — ${data.ai.summary} (${data.ai.model}, ${when(data.ai.at)}). Advisory only.` : "None"],
              ]}
            />
            <div className="flex flex-wrap gap-2">
              {sub && can.fraudWrite(staff.role) && data.restriction && (
                <button type="button" className="btn-outline px-3 py-1 text-xs" onClick={() => setRDialog({ sub, action: "lift" })}>
                  Lift restriction
                </button>
              )}
              {sub && can.fraudWrite(staff.role) && (
                <button type="button" className="btn-outline px-3 py-1 text-xs" onClick={() => setRDialog({ sub, action: "throttle" })}>
                  Throttle
                </button>
              )}
              {sub && can.securityWrite(staff.role) && (
                <button type="button" className="btn-outline px-3 py-1 text-xs" onClick={() => setRDialog({ sub, action: "restrict" })}>
                  Restrict
                </button>
              )}
              {can.securityWrite(staff.role) && (
                <>
                  <button type="button" className="btn-outline px-3 py-1 text-xs" onClick={() => setDialog("analyse")}>
                    Run AI analysis
                  </button>
                  <button type="button" className="btn-ghost px-3 py-1 text-xs" onClick={() => setDialog("clear")}>
                    Clear score (false positive)
                  </button>
                </>
              )}
            </div>
            <Table head={["When", "Signal", "Outcome", "Note"]} empty={data.events.length === 0 && "No events."} minWidth={700}>
              {data.events.map((e, i) => (
                <tr key={`${e.at}-${i}`}>
                  <Td className="text-xs whitespace-nowrap">{when(e.at)}</Td>
                  <Td className="text-white">{e.label ?? e.kind}</Td>
                  <Td className="text-xs">
                    {e.outcome ?? "—"}
                    {e.shadowOutcome ? ` (would ${e.shadowOutcome})` : ""}
                  </Td>
                  <Td className="max-w-md truncate text-xs text-slate" title={JSON.stringify(e.details ?? {})}>
                    {e.note}
                  </Td>
                </tr>
              ))}
            </Table>
            {sub && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate uppercase">Notes</p>
                {data.notes.map((n, i) => (
                  <p key={i} className="text-xs text-slate-2">
                    <span className="text-slate">{when(n.at)} · {n.by}:</span> {n.note}
                  </p>
                ))}
                {can.fraudWrite(staff.role) && (
                  <form
                    className="flex gap-2"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      await adminApi.securityNote(sub, note);
                      setNote("");
                      await refresh();
                    }}
                  >
                    <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note for the team" className={`${inputClass} flex-1 py-1 text-xs`} />
                    <button type="submit" className="btn-outline px-3 py-1 text-xs" disabled={note.trim().length < 3}>
                      Add
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        )}
      </Loading>
      <ReasonDialog
        open={Boolean(dialog)}
        title={dialog === "clear" ? "Clear this risk score?" : "Run AI-assisted analysis?"}
        description={dialog === "clear" ? "Resets the score and signal counts (events stay in the log). Use it after confirming a false positive." : "Uses one analysis from today's AI budget. The result is advisory: it can at most throttle temporarily and open a review."}
        confirmLabel={dialog === "clear" ? "Clear" : "Analyse"}
        onClose={() => setDialog(null)}
        onConfirm={async (reason) => {
          if (dialog === "clear") {
            await adminApi.clearRisk(subject, reason);
            setMsg("Score cleared.");
          } else {
            const r = await adminApi.analyseRisk(subject, reason);
            setMsg(`AI: ${r.assessment.riskLevel} (${Math.round(r.assessment.confidence * 100)}%), recommends ${r.assessment.recommendedAction}. Applied outcome: ${r.outcome}.`);
          }
          await refresh();
        }}
      />
      <RestrictionDialog dialog={rdialog} onClose={() => setRDialog(null)} onDone={async (m) => (setMsg(m), await refresh())} />
    </Card>
  );
}

/** Security policy: quick switches plus the full JSON (validated and clamped by the server). */
export function PolicyEditor() {
  const { staff } = useStaff();
  const { data, error, loading, refresh } = useLoad(() => adminApi.securityPolicy(), []);
  const [text, setText] = useState<string | null>(null);
  const [pending, setPending] = useState<Record<string, unknown> | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const editable = can.securityWrite(staff.role);
  const p = data?.policy as (Record<string, unknown> & { mode?: string; emergencyStop?: boolean; pauseFreeAi?: boolean; ai?: { enabled?: boolean } }) | undefined;
  const quick = (label: string, patch: Record<string, unknown>, on: boolean, danger = false) => (
    <button type="button" disabled={!editable} className={`${danger && !on ? "btn-outline border-danger/50 text-danger" : "btn-outline"} px-3 py-1 text-xs`} onClick={() => setPending(patch)}>
      {label}
    </button>
  );
  return (
    <Loading show={!data && loading}>
      <ErrorNote error={error ?? parseError} />
      {p && (
        <div className="space-y-4">
          {msg && <Alert kind="success">{msg}</Alert>}
          <Card title="Switches">
            <div className="flex flex-wrap gap-2 p-4">
              {quick(p.mode === "monitor" ? "Switch to ENFORCE mode" : "Switch to MONITOR mode (log only)", { mode: p.mode === "monitor" ? "enforce" : "monitor" }, false)}
              {quick(p.emergencyStop ? "Lift emergency stop" : "EMERGENCY STOP all new AI tasks", { emergencyStop: !p.emergencyStop }, Boolean(p.emergencyStop), true)}
              {quick(p.pauseFreeAi ? "Resume Free-plan AI" : "Pause Free-plan AI", { pauseFreeAi: !p.pauseFreeAi }, Boolean(p.pauseFreeAi), true)}
              {quick(p.ai?.enabled ? "Turn AI-assisted analysis off" : "Turn AI-assisted analysis on", { ai: { ...(p.ai ?? {}), enabled: !p.ai?.enabled } }, false)}
            </div>
          </Card>
          <Card title="Full policy (thresholds, weights, limits, allowlists, AI budget, retention)">
            <div className="space-y-2 p-4">
              <textarea
                className={`${inputClass} block min-h-[28rem] w-full font-mono text-xs`}
                readOnly={!editable}
                value={text ?? JSON.stringify(p, null, 2)}
                onChange={(e) => setText(e.target.value)}
                aria-label="Security policy JSON"
              />
              {editable && (
                <button
                  type="button"
                  className="btn-outline px-3 py-1 text-xs"
                  disabled={text === null}
                  onClick={() => {
                    try {
                      setParseError(null);
                      setPending(JSON.parse(text!));
                    } catch (e) {
                      setParseError(`Invalid JSON: ${(e as Error).message}`);
                    }
                  }}
                >
                  Save policy
                </button>
              )}
              <p className="text-xs text-slate">Out-of-range values are clamped by the server (e.g. the restriction threshold can&apos;t go below the throttle threshold, and an automatic restriction always needs at least two kinds of evidence).</p>
            </div>
          </Card>
          <ReasonDialog
            open={Boolean(pending)}
            title="Change the security policy?"
            description="Takes effect on every server within about 15 seconds. The change and your reason are audited."
            confirmLabel="Save"
            onClose={() => setPending(null)}
            onConfirm={async (reason) => {
              const r = await adminApi.updateSecurityPolicy(pending!, reason);
              setMsg(r.changed.length ? `Saved: ${r.changed.join(", ")}.` : "No changes.");
              setText(null);
              await refresh();
            }}
          />
        </div>
      )}
    </Loading>
  );
}
