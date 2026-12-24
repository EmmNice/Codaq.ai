"use client";

import Link from "next/link";
import { useState } from "react";
import { X } from "lucide-react";
import { Alert, Spinner } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, KV, LoadMore, Pill, Table, Tabs, Td, inputClass, num, usd, useLoad, usePaged, when } from "@/components/ui";
import { adminApi, can, type GenerationRow } from "@/lib/admin-api";

const today = () => new Date().toISOString().slice(0, 10);

function Requests() {
  const [day, setDay] = useState(today());
  const [open, setOpen] = useState<string | null>(null);
  const { items, cursor, error, loading, more } = usePaged<GenerationRow>(
    async (c) => {
      const r = await adminApi.generations({ day, cursor: c });
      return { items: r.generations, cursor: r.cursor };
    },
    [day],
  );
  return (
    <>
      <ErrorNote error={error} />
      <Card
        title={`AI requests on ${day} (UTC)`}
        actions={<input type="date" aria-label="Day" value={day} max={today()} onChange={(e) => e.target.value && setDay(e.target.value)} className={`${inputClass} w-auto py-1 text-xs`} />}
      >
        <Table head={["When", "Request", "Route", "Model", "Files", "Build", "Flags", "Latency", "Charged"]} empty={!loading && items.length === 0 && "No AI requests on this day."} minWidth={980}>
          {items.map((g) => (
            <tr key={g.key} className="cursor-pointer hover:bg-white/[0.03]" onClick={() => setOpen(g.key)}>
              <Td className="text-xs whitespace-nowrap text-slate">{new Date(g.createdAt).toLocaleTimeString()}</Td>
              <Td className="max-w-xs">
                <p className="line-clamp-2 text-white">{g.prompt}</p>
              </Td>
              <Td className="text-xs whitespace-nowrap">
                {g.mode ?? "—"} / {g.intent ?? "—"}
              </Td>
              <Td className="text-xs">{g.model}</Td>
              <Td mono>{g.files}</Td>
              <Td>{g.build && g.build !== "not-applicable" ? <Pill value={g.build} /> : <span className="text-xs text-slate">—</span>}</Td>
              <Td className="text-[11px]">
                {g.securityHigh > 0 && <span className="mr-1 text-danger">{g.securityHigh} high</span>}
                {g.claims > 0 && <span className="mr-1 text-warning">claim</span>}
                {g.stopped && <span className="text-warning">stopped: {g.stopped}</span>}
              </Td>
              <Td mono>{g.latencyMs ? `${(g.latencyMs / 1000).toFixed(1)}s` : "—"}</Td>
              <Td mono>{usd(g.chargedMicro, 4)}</Td>
            </tr>
          ))}
        </Table>
        <LoadMore cursor={cursor} loading={loading} onClick={() => void more()} />
      </Card>
      {open && <GenerationPanel id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function GenerationPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, error } = useLoad(() => adminApi.generation(id), [id]);
  const g = data?.generation;
  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="AI request detail">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/60" onClick={onClose} />
      <aside className="relative h-full w-full max-w-2xl overflow-y-auto border-l border-line bg-charcoal">
        <div className="sticky top-0 flex items-center justify-between border-b border-line-soft bg-charcoal px-4 py-3">
          <h3 className="font-semibold text-white">AI request</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-slate hover:text-white">
            <X className="size-5" />
          </button>
        </div>
        {error && (
          <div className="p-4">
            <Alert>{error}</Alert>
          </div>
        )}
        {!g && !error && (
          <div className="flex justify-center py-16">
            <Spinner className="size-6" />
          </div>
        )}
        {g && (
          <div className="space-y-4 p-4">
            <KV
              items={[
                ["When", when(g.createdAt)],
                ["Route", `${g.mode} / ${g.intent} (${g.routeReason ?? "—"})`],
                ["Model", g.model],
                ["Tokens in / out", `${num(g.inputTokens)} / ${num(g.outputTokens)}`],
                ["Charged (actual)", usd(g.chargedMicro, 4)],
                ["Estimate (reserved)", g.estimateMicro == null ? "—" : usd(g.estimateMicro, 4)],
                ["Raw AWS cost", g.rawCostMicro == null ? "—" : usd(g.rawCostMicro, 4)],
                ["Markup applied", g.markupX == null ? "—" : `${g.markupX}×`],
                ["Margin", g.rawCostMicro ? `${usd(g.chargedMicro - g.rawCostMicro, 4)} (${Math.round(((g.chargedMicro - g.rawCostMicro) / g.chargedMicro) * 100)}%)` : "—"],
                ["Model calls", g.modelCalls == null ? "—" : `${g.modelCalls} (${g.modelsUsed.join(", ")})`],
                ["Sandbox time", g.workspaceSeconds ? `${g.workspaceSeconds}s = ${usd(g.workspaceChargeMicro, 4)}` : "none"],
                ["Latency", g.latencyMs ? `${(g.latencyMs / 1000).toFixed(1)}s` : "—"],
                ["Version saved", g.version ?? "none"],
                ["Stopped", g.stopped ?? "no"],
                [
                  "Customer",
                  <Link key="u" href={`/users/view?sub=${encodeURIComponent(g.sub)}`} className="text-accent-300 hover:underline">
                    open account
                  </Link>,
                ],
              ]}
            />
            <Section title="Prompt">
              <p className="text-sm whitespace-pre-wrap text-white">{g.prompt}</p>
            </Section>
            <Section title="Reply shown to the customer">
              <p className="text-sm whitespace-pre-wrap text-slate-2">{g.message || "—"}</p>
              {g.claims.length > 0 && <p className="mt-2 text-xs text-warning">Unverified claims: {g.claims.join(", ")}</p>}
            </Section>
            {g.plan.length > 0 && (
              <Section title="Plan">
                <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-2">
                  {g.plan.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ol>
              </Section>
            )}
            <Section title={`File changes (${g.files.length + g.deletes.length})`}>
              <ul className="space-y-1 font-mono text-xs">
                {g.files.map((f) => (
                  <li key={f} className="text-slate-2">
                    <span className={g.created.includes(f) ? "text-success" : "text-accent-300"}>{g.created.includes(f) ? "+ created " : "~ edited  "}</span>
                    {f}
                  </li>
                ))}
                {g.deletes.map((f) => (
                  <li key={f} className="text-slate-2">
                    <span className="text-danger">- deleted </span>
                    {f}
                  </li>
                ))}
                {g.files.length + g.deletes.length === 0 && <li className="text-slate">No files changed.</li>}
              </ul>
            </Section>
            <Section title="Build check">
              {g.checks ? (
                <>
                  <Pill value={g.checks.build.status} />
                  {g.checks.build.errors.length > 0 && (
                    <ul className="mt-2 space-y-1 font-mono text-xs text-danger">
                      {g.checks.build.errors.map((e, i) => (
                        <li key={i} className="break-words">
                          {e}
                        </li>
                      ))}
                    </ul>
                  )}
                  {g.checks.skippedPaths?.length ? <p className="mt-2 text-xs text-warning">Skipped invalid paths: {g.checks.skippedPaths.join(", ")}</p> : null}
                </>
              ) : (
                <p className="text-xs text-slate">Not run (no files changed, or a request from before build checks existed).</p>
              )}
            </Section>
            <Section title="Security scan">
              {g.security ? (
                <>
                  <p className="text-xs text-slate-2">
                    {g.security.counts
                      ? `${g.security.counts.critical} critical · ${g.security.counts.high} high · ${g.security.counts.medium} medium · ${g.security.counts.low} low${g.security.blocked ? " · publishing blocked" : ""}`
                      : typeof g.security.summary === "object"
                        ? `${g.security.summary.high} high · ${g.security.summary.medium} medium · ${g.security.summary.low} low`
                        : ""}
                  </p>
                  {g.security.autoFix && (
                    <p className="mt-1 text-xs text-slate">
                      Free fix rounds: {g.security.autoFix.rounds}, fixed {g.security.autoFix.fixed}
                      {g.security.autoFix.stop ? `, stopped: ${g.security.autoFix.stop}` : ""}, Codaq cost ${(g.security.autoFix.rawMicro / 1e6).toFixed(4)}
                    </p>
                  )}
                  {g.security.tools && g.security.tools.length > 0 && (
                    <p className="mt-1 font-mono text-[11px] text-slate">{g.security.tools.map((t) => `${t.tool}:${t.ok ? "ok" : "not run"} ${t.ms}ms`).join(" · ")}</p>
                  )}
                  <ul className="mt-2 space-y-1.5 text-xs">
                    {g.security.findings.map((f, i) => (
                      <li key={i}>
                        <span className={/critical|high/i.test(f.severity) ? "text-danger" : /medium/i.test(f.severity) ? "text-warning" : "text-slate"}>{f.severity.toUpperCase()}</span>{" "}
                        <span className="font-mono text-slate">
                          {f.file}:{f.line}
                        </span>{" "}
                        <span className="text-slate-2">{f.title ?? f.message}</span>
                        {f.tool && <span className="text-slate"> ({f.tool})</span>}
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="text-xs text-slate">Not run (no files changed).</p>
              )}
            </Section>
          </div>
        )}
      </aside>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-line-soft p-3">
      <p className="mb-2 text-[11px] font-semibold tracking-wider text-slate uppercase">{title}</p>
      {children}
    </div>
  );
}

function Logs() {
  const [fn, setFn] = useState("worker");
  const [level, setLevel] = useState<"error" | "warn" | "all">("error");
  const [hours, setHours] = useState(24);
  const { data, error, loading, refresh } = useLoad(() => adminApi.logs({ fn, level, hours }), [fn, level, hours]);
  return (
    <Card
      title="Service logs"
      actions={
        <div className="flex flex-wrap gap-2">
          <select aria-label="Service" value={fn} onChange={(e) => setFn(e.target.value)} className={`${inputClass} w-auto py-1 text-xs`}>
            {(data?.functions ?? ["worker"]).map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
          <select aria-label="Level" value={level} onChange={(e) => setLevel(e.target.value as typeof level)} className={`${inputClass} w-auto py-1 text-xs`}>
            <option value="error">Errors</option>
            <option value="warn">Warnings + errors</option>
            <option value="all">Everything</option>
          </select>
          <select aria-label="Time range" value={hours} onChange={(e) => setHours(Number(e.target.value))} className={`${inputClass} w-auto py-1 text-xs`}>
            <option value={1}>Last hour</option>
            <option value={24}>Last 24 hours</option>
            <option value={72}>Last 3 days</option>
          </select>
          <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => void refresh()} disabled={loading}>
            Refresh
          </button>
        </div>
      }
    >
      {error && (
        <div className="p-4">
          <Alert>{error}</Alert>
        </div>
      )}
      <div className="max-h-[60vh] overflow-auto">
        {loading && !data ? (
          <div className="flex justify-center py-12">
            <Spinner className="size-6" />
          </div>
        ) : (data?.events.length ?? 0) === 0 ? (
          <p className="px-4 py-10 text-center text-slate">No matching log lines.</p>
        ) : (
          <ul className="divide-y divide-line-soft font-mono text-[11px]">
            {data!.events.map((e, i) => (
              <li key={i} className="px-4 py-2">
                <span className="text-slate">{when(e.time)}</span>
                <pre className="mt-0.5 break-words whitespace-pre-wrap text-slate-2">{e.message}</pre>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

export default function AgentMonitoringPage() {
  const { staff } = useStaff();
  const [tab, setTab] = useState<"requests" | "logs">("requests");
  const tabs = [{ id: "requests" as const, label: "AI requests" }, ...(can.readLogs(staff.role) ? [{ id: "logs" as const, label: "Logs" }] : [])];
  return (
    <Shell title="Agent monitoring" actions={<Tabs value={tab} options={tabs} onChange={setTab} />}>
      <div className="space-y-4">
        <p className="text-xs text-slate">
          Every chat and agent request, with the files it changed, the server build check, the security scan and anything it claimed without proof. Agent test results are under AI operations.
        </p>
        {tab === "requests" ? <Requests /> : <Logs />}
      </div>
    </Shell>
  );
}
