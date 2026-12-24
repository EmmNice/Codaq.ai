"use client";

import { useState } from "react";
import { DEPARTMENT_DESCRIPTIONS, DEPARTMENT_LABELS } from "@codaq/core";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, inputClass } from "@/components/ui";
import { adminApi, roleLabel } from "@/lib/admin-api";

/** The signed-in staff member's own profile: name and title (editable), role and departments (set by a staff manager). */
export default function ProfilePage() {
  const { staff, setStaff } = useStaff();
  const [fullName, setFullName] = useState(staff.name ?? "");
  const [title, setTitle] = useState(staff.title ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const { profile } = await adminApi.updateProfile({ fullName: fullName.trim(), title: title.trim() || undefined });
      setStaff({ ...staff, name: profile.fullName, title: profile.title, departments: profile.departments, profileComplete: true });
      setSaved(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const departments = staff.departments ?? [];
  return (
    <Shell title="Your profile">
      <ErrorNote error={error} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Profile">
          <form onSubmit={save} className="space-y-3 p-4">
            <label className="block">
              <span className="text-xs font-medium text-slate-2">Full name</span>
              <input required value={fullName} maxLength={80} onChange={(e) => setFullName(e.target.value)} autoComplete="name" className={`${inputClass} mt-1.5`} />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-2">Job title</span>
              <input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Billing specialist" className={`${inputClass} mt-1.5`} />
            </label>
            <p className="text-[11px] text-slate">Your name appears in the audit log, ticket history and hand-overs. Customers see your first name on replies.</p>
            <div className="flex items-center gap-3">
              <button type="submit" disabled={busy || !fullName.trim()} className="btn-primary px-4 py-2 text-sm">{busy ? "Saving…" : "Save"}</button>
              {saved && <span className="text-xs text-success">Saved</span>}
            </div>
          </form>
        </Card>
        <Card title="Access">
          <div className="space-y-4 p-4 text-sm">
            <div>
              <p className="text-xs text-slate">Email</p>
              <p className="text-white">{staff.email}</p>
            </div>
            <div>
              <p className="text-xs text-slate">Role</p>
              <p className="text-white">{roleLabel(staff.role)}</p>
            </div>
            <div>
              <p className="text-xs text-slate">Departments</p>
              {departments.length ? (
                <ul className="mt-1 space-y-1.5">
                  {departments.map((d) => (
                    <li key={d}>
                      <span className="text-white">{DEPARTMENT_LABELS[d]}</span>
                      <span className="block text-[11px] text-slate">{DEPARTMENT_DESCRIPTIONS[d]}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-slate-2">None yet. A super admin can add you to departments on Staff &amp; access.</p>
              )}
            </div>
            <p className="text-[11px] text-slate">Your role and departments are set by a super admin.</p>
          </div>
        </Card>
      </div>
    </Shell>
  );
}
