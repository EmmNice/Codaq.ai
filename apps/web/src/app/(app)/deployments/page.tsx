"use client";

import Link from "next/link";
import { ExternalLink, Rocket } from "lucide-react";
import { useSession } from "@/components/app/session";
import { AppShell } from "@/components/app/sidebar";
import { timeAgo } from "@/lib/time";

export default function DeploymentsPage() {
  const { projects } = useSession();
  const live = projects.filter((p) => p.publishedUrl);
  return (
    <AppShell>
      <div className="mx-auto max-w-5xl px-5 pt-20 pb-16 lg:pt-12">
        <h1 className="text-2xl font-bold text-white">Deployments</h1>
        <p className="mt-1 text-sm text-slate">Apps you&apos;ve published to the web.</p>
        {live.length === 0 ? (
          <div className="mt-8 rounded-2xl border border-dashed border-line p-10 text-center">
            <Rocket className="mx-auto size-7 text-pink" />
            <p className="mt-3 text-sm text-slate">Nothing published yet. Open a project and click Publish.</p>
          </div>
        ) : (
          <ul className="mt-6 space-y-3">
            {live.map((p) => (
              <li key={p.projectId} className="card flex items-center gap-4 p-4">
                <span className="size-2 rounded-full bg-success shadow-[0_0_10px] shadow-success" />
                <div className="min-w-0 flex-1">
                  <Link href={`/workspace?p=${p.projectId}`} className="font-medium text-white hover:text-pink">
                    {p.name}
                  </Link>
                  <p className="truncate font-mono text-xs text-slate">{p.publishedUrl}</p>
                </div>
                <span className="text-xs text-slate">{timeAgo(p.updatedAt)}</span>
                <a href={p.publishedUrl} target="_blank" rel="noreferrer" className="btn-outline px-3 py-1.5 text-xs">
                  Open <ExternalLink className="size-3.5" />
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </AppShell>
  );
}
