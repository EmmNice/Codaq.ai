"use client";

import Link from "next/link";
import { useState } from "react";
import { Globe, Search } from "lucide-react";
import { useSession } from "@/components/app/session";
import { AppShell } from "@/components/app/sidebar";
import { timeAgo } from "@/lib/time";

export default function ProjectsPage() {
  const { projects } = useSession();
  const [q, setQ] = useState("");
  const list = projects.filter((p) => p.name.toLowerCase().includes(q.toLowerCase()));

  return (
    <AppShell>
      <div className="mx-auto max-w-5xl px-5 pt-20 pb-16 lg:pt-12">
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
        <div className="mt-6 overflow-hidden rounded-2xl border border-line-soft">
          {list.length === 0 ? (
            <p className="p-8 text-center text-sm text-slate">No projects found.</p>
          ) : (
            <ul className="divide-y divide-line-soft">
              {list.map((p) => (
                <li key={p.projectId}>
                  <Link href={`/workspace?p=${p.projectId}`} className="flex items-center gap-4 bg-charcoal px-5 py-4 transition hover:bg-charcoal-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-white">{p.name}</p>
                      <p className="truncate text-xs text-slate">{p.description ?? `${p.fileCount} files`}</p>
                    </div>
                    {p.publishedUrl && <Globe className="size-4 text-success" aria-label="Published" />}
                    <span className="text-xs text-slate">v{p.version}</span>
                    <span className="w-20 text-right text-xs text-slate">{timeAgo(p.updatedAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </AppShell>
  );
}
