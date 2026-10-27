"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Alert, cn } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, inputClass, LoadMore, Tabs, usePaged } from "@/components/ui";
import { adminApi, can, type AuditEntry } from "@/lib/admin-api";

const today = () => new Date().toISOString().slice(0, 10);

/** Readable label for an audit action ("STAFF_ADJUST_CREDITS" → "Staff · adjust credits"). */
const label = (a: string) => (a.startsWith("STAFF_") ? `Staff · ${a.slice(6).replace(/_/g, " ").toLowerCase()}` : a.replace(/_/g, " ").toLowerCase());

function Row({ e }: { e: AuditEntry }) {
  const [open, setOpen] = useState(false);
  const staff = e.actor.startsWith("staff:");
  return (
    <li>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-left hover:bg-white/[0.02]">
        <span className="w-36 shrink-0 font-mono text-[11px] text-slate">{e.createdAt.replace("T", " ").slice(0, 19)}</span>
        <span className={cn("min-w-0 flex-1 text-sm", staff ? "text-white" : "text-slate-2")}>{label(e.action)}</span>
        <span className="max-w-[14rem] truncate text-[11px] text-slate" title={String(e.details?.staffEmail ?? e.actor)}>
          {typeof e.details?.staffName === "string" && e.details.staffName ? <span className="text-white">{e.details.staffName}</span> : <span className="font-mono">{String(e.details?.staffEmail ?? e.actor)}</span>}
        </span>
        <span className="max-w-[12rem] truncate font-mono text-[11px] text-slate">{e.target ?? ""}</span>
        <ChevronDown className={cn("size-3.5 text-slate transition", open && "rotate-180")} />
      </button>
      {open && <pre className="mx-4 mb-3 overflow-x-auto rounded-lg border border-line-soft bg-obsidian p-3 font-mono text-[11px] text-slate-2">{JSON.stringify({ actor: e.actor, target: e.target, ...e.details }, null, 2)}</pre>}
    </li>
  );
}

export default function AuditPage() {
  const { staff } = useStaff();
  const [mode, setMode] = useState<"day" | "actor">("day");
  const [day, setDay] = useState(today());
  const [actorInput, setActorInput] = useState("");
  const [actor, setActor] = useState("");
  const allowed = can.audit(staff.role);
  const { items, cursor, error, loading, more } = usePaged<AuditEntry>(
    async (c) => {
      if (!allowed || (mode === "actor" && !actor)) return { items: [], cursor: null };
      const r = await adminApi.audit(mode === "day" ? { day, cursor: c } : { actor, cursor: c });
      return { items: r.entries, cursor: r.cursor };
    },
    [mode, day, actor, allowed],
  );

  if (!allowed) {
    return (
      <Shell title="Audit log">
        <Alert kind="info">The audit log requires the ADMIN role.</Alert>
      </Shell>
    );
  }

  return (
    <Shell
      title="Audit log"
      actions={
        <Tabs
          value={mode}
          options={[
            { id: "day", label: "By day" },
            { id: "actor", label: "By actor" },
          ]}
          onChange={setMode}
        />
      }
    >
      <ErrorNote error={error} />
      <Card>
        <div className="flex flex-wrap items-center gap-3 border-b border-line-soft p-4">
          {mode === "day" ? (
            <input type="date" value={day} max={today()} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Day" className={`${inputClass} w-auto [color-scheme:dark]`} />
          ) : (
            <form
              className="flex min-w-0 flex-1 gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setActor(actorInput.trim());
              }}
            >
              <input value={actorInput} onChange={(e) => setActorInput(e.target.value)} placeholder="staff:<id>, a customer ID, or bachs" aria-label="Actor" className={inputClass} />
              <button type="submit" className="btn-outline shrink-0 px-4 py-2 text-xs">
                Show
              </button>
            </form>
          )}
          <p className="text-[11px] text-slate">Every staff action, configuration change, sign-up, publish, deploy and payment. Kept 400 days.</p>
        </div>
        <ul className="divide-y divide-line-soft">
          {!loading && items.length === 0 && <li className="px-4 py-12 text-center text-slate">{mode === "actor" && !actor ? "Enter an actor to search." : "No audit events."}</li>}
          {items.map((e) => (
            <Row key={e.SK} e={e} />
          ))}
        </ul>
        <LoadMore cursor={cursor} loading={loading} onClick={() => void more()} />
        <p className="border-t border-line-soft px-4 py-2 text-[11px] text-slate">{items.length} events shown</p>
      </Card>
    </Shell>
  );
}
