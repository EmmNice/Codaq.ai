"use client";

import { useState } from "react";
import { Download, X } from "lucide-react";
import { Alert, Input, SubmitButton } from "@codaq/ui";
import { api, type Project } from "@/lib/api";
import { useSession } from "./session";

export async function createProject(name: string, description?: string, workspaceId?: string) {
  const ws = workspaceId && workspaceId !== "personal" ? { workspaceId } : {};
  const { project } = await api<{ project: Project }>("/projects", { body: { name: name.slice(0, 80), description, ...ws } });
  return project;
}

/** Short project name from the first prompt (shared with the server). */
export { projectNameFromPrompt as nameFromPrompt } from "@codaq/core";

export function NewProjectDialog({
  open,
  onClose,
  onCreated,
  onImport,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (id: string) => void;
  onImport?: () => void;
}) {
  const { refreshProjects, workspace, workspaceId } = useSession();
  const shared = Boolean(workspace && workspace.role !== "owner");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label="New project">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <form
        className="relative w-full max-w-md rounded-t-2xl border border-line bg-charcoal p-6 sm:rounded-2xl"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const p = await createProject(name.trim(), undefined, shared ? undefined : workspaceId);
            await refreshProjects();
            setName("");
            onCreated(p.projectId);
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <button type="button" onClick={onClose} className="btn-ghost absolute top-3 right-3 p-1.5" aria-label="Close">
          <X className="size-4" />
        </button>
        <h2 className="text-lg font-semibold text-white">New project</h2>
        <p className="mt-1 text-sm text-slate">
          {shared ? `New projects in ${workspace?.name} are created by its owner. This one goes to your personal workspace.` : workspace ? `In ${workspace.name}. Start empty, then describe what to build.` : "Start empty, then describe what to build in the workspace."}
        </p>
        <div className="mt-5 space-y-4">
          {error && <Alert>{error}</Alert>}
          <Input label="Project name" required autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          <SubmitButton busy={busy}>Create project</SubmitButton>
        </div>
        {onImport && (
          <>
            <div className="my-5 flex items-center gap-3 text-xs text-slate">
              <span className="h-px flex-1 bg-line" /> or <span className="h-px flex-1 bg-line" />
            </div>
            <button type="button" onClick={onImport} className="btn-outline w-full py-2.5">
              <Download className="size-4" /> Import from GitHub, GitLab or files
            </button>
          </>
        )}
      </form>
    </div>
  );
}
