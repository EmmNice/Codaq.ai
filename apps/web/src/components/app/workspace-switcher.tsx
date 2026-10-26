"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronsUpDown, Loader2, Lock, Plus, Settings2, Users } from "lucide-react";
import { cn } from "@codaq/ui";
import { PAID_PLANS, PLAN_LIMITS, PLANS } from "@codaq/core";

/** The cheapest plan that includes extra workspaces, as its customer-facing name (e.g. "PLUS"). */
const WORKSPACE_PLAN_LABEL = (() => {
  const id = PAID_PLANS.find((p) => (PLAN_LIMITS[p]?.extraWorkspaces ?? 0) > 0);
  return (id ? (PLANS[id].shortName ?? PLANS[id].name) : "Plus").toUpperCase();
})();
import { useSession } from "@/components/app/session";
import { workspacesApi } from "@/lib/api";

/** Personal workspace plus created and shared ones. Creating needs Plus; inviting needs Scale. */
export function WorkspaceSwitcher() {
  const { me, workspaces, workspaceId, setWorkspaceId, refreshWorkspaces } = useSession();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const canCreate = me.limits.extraWorkspaces > 0;
  const current = workspaces.find((w) => w.workspaceId === workspaceId);
  const label = current?.name ?? "Personal workspace";
  const initial = (current?.name ?? me.name ?? me.email).charAt(0).toUpperCase();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { workspace } = await workspacesApi.create(name.trim());
      await refreshWorkspaces();
      setWorkspaceId(workspace.workspaceId);
      setCreating(false);
      setName("");
      setOpen(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const item = "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition hover:bg-white/[0.06]";
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 rounded-full border border-line bg-white/[0.03] py-1.5 pr-3 pl-1.5 text-left transition hover:border-slate/50"
      >
        <span className="flex size-7 items-center justify-center rounded-full bg-pink text-xs font-semibold text-white">{initial}</span>
        <span className="min-w-0 flex-1 truncate text-[15px] text-white">{label}</span>
        <ChevronsUpDown className="size-4 text-slate" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 left-0 z-50 mt-2 rounded-xl border border-line bg-charcoal-2 p-1.5 shadow-2xl shadow-black/40">
          <p className="px-2.5 pt-1 pb-1.5 text-[11px] font-semibold tracking-wider text-slate uppercase">Workspaces</p>
          {[{ workspaceId: "personal", name: "Personal workspace", role: "owner" as const }, ...workspaces].map((w) => (
            <button
              key={w.workspaceId}
              type="button"
              role="menuitemradio"
              aria-checked={w.workspaceId === workspaceId}
              className={item}
              onClick={() => {
                setWorkspaceId(w.workspaceId);
                setOpen(false);
              }}
            >
              <span className="min-w-0 flex-1 truncate text-white">{w.name}</span>
              {w.role === "editor" && <Users className="size-3.5 text-slate" aria-label="Shared with you" />}
              {w.workspaceId === workspaceId && <Check className="size-4 text-pink" />}
            </button>
          ))}
          <div className="my-1.5 h-px bg-line-soft" />
          {creating ? (
            <form onSubmit={create} className="space-y-2 p-1.5">
              <input autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Workspace name" aria-label="Workspace name" className="w-full rounded-lg border border-line bg-obsidian px-3 py-2 text-base text-white outline-none focus:border-pink/60 sm:text-sm" />
              {error && <p className="text-xs text-danger">{error}</p>}
              <div className="flex gap-2">
                <button type="submit" disabled={busy || !name.trim()} className="btn-primary flex-1 px-3 py-1.5 text-xs">
                  {busy && <Loader2 className="size-3.5 animate-spin" />} Create
                </button>
                <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={() => setCreating(false)}>
                  Cancel
                </button>
              </div>
            </form>
          ) : canCreate ? (
            <button type="button" className={item} onClick={() => setCreating(true)}>
              <Plus className="size-4 text-slate" /> <span className="text-white">Create workspace</span>
            </button>
          ) : (
            <Link href="/billing" className={cn(item, "text-slate-2")} onClick={() => setOpen(false)}>
              <Lock className="size-4 text-slate" />
              <span className="flex-1">Create workspace</span>
              <span className="rounded-full bg-pink/15 px-2 py-0.5 text-[10px] font-semibold text-pink">{WORKSPACE_PLAN_LABEL}</span>
            </Link>
          )}
          {current && (
            <Link href={`/workspaces?id=${current.workspaceId}`} className={item} onClick={() => setOpen(false)}>
              <Settings2 className="size-4 text-slate" /> <span className="text-white">{current.role === "owner" ? "Workspace settings & members" : "Members"}</span>
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
