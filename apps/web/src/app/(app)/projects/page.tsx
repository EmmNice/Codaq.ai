"use client";

import { can, ROLE_LABELS } from "@codaq/core";
import { confirmDialog } from "@/components/app/confirm";
import Link from "next/link";
import { useState } from "react";
import { Globe, Loader2, Search, Settings2, Trash2, Users } from "lucide-react";
import { ProjectSettingsDialog } from "@/components/app/project-settings";
import type { Project } from "@/lib/api";
import { account } from "@/lib/api";
import { useSession } from "@/components/app/session";
import { timeAgo } from "@/lib/time";

export default function ProjectsPage() {
  const { projects, refreshProjects } = useSession();
  const [deleting, setDeleting] = useState<string | null>(null);
  const [settingsFor, setSettingsFor] = useState<Project | null>(null);
  const [error, setError] = useState<string | null>(null);
  const remove = async (id: string, name: string) => {
    if (!(await confirmDialog({ title: `Delete "${name}"?`, body: "Its files, published app and database are deleted for good.", confirmLabel: "Delete project", danger: true }))) return;
    setDeleting(id);
    setError(null);
    try {
      await account.deleteProject(id);
      await refreshProjects();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDeleting(null);
    }
  };
  const [q, setQ] = useState("");
  const list = projects.filter((p) => p.name.toLowerCase().includes(q.toLowerCase()));

  return (
    <>
      <div className="mx-auto max-w-5xl px-5 pt-8 pb-16 lg:pt-12">
        <h1 className="text-2xl font-bold text-white">Library</h1>
        <p className="mt-1 text-sm text-slate">All your projects.</p>
        <div className="relative mt-6 max-w-sm">
          <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search projects"
            aria-label="Search projects"
            className="w-full rounded-xl border border-line bg-charcoal py-2 pr-3 pl-9 text-sm text-white outline-none focus:border-pink/60"
          />
        </div>
        {error && <p className="mt-4 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-[#ffb3c1]">{error}</p>}
        <div className="mt-6 overflow-hidden rounded-2xl border border-line-soft">
          {list.length === 0 ? (
            <p className="p-8 text-center text-sm text-slate">No projects found.</p>
          ) : (
            <ul className="divide-y divide-line-soft">
              {list.map((p) => (
                <li key={p.projectId} className="flex items-center bg-charcoal transition hover:bg-charcoal-2">
                  <Link href={`/workspace?p=${p.projectId}`} className="flex min-w-0 flex-1 items-center gap-4 px-5 py-4">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-white">{p.name}</p>
                      <p className="truncate text-xs text-slate">{p.description ?? `${p.fileCount} files`}</p>
                    </div>
                    {p.role && p.role !== "owner" && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] text-slate-2" title={`Shared with you: ${ROLE_LABELS[p.role]}`}>
                        <Users className="size-3" /> {ROLE_LABELS[p.role]}
                      </span>
                    )}
                    {p.publishedUrl && <Globe className="size-4 text-success" aria-label="Published" />}
                    <span className="text-xs text-slate">v{p.version}</span>
                    <span className="w-20 text-right text-xs text-slate">{timeAgo(p.updatedAt)}</span>
                  </Link>
                  {(p.role ?? "owner") === "owner" && (
                  <button type="button" onClick={() => setSettingsFor(p)} aria-label={`Settings for ${p.name}`} title="Project settings" className="rounded-lg p-2 text-slate transition hover:bg-white/[0.06] hover:text-white">
                    <Settings2 className="size-4" />
                  </button>
                  )}
                  {can(p.role ?? "owner", "delete") && (
                  <button type="button" onClick={() => void remove(p.projectId, p.name)} disabled={deleting !== null} aria-label={`Delete ${p.name}`} title="Delete project" className="mr-3 rounded-lg p-2 text-slate transition hover:bg-danger/10 hover:text-danger">
                    {deleting === p.projectId ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                  </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {settingsFor && <ProjectSettingsDialog project={settingsFor} onClose={() => setSettingsFor(null)} />}
    </>
  );
}
