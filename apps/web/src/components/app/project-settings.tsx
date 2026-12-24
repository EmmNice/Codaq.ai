"use client";

import Link from "next/link";
import { useState } from "react";
import { Loader2, Lock, X } from "lucide-react";
import { Alert, Select, Switch } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { projectSettingsApi, type Project } from "@/lib/api";

/** Owner settings for one project: its workspace and the "Made with Codaq" badge. */
export function ProjectSettingsDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const { me, workspaces, refreshProjects } = useSession();
  const [workspaceId, setWorkspaceId] = useState(project.workspaceId ?? "personal");
  const [hideBadge, setHideBadge] = useState(Boolean(project.hideBadge));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const canHide = me.limits.removeBadge;
  const owned = workspaces.filter((w) => w.role === "owner");

  const save = async () => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      if (workspaceId !== (project.workspaceId ?? "personal")) await projectSettingsApi.update(project.projectId, { workspaceId });
      let republish = false;
      if (hideBadge !== Boolean(project.hideBadge)) {
        const r = await projectSettingsApi.update(project.projectId, { hideBadge });
        republish = Boolean(r.republishNeeded);
      }
      await refreshProjects();
      // Stay open to say why the live site hasn't changed yet; otherwise close.
      if (republish) setNote("Saved. Publish the app again to apply the badge change to the live site.");
      else onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label="Project settings">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-md rounded-t-2xl border border-line bg-charcoal p-6 sm:rounded-2xl">
        <button type="button" onClick={onClose} className="btn-ghost absolute top-3 right-3 p-1.5" aria-label="Close">
          <X className="size-4" />
        </button>
        <h2 className="text-lg font-semibold text-white">Project settings</h2>
        <p className="mt-1 truncate text-sm text-slate">{project.name}</p>
        <div className="mt-5 space-y-5">
          {error && <Alert>{error}</Alert>}
          {note && <Alert kind="success">{note}</Alert>}
          <Select
            label="Workspace"
            value={workspaceId}
            onChange={setWorkspaceId}
            options={[{ value: "personal", label: "Personal workspace" }, ...owned.map((w) => ({ value: w.workspaceId, label: w.name }))]}
          />
          <div className="flex items-start justify-between gap-4 rounded-xl border border-line-soft p-4">
            <div>
              <p className="text-sm font-medium text-white">Hide &quot;Made with Codaq&quot; badge</p>
              <p className="mt-0.5 text-xs text-slate">
                {canHide ? "Removes the small badge from the published app." : (
                  <>
                    <Lock className="mr-1 inline size-3" />
                    Available on Plus and higher. <Link href="/billing" className="text-pink hover:underline">Upgrade</Link>
                  </>
                )}
              </p>
            </div>
            <Switch label="Hide Made with Codaq badge" checked={hideBadge} disabled={!canHide} onChange={setHideBadge} />
          </div>
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className="btn-ghost px-4 py-2" onClick={onClose}>
            {note ? "Done" : "Cancel"}
          </button>
          {!note && (
            <button type="button" disabled={busy} onClick={() => void save()} className="btn-primary px-4 py-2">
              {busy && <Loader2 className="size-4 animate-spin" />} Save
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
