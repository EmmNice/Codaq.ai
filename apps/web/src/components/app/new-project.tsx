"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { Alert, Input, SubmitButton } from "@codaq/ui";
import { api, type Project } from "@/lib/api";
import { useSession } from "./session";

export async function createProject(name: string, description?: string) {
  const { project } = await api<{ project: Project }>("/projects", { body: { name: name.slice(0, 80), description } });
  return project;
}

/** Derives a short project name from a prompt ("Build a CRM in React…" → "CRM in React"). */
export function nameFromPrompt(prompt: string): string {
  const cleaned = prompt
    .replace(/^(please\s+)?(build|create|make|generate|design|develop)\s+(me\s+)?(an?|the)?\s*/i, "")
    .replace(/[.!?].*$/s, "")
    .trim();
  const words = cleaned.split(/\s+/).slice(0, 6).join(" ");
  const name = words.charAt(0).toUpperCase() + words.slice(1);
  return name.length >= 3 ? name.slice(0, 60) : "Untitled app";
}

export function NewProjectDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const { refreshProjects } = useSession();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="New project">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <form
        className="card relative w-full max-w-md p-6"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const p = await createProject(name.trim());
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
        <p className="mt-1 text-sm text-slate">Start empty, then describe what to build in the workspace.</p>
        <div className="mt-5 space-y-4">
          {error && <Alert>{error}</Alert>}
          <Input label="Project name" required autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          <SubmitButton busy={busy}>Create project</SubmitButton>
        </div>
      </form>
    </div>
  );
}
