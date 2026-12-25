"use client";

import { confirmDialog } from "@/components/app/confirm";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Copy, Loader2, Lock, Mail, Plus, Trash2, UserMinus, Users } from "lucide-react";
import { Alert, Input, Spinner } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { workspacesApi } from "@/lib/api";
import { timeAgo } from "@/lib/time";
import { usePlans } from "@/lib/plan-models";
import { formatUsd, can, canAssign, INVITABLE_ROLES, ROLE_DESCRIPTIONS, ROLE_LABELS, usesSeat, type InvitableRole } from "@codaq/core";

type Data = Awaited<ReturnType<typeof workspacesApi.members>>;

export default function WorkspacePage() {
  const id = useSearchParams().get("id") ?? "";
  // The menu opens /workspaces with no id: show the list instead of asking the API for workspace "".
  return id ? <WorkspaceDetail key={id} id={id} /> : <WorkspaceList />;
}

/** Every workspace the account can use: personal, created and shared. Creating needs a paid plan. */
function WorkspaceList() {
  const router = useRouter();
  const { me, workspaces, workspaceId, setWorkspaceId, refreshWorkspaces } = useSession();
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canCreate = me.limits.extraWorkspaces > 0;
  const open = (wid: string) => {
    setWorkspaceId(wid);
    router.push("/projects");
  };
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { workspace } = await workspacesApi.create(name.trim());
      await refreshWorkspaces();
      setWorkspaceId(workspace.workspaceId);
      router.push(`/workspaces?id=${workspace.workspaceId}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  const rows = [{ workspaceId: "personal", name: "Personal workspace", role: "owner" as const, ownerName: undefined }, ...workspaces];

  return (
    <Page>
      <h1 className="text-2xl font-bold text-white">Workspaces</h1>
      <p className="mt-1 text-sm text-slate">Group projects and build them with other people.</p>
      {error && <div className="mt-4"><Alert>{error}</Alert></div>}
      <section className="card mt-6 divide-y divide-line-soft">
        {rows.map((w) => (
          <div key={w.workspaceId} className="flex items-center gap-3 p-4">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-white/5 text-sm font-semibold text-white">{w.name.charAt(0).toUpperCase()}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-white">
                {w.name}
                {w.workspaceId === workspaceId && <span className="ml-2 rounded-full bg-pink/15 px-2 py-0.5 text-[10px] font-semibold text-pink">Current</span>}
              </p>
              <p className="text-xs text-slate">{w.workspaceId === "personal" ? "Only you" : w.role === "owner" ? "Owned by you" : `${ROLE_LABELS[w.role]} · shared${w.ownerName ? ` by ${w.ownerName}` : ""}`}</p>
            </div>
            {w.workspaceId !== "personal" && (
              <Link href={`/workspaces?id=${w.workspaceId}`} className="btn-ghost px-3 py-1.5 text-xs">
                <Users className="size-3.5" /> Members
              </Link>
            )}
            <button type="button" className="btn-outline px-3 py-1.5 text-xs" onClick={() => open(w.workspaceId)}>Open</button>
          </div>
        ))}
      </section>

      {canCreate ? (
        creating ? (
          <form onSubmit={create} className="card mt-4 flex gap-2 p-4">
            <input autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Workspace name" aria-label="Workspace name" className="min-w-0 flex-1 rounded-xl border border-line bg-obsidian px-3.5 py-2.5 text-base text-white outline-none focus:border-pink/60 sm:text-sm" />
            <button type="submit" disabled={busy || !name.trim()} className="btn-primary px-4 py-2">{busy && <Loader2 className="size-4 animate-spin" />} Create</button>
            <button type="button" className="btn-ghost px-3 py-2" onClick={() => setCreating(false)}>Cancel</button>
          </form>
        ) : (
          <button type="button" className="btn-outline mt-4 px-4 py-2" onClick={() => setCreating(true)}>
            <Plus className="size-4" /> Create workspace
          </button>
        )
      ) : (
        <div className="mt-4 flex items-center gap-3 rounded-xl border border-dashed border-line p-4">
          <Lock className="size-4 shrink-0 text-slate" />
          <p className="flex-1 text-sm text-slate-2">Creating more workspaces is part of the paid plans.</p>
          <Link href="/billing" className="btn-outline px-3 py-1.5 text-xs">See plans</Link>
        </div>
      )}
    </Page>
  );
}

function WorkspaceDetail({ id }: { id: string }) {
  const plans = usePlans();
  const router = useRouter();
  const { me, refreshWorkspaces, setWorkspaceId } = useSession();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<InvitableRole>("developer");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; link?: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await workspacesApi.members(id);
      setData(d);
      setName(d.workspace.name);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (error && !data) return <Page><Alert>{error}</Alert></Page>;
  if (!data) return <Page><Spinner /></Page>;
  const myRole = data.workspace.role;
  const owner = myRole === "owner";
  const manage = can(myRole, "members");
  const seatLimit = data.limits?.seats ?? (owner ? me.limits.membersPerWorkspace : 0);
  const canInvite = seatLimit > 0;
  const seatsUsed = data.members.filter((m) => usesSeat(m.role)).length + data.invites.filter((i) => usesSeat(i.role)).length;
  // Only the owner hands out the admin role.
  const assignable = INVITABLE_ROLES.filter((r) => canAssign(myRole, r));

  return (
    <Page>
      <h1 className="text-2xl font-bold text-white">{data.workspace.name}</h1>
      <p className="mt-1 text-sm text-slate">{owner ? "Your workspace." : `Shared with you as ${ROLE_LABELS[myRole]}. ${ROLE_DESCRIPTIONS[myRole]}`}</p>
      {error && <div className="mt-4"><Alert>{error}</Alert></div>}

      {can(myRole, "settings") && (
        <section className="card mt-6 p-5">
          <h2 className="font-semibold text-white">Name</h2>
          <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); void act("rename", async () => { await workspacesApi.rename(id, name.trim()); await refreshWorkspaces(); await load(); }); }}>
            <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label="Workspace name" className="min-w-0 flex-1 rounded-xl border border-line bg-obsidian px-3.5 py-2.5 text-base text-white outline-none focus:border-pink/60 sm:text-sm" />
            <button type="submit" disabled={busy !== null || !name.trim() || name.trim() === data.workspace.name} className="btn-outline px-4 py-2">{busy === "rename" && <Loader2 className="size-4 animate-spin" />} Save</button>
          </form>
        </section>
      )}

      <section className="card mt-4 p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-semibold text-white">Members</h2>
          {manage && canInvite && <span className="text-xs text-slate">{seatsUsed} of {seatLimit} admins and developers · viewers are free</span>}
        </div>
        <ul className="mt-3 divide-y divide-line-soft">
          {data.members.map((m) => {
            const self = m.sub === me.sub;
            const editable = manage && !self && m.role !== "owner" && canAssign(myRole, m.role);
            return (
              <li key={m.sub} className="flex flex-wrap items-center gap-3 py-3">
                <span className="flex size-8 items-center justify-center rounded-full bg-white/[0.06] text-sm font-semibold text-white">{m.email.charAt(0).toUpperCase()}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-white">{m.email}{self ? " (you)" : ""}</p>
                  <p className="text-xs text-slate">{editable ? "Joined" : `${ROLE_LABELS[m.role]} · joined`} {timeAgo(m.joinedAt)}</p>
                </div>
                {editable && (
                  <select
                    aria-label={`Role for ${m.email}`}
                    value={m.role}
                    disabled={busy !== null}
                    onChange={(e) => void act(`role-${m.sub}`, async () => { await workspacesApi.setRole(id, m.sub, e.target.value as InvitableRole); await load(); })}
                    className="rounded-lg border border-line bg-obsidian px-2.5 py-1.5 text-xs text-white outline-none focus:border-pink/60"
                  >
                    {assignable.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                  </select>
                )}
                {m.role !== "owner" && (editable || self) && (
                  <button type="button" disabled={busy !== null} onClick={async () => { if (await confirmDialog({ title: self ? "Leave this workspace?" : `Remove ${m.email}?`, confirmLabel: self ? "Leave" : "Remove", danger: true })) void act(m.sub, async () => { await workspacesApi.removeMember(id, m.sub); if (self) { await refreshWorkspaces(); setWorkspaceId("personal"); router.replace("/home"); } else await load(); }); }} className="btn-ghost px-2.5 py-1.5 text-xs">
                    <UserMinus className="size-3.5" /> {self ? "Leave" : "Remove"}
                  </button>
                )}
              </li>
            );
          })}
          {data.invites.map((i) => (
            <li key={i.inviteId} className="flex items-center gap-3 py-3">
              <span className="flex size-8 items-center justify-center rounded-full border border-dashed border-line text-slate"><Mail className="size-4" /></span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-slate-2">{i.email}</p>
                <p className="text-xs text-slate">Invited as {ROLE_LABELS[i.role]} · expires {new Date(i.expiresAt).toLocaleDateString()}</p>
              </div>
              {canAssign(myRole, i.role) && <button type="button" disabled={busy !== null} onClick={() => void act(i.inviteId, async () => { await workspacesApi.revokeInvite(id, i.inviteId); await load(); })} className="btn-ghost px-2.5 py-1.5 text-xs">Withdraw</button>}
            </li>
          ))}
        </ul>

        {manage &&
          (canInvite ? (
            <form className="mt-4 space-y-3 border-t border-line-soft pt-4" onSubmit={(e) => { e.preventDefault(); void act("invite", async () => { const r = await workspacesApi.invite(id, email.trim(), inviteRole); setNotice(r.emailed ? { text: `Invitation sent to ${email.trim()} as ${ROLE_LABELS[r.role]}.` } : { text: `Invitation created. Email isn't set up yet, so send ${email.trim()} this link:`, link: r.link }); setEmail(""); await load(); }); }}>
              <Input label="Invite by email" type="email" required placeholder="teammate@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
              <fieldset>
                <legend className="text-sm font-medium text-slate-2">Role</legend>
                <div className="mt-2 grid gap-2 sm:grid-cols-3">
                  {assignable.map((r) => (
                    <label key={r} className={`cursor-pointer rounded-xl border p-3 transition ${inviteRole === r ? "border-pink bg-pink/10" : "border-line hover:border-white/30"}`}>
                      <input type="radio" name="invite-role" value={r} checked={inviteRole === r} onChange={() => setInviteRole(r)} className="sr-only" />
                      <span className="block text-sm font-medium text-white">{ROLE_LABELS[r]}{usesSeat(r) ? "" : " · free"}</span>
                      <span className="mt-1 block text-xs text-slate">{ROLE_DESCRIPTIONS[r]}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <p className="text-xs text-slate">Everyone uses their own credits for AI work. Your plan, payments and account settings stay yours.</p>
              <button type="submit" disabled={busy !== null || !email.trim()} className="btn-primary px-4 py-2">{busy === "invite" && <Loader2 className="size-4 animate-spin" />} Send invitation</button>
              {notice && (
                <div className="rounded-xl border border-line bg-obsidian/60 p-3 text-sm text-slate-2">
                  {notice.text}
                  {notice.link && (
                    <div className="mt-2 flex items-center gap-2">
                      <code className="min-w-0 flex-1 truncate rounded bg-charcoal-2 px-2 py-1 text-xs">{notice.link}</code>
                      <button type="button" className="btn-ghost p-1.5" aria-label="Copy link" onClick={() => void navigator.clipboard.writeText(notice.link!)}><Copy className="size-4" /></button>
                    </div>
                  )}
                </div>
              )}
            </form>
          ) : (
            <div className="mt-4 flex items-center gap-3 rounded-xl border border-dashed border-line p-4 text-sm text-slate-2">
              <Lock className="size-4 text-slate" />
              <span className="flex-1">Inviting people is part of the Scale plan ({formatUsd(plans.SCALE.priceMicro)}/month) and higher.</span>
              {owner && <Link href="/billing" className="btn-outline px-3 py-1.5 text-xs">Upgrade</Link>}
            </div>
          ))}
      </section>

      {owner && (
        <section className="mt-4 rounded-2xl border border-danger/40 p-5">
          <h2 className="font-semibold text-[#ffb3c1]">Delete workspace</h2>
          <p className="mt-1 text-sm text-slate">Its projects move back to your personal workspace. Collaborators lose access.</p>
          <button type="button" disabled={busy !== null} onClick={async () => { if (await confirmDialog({ title: `Delete ${data.workspace.name}?`, body: "Its projects move back to your personal space. Collaborators lose access.", confirmLabel: "Delete workspace", danger: true })) void act("delete", async () => { await workspacesApi.remove(id); await refreshWorkspaces(); setWorkspaceId("personal"); router.replace("/projects"); }); }} className="btn mt-3 border border-danger/50 px-4 py-2 text-[#ffb3c1] hover:bg-danger/10">
            <Trash2 className="size-4" /> Delete workspace
          </button>
        </section>
      )}
    </Page>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-3xl px-5 pt-8 pb-16 lg:pt-12">{children}</div>;
}
