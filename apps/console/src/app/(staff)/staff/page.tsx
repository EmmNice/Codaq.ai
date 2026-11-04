"use client";

import { useState } from "react";
import { Lock } from "lucide-react";
import { ADMIN_ROLE_DESCRIPTIONS, DEPARTMENT_DESCRIPTIONS, DEPARTMENT_LABELS, DEPARTMENTS, isAdminRole, type Department } from "@codaq/core";
import { Alert, cn } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, inputClass, Loading, Pill, ReasonDialog, Table, Td, useLoad, when } from "@/components/ui";
import { adminApi, can, roleLabel, type StaffMember } from "@/lib/admin-api";

const describeRole = (role: string | null | undefined) => (role && isAdminRole(role) ? ADMIN_ROLE_DESCRIPTIONS[role] : null);

export default function StaffPage() {
  const { staff } = useStaff();
  const allowed = can.manageStaff(staff.role);
  const { data, error, loading, refresh } = useLoad(() => (allowed ? adminApi.staff() : Promise.resolve(null)), [allowed]);
  const [form, setForm] = useState<{ email: string; role: string; departments: Department[] }>({ email: "", role: "", departments: [] });
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<{ sub: string; email: string; kind: "revoke" | "role" | "departments"; role?: string; departments?: Department[] } | null>(null);
  const [editDeps, setEditDeps] = useState<{ sub: string; email: string; departments: Department[] } | null>(null);

  if (!allowed) {
    return (
      <Shell title="Staff & access">
        <Alert kind="info">Staff management requires the Super Admin role.</Alert>
      </Shell>
    );
  }

  const roles = data?.assignableRoles ?? [];
  const invite = async () => {
    setFormError(null);
    if (!form.email.includes("@")) return setFormError("Enter a valid email address.");
    if (!form.role) return setFormError("Choose a role.");
    if (!form.departments.length) return setFormError("Choose at least one department.");
    setBusy(true);
    try {
      const r = await adminApi.inviteStaff({ email: form.email.trim().toLowerCase(), role: form.role, departments: form.departments, reason: `Invited ${form.email} as ${form.role} (${form.departments.join(", ")})` });
      setForm({ email: "", role: "", departments: [] });
      setNotice(r.note);
      await refresh();
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const run = async (reason: string) => {
    if (!action) return;
    if (action.kind === "revoke") await adminApi.revokeStaff(action.sub, reason);
    else if (action.kind === "departments" && action.departments) await adminApi.setStaffDepartments(action.sub, action.departments, reason);
    else if (action.role) await adminApi.changeStaffRole(action.sub, action.role, reason);
    setNotice(action.kind === "revoke" ? "Access revoked and sessions terminated." : action.kind === "departments" ? "Departments updated." : "Role updated.");
    setEditDeps(null);
    await refresh();
  };

  const statusLabel = (m: StaffMember) => (!m.enabled ? "disabled" : m.status === "FORCE_CHANGE_PASSWORD" ? "invited" : m.status === "CONFIRMED" ? "active" : (m.status ?? "").toLowerCase());

  return (
    <Shell title="Staff & access">
      <ErrorNote error={error} />
      <div className="space-y-4 sm:space-y-6">
        {notice && <Alert kind="success">{notice}</Alert>}

        <Card title="Invite an admin">
          <div className="space-y-3 p-4">
            <p className="text-[11px] text-slate">
              A single-use invitation (temporary password) is emailed to the address. The invitee must set a password and enrol an authenticator app before they can sign in. Only a Super Admin can invite, change roles, or revoke access. Super admins themselves are managed by the account owner, outside the console.
            </p>
            {formError && <Alert kind="error">{formError}</Alert>}
            <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto]">
              <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="person@company.com" className={inputClass} />
              <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} className={cn(inputClass, "min-w-[220px]")}>
                <option value="">Select a role…</option>
                {roles.map((r) => (
                  <option key={r} value={r}>{roleLabel(r)}</option>
                ))}
              </select>
              <button type="button" disabled={busy} onClick={invite} className="btn-primary px-4 py-2 text-xs disabled:opacity-50">
                {busy ? "Inviting…" : "Send invite"}
              </button>
            </div>
            {describeRole(form.role) && <p className="text-[11px] text-slate-2">{roleLabel(form.role)}: {describeRole(form.role)}</p>}
            <DepartmentPicker value={form.departments} onChange={(departments) => setForm({ ...form, departments })} />
            <p className="text-[11px] text-slate">The role decides what they can do; the department decides which support tickets come to them. They add their full name when they first sign in.</p>
          </div>
        </Card>

        <Loading show={!data && loading}>
          {data && (
            <>
              <Card title={`Admins (${data.staff.length})`} actions={<button type="button" className="text-xs text-accent-300 hover:underline" onClick={() => void refresh()}>Refresh</button>}>
                <Table head={["Person", "Role", "Departments", "Status", "Added", ""]} empty={data.staff.length === 0 && "No staff accounts."} minWidth={760}>
                  {data.staff.map((m) => {
                    const isMe = m.sub === staff.sub;
                    // The server refuses role changes and revocation for super admins (SUPER_ADMIN_LOCKED).
                    const locked = can.isSuperAdmin(m.roles);
                    return (
                      <tr key={m.sub}>
                        <Td>
                          <p className="text-white">{m.name || <span className="text-warning">No name yet</span>}{isMe && <span className="ml-2 text-[11px] text-slate">(you)</span>}</p>
                          <p className="text-[11px] text-slate">{m.email}{m.title ? ` · ${m.title}` : ""}</p>
                        </Td>
                        <Td>
                          {locked ? (
                            <span className="inline-flex items-center gap-1.5 text-xs text-slate-2">
                              <Lock className="size-3.5 text-accent" /> Super admin · managed by the account owner
                            </span>
                          ) : (
                            <>
                              <select
                                disabled={isMe}
                                value={m.primaryRole ?? ""}
                                onChange={(e) => setAction({ sub: m.sub, email: m.email, kind: "role", role: e.target.value })}
                                aria-label={`Role for ${m.email}`}
                                className={cn(inputClass, "min-w-[210px] py-1 text-xs disabled:opacity-50")}
                                title={isMe ? "You cannot change your own role" : undefined}
                              >
                                {!m.primaryRole && <option value="">(no role)</option>}
                                {roles.map((r) => (
                                  <option key={r} value={r}>{roleLabel(r)}</option>
                                ))}
                                {m.primaryRole && !roles.includes(m.primaryRole) && <option value={m.primaryRole}>{roleLabel(m.primaryRole)} (legacy)</option>}
                              </select>
                              {describeRole(m.primaryRole) && <p className="mt-1 max-w-[320px] text-[11px] text-slate">{describeRole(m.primaryRole)}</p>}
                            </>
                          )}
                        </Td>
                        <Td>
                          <div className="flex max-w-[260px] flex-wrap items-center gap-1">
                            {(m.departments ?? []).map((d) => (
                              <span key={d} className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] text-slate-2">{DEPARTMENT_LABELS[d]}</span>
                            ))}
                            {!(m.departments ?? []).length && <span className="text-[11px] text-slate">None</span>}
                            <button type="button" onClick={() => setEditDeps({ sub: m.sub, email: m.email, departments: m.departments ?? [] })} className="text-[11px] text-accent-300 hover:underline">
                              Edit
                            </button>
                          </div>
                        </Td>
                        <Td><Pill value={statusLabel(m)} /></Td>
                        <Td className="text-xs text-slate">{when(m.createdAt)}</Td>
                        <Td>
                          <div className="flex justify-end">
                            {!locked && (
                            <button
                              type="button"
                              disabled={isMe}
                              onClick={() => setAction({ sub: m.sub, email: m.email, kind: "revoke" })}
                              title={isMe ? "You cannot revoke your own access" : undefined}
                              className="rounded-md border border-danger/40 px-2 py-1 text-[11px] text-danger hover:bg-danger/10 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              Revoke
                            </button>
                            )}
                          </div>
                        </Td>
                      </tr>
                    );
                  })}
                </Table>
              </Card>

              {editDeps && (
                <Card title={`Departments for ${editDeps.email}`}>
                  <div className="space-y-3 p-4">
                    <DepartmentPicker value={editDeps.departments} onChange={(departments) => setEditDeps({ ...editDeps, departments })} />
                    <div className="flex gap-2">
                      <button type="button" disabled={!editDeps.departments.length} onClick={() => setAction({ sub: editDeps.sub, email: editDeps.email, kind: "departments", departments: editDeps.departments })} className="btn-primary px-4 py-2 text-xs disabled:opacity-50">Save departments</button>
                      <button type="button" onClick={() => setEditDeps(null)} className="btn-ghost px-3 py-2 text-xs">Cancel</button>
                    </div>
                  </div>
                </Card>
              )}

              <Card title="Departments">
                <dl className="grid gap-px bg-line-soft sm:grid-cols-2">
                  {DEPARTMENTS.map((d) => (
                    <div key={d} className="bg-charcoal px-4 py-3">
                      <dt className="text-xs font-medium text-white">{DEPARTMENT_LABELS[d]}</dt>
                      <dd className="mt-0.5 text-[11px] text-slate">{DEPARTMENT_DESCRIPTIONS[d]}</dd>
                    </div>
                  ))}
                </dl>
              </Card>

              <Card title="What each role can do">
                <dl className="grid gap-px bg-line-soft sm:grid-cols-2">
                  {[...new Set(["SUPER_ADMIN", ...roles])].map((r) => (
                    <div key={r} className="bg-charcoal px-4 py-3">
                      <dt className="text-xs font-medium text-white">{roleLabel(r)}</dt>
                      <dd className="mt-0.5 text-[11px] text-slate">
                        {describeRole(r)}
                        {r === "SUPER_ADMIN" && " (managed by the account owner, not assignable here)"}
                      </dd>
                    </div>
                  ))}
                </dl>
              </Card>

              {data.invites.length > 0 && (
                <Card title="Recent invitations">
                  <Table head={["Email", "Role", "Departments", "Status", "Invited by", "Expires"]} minWidth={760}>
                    {data.invites.map((i) => (
                      <tr key={i.id}>
                        <Td className="text-white">{i.email}</Td>
                        <Td className="text-xs">{roleLabel(i.role)}</Td>
                        <Td className="text-xs text-slate-2">{(i.departments ?? []).map((d) => DEPARTMENT_LABELS[d]).join(", ") || "—"}</Td>
                        <Td><Pill value={i.status} /></Td>
                        <Td className="text-xs text-slate">{i.invitedBy ?? "—"}</Td>
                        <Td className="text-xs text-slate">{when(i.expiresAt)}</Td>
                      </tr>
                    ))}
                  </Table>
                </Card>
              )}
            </>
          )}
        </Loading>
      </div>

      <ReasonDialog
        open={Boolean(action)}
        title={action?.kind === "revoke" ? `Revoke ${action?.email}?` : action?.kind === "departments" ? `Change ${action?.email}'s departments?` : `Change ${action?.email} to ${roleLabel(action?.role)}?`}
        description={
          action?.kind === "revoke"
            ? "This disables the account, strips all roles and terminates every active session immediately."
            : action?.kind === "departments"
              ? `New departments: ${(action.departments ?? []).map((d) => DEPARTMENT_LABELS[d]).join(", ")}. Tickets for these departments can be handed to them.`
              : "The new role takes effect immediately; the admin is signed out so the change applies to their next sign-in."
        }
        confirmLabel={action?.kind === "revoke" ? "Revoke access" : action?.kind === "departments" ? "Save departments" : "Change role"}
        danger={action?.kind === "revoke"}
        onClose={() => setAction(null)}
        onConfirm={run}
      />
    </Shell>
  );
}

/** Choose one or more departments (chips). */
function DepartmentPicker({ value, onChange }: { value: Department[]; onChange: (v: Department[]) => void }) {
  return (
    <fieldset>
      <legend className="text-xs font-medium text-slate-2">Departments</legend>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {DEPARTMENTS.map((d) => {
          const on = value.includes(d);
          return (
            <button
              key={d}
              type="button"
              aria-pressed={on}
              title={DEPARTMENT_DESCRIPTIONS[d]}
              onClick={() => onChange(on ? value.filter((x) => x !== d) : [...value, d])}
              className={cn("rounded-full border px-3 py-1 text-xs transition", on ? "border-accent bg-accent/15 text-white" : "border-line text-slate-2 hover:text-white")}
            >
              {DEPARTMENT_LABELS[d]}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
