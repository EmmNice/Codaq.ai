"use client";

import Link from "next/link";
import { AlertTriangle, CheckCircle2, ExternalLink, Globe, Rocket } from "lucide-react";
import { cn } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import type { Project } from "@/lib/api";
import { timeAgo } from "@/lib/time";

const PROVIDER: Record<string, string> = { vercel: "Vercel", netlify: "Netlify", railway: "Railway" };

function Status({ p }: { p: Project }) {
  const behind = p.publishedUrl && p.publishedVersion !== undefined ? p.version - p.publishedVersion : 0;
  if (!p.publishedUrl && !Object.keys(p.deployments ?? {}).length) {
    return <span className="rounded-full bg-white/[0.06] px-2.5 py-0.5 text-xs font-medium text-slate-2">Not live</span>;
  }
  if (behind > 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2.5 py-0.5 text-xs font-medium text-warning">
        <AlertTriangle className="size-3" /> {behind} unpublished change{behind > 1 ? "s" : ""}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2.5 py-0.5 text-xs font-medium text-success">
      <CheckCircle2 className="size-3" /> Live
    </span>
  );
}

export default function DeploymentsPage() {
  const { projects } = useSession();
  const live = projects.filter((p) => p.publishedUrl || Object.keys(p.deployments ?? {}).length);
  const notLive = projects.filter((p) => !live.includes(p) && p.fileCount > 0);

  return (
    <div className="mx-auto max-w-5xl px-5 pt-8 pb-16 lg:pt-12">
      <h1 className="text-2xl font-bold text-white">Deployments</h1>
      <p className="mt-1 text-sm text-slate">Where your apps are live, and what still needs publishing. Ask Codaq in any project to get it production-ready for the cloud you choose.</p>

      {live.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-dashed border-line p-10 text-center">
          <Rocket className="mx-auto size-7 text-pink" />
          <p className="mt-3 text-sm text-slate">Nothing is live yet. Open a project and click Publish, or deploy it to your own Vercel, Netlify or Railway account.</p>
        </div>
      ) : (
        <ul className="mt-6 space-y-3">
          {live.map((p) => (
            <li key={p.projectId} className="card p-4 sm:p-5">
              <div className="flex flex-wrap items-center gap-3">
                <Link href={`/workspace?p=${p.projectId}`} className="min-w-0 flex-1 truncate font-medium text-white hover:text-pink">
                  {p.name}
                </Link>
                <Status p={p} />
              </div>
              <ul className="mt-3 space-y-2 text-sm">
                {p.publishedUrl && (
                  <Target label="Codaq hosting" url={p.publishedUrl} when={p.publishedAt ?? p.updatedAt} />
                )}
                {Object.entries(p.deployments ?? {}).map(([k, d]) => (
                  <Target key={k} label={PROVIDER[k] ?? k} url={d.url} when={d.deployedAt} note={d.mode === "setup-only" ? "set up — connect your repo to finish" : undefined} />
                ))}
                <li className="flex items-center gap-2 text-xs text-slate">
                  <Globe className="size-3.5" /> No custom domain
                </li>
              </ul>
            </li>
          ))}
        </ul>
      )}

      {notLive.length > 0 && (
        <section className="mt-10">
          <h2 className="text-sm font-semibold tracking-wider text-slate uppercase">Not live yet</h2>
          <ul className="mt-3 divide-y divide-line-soft overflow-hidden rounded-2xl border border-line-soft">
            {notLive.map((p) => (
              <li key={p.projectId}>
                <Link href={`/workspace?p=${p.projectId}`} className="flex items-center gap-3 bg-charcoal px-5 py-3.5 transition hover:bg-charcoal-2">
                  <span className="min-w-0 flex-1 truncate text-sm text-white">{p.name}</span>
                  <span className="text-xs text-slate">edited {timeAgo(p.updatedAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Target({ label, url, when, note }: { label: string; url?: string; when?: string; note?: string }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="w-28 shrink-0 text-xs text-slate">{label}</span>
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" className={cn("inline-flex min-w-0 items-center gap-1 truncate font-mono text-xs text-slate-2 hover:text-pink")}>
          <span className="truncate">{url.replace(/^https?:\/\//, "")}</span> <ExternalLink className="size-3 shrink-0" />
        </a>
      ) : (
        <span className="text-xs text-slate">no URL</span>
      )}
      {note && <span className="text-xs text-warning">{note}</span>}
      {when && <span className="ml-auto text-xs text-slate">{timeAgo(when)}</span>}
    </li>
  );
}
