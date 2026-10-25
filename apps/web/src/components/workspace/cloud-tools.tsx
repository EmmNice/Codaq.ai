"use client";

import { useState } from "react";
import { Activity, Check, Cloud, Copy, Database, ExternalLink, Globe, Loader2, Rocket, ShieldAlert, Wrench, X } from "lucide-react";
import { formatUsd } from "@codaq/core";
import { Alert } from "@codaq/ui";
import type { Generation, Project, SecurityBlockedDetails } from "@/lib/api";
import { DeployPanel } from "./deploy-panel";
import { cn } from "@codaq/ui";

const TABS = [
  { id: "publish", label: "Publishing", icon: Rocket },
  { id: "deploy", label: "Your cloud", icon: Cloud },
  { id: "domains", label: "Domains", icon: Globe },
  { id: "monitoring", label: "Monitoring", icon: Activity },
  { id: "database", label: "Database", icon: Database },
] as const;

export function CloudTools({
  open,
  onClose,
  project,
  generations,
  publishing,
  publishError,
  publishBlocked,
  onSecurityFix,
  onPublish,
  buildHtml,
}: {
  open: boolean;
  onClose: () => void;
  project: Project;
  generations: Generation[];
  publishing: boolean;
  publishError: string | null;
  publishBlocked?: SecurityBlockedDetails | null;
  onSecurityFix?: () => void;
  onPublish: () => void;
  /** Builds the static single-file version of the app (used by external deploys). */
  buildHtml: () => string;
}) {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("publish");
  const [copied, setCopied] = useState(false);
  if (!open) return null;
  const spent = generations.reduce((s, g) => s + g.chargedMicro, 0);

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Codaq Cloud tools">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <aside className="absolute inset-y-0 right-0 flex w-full max-w-md flex-col border-l border-line-soft bg-charcoal shadow-2xl">
        <div className="flex items-center justify-between border-b border-line-soft px-5 py-4">
          <h2 className="font-semibold text-white">Codaq Cloud</h2>
          <button type="button" onClick={onClose} className="btn-ghost p-1.5" aria-label="Close">
            <X className="size-4" />
          </button>
        </div>
        <div className="flex gap-1 border-b border-line-soft px-3 py-2">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={cn(
                "flex flex-1 flex-col items-center gap-1 rounded-lg px-2 py-2 text-[11px] transition",
                tab === id ? "bg-pink/10 text-white" : "text-slate hover:text-white",
              )}
            >
              <Icon className={cn("size-4", tab === id && "text-pink")} />
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {tab === "publish" && (
            <div className="space-y-4">
              <p className="text-sm text-slate">Publish the current version to a public URL. Re-publish any time to update it.</p>
              {publishBlocked ? <SecurityBlocked details={publishBlocked} message={publishError} onFix={onSecurityFix} /> : publishError && <Alert>{publishError}</Alert>}
              {project.publishedUrl && (
                <div className="rounded-xl border border-success/30 bg-success/5 p-4">
                  <p className="flex items-center gap-2 text-xs font-medium text-success">
                    <span className="size-1.5 rounded-full bg-success" /> Live
                  </p>
                  <p className="mt-2 font-mono text-xs break-all text-white">{project.publishedUrl}</p>
                  <div className="mt-3 flex gap-2">
                    <a href={project.publishedUrl} target="_blank" rel="noreferrer" className="btn-outline flex-1 px-3 py-1.5 text-xs">
                      Open <ExternalLink className="size-3.5" />
                    </a>
                    <button
                      type="button"
                      className="btn-outline flex-1 px-3 py-1.5 text-xs"
                      onClick={async () => {
                        await navigator.clipboard.writeText(project.publishedUrl!);
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                      }}
                    >
                      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy link"}
                    </button>
                  </div>
                </div>
              )}
              <button type="button" onClick={onPublish} disabled={publishing || project.fileCount === 0} className="btn-primary w-full py-2.5">
                {publishing ? <Loader2 className="size-4 animate-spin" /> : <Rocket className="size-4" />}
                {project.publishedUrl ? "Publish update" : "Publish"}
              </button>
              <p className="text-xs text-slate">Published apps are public. Free SSL is included.</p>
            </div>
          )}
          {tab === "deploy" && <DeployPanel projectId={project.projectId} buildHtml={buildHtml} onSecurityFix={onSecurityFix} />}
          {tab === "domains" && (
            <ComingSoon title="Custom domains" body="Connect your own domain (like app.yourcompany.com) with automatic SSL. Available on Plus and above soon." />
          )}
          {tab === "monitoring" && (
            <div className="space-y-3">
              {[
                ["Version", `v${project.version}`],
                ["Files", String(project.fileCount)],
                ["AI generations", String(generations.length)],
                ["AI credits used", formatUsd(spent, { precision: 4 })],
                ["Status", project.publishedUrl ? "Published" : "Not published"],
              ].map(([k, v]) => (
                <div key={k} className="flex items-center justify-between rounded-xl border border-line-soft bg-obsidian px-4 py-3 text-sm">
                  <span className="text-slate">{k}</span>
                  <span className="font-mono text-white">{v}</span>
                </div>
              ))}
              <p className="text-xs text-slate">Live request metrics for published apps are coming soon.</p>
            </div>
          )}
          {tab === "database" && (
            <ComingSoon title="Managed database" body="Give your app real tables (Users, Products, Orders) with one click. Until then, apps store demo data in the browser." />
          )}
        </div>
      </aside>
    </div>
  );
}

function ComingSoon({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-xl border border-dashed border-line p-6 text-center">
      <p className="font-medium text-white">{title}</p>
      <p className="mt-2 text-sm text-slate">{body}</p>
      <span className="mt-4 inline-block rounded-full border border-line px-2.5 py-0.5 text-[11px] text-slate">Coming soon</span>
    </div>
  );
}

/** Publishing or deploying was refused because of unresolved Critical/High security findings. */
export function SecurityBlocked({ details, message, onFix }: { details: SecurityBlockedDetails; message?: string | null; onFix?: () => void }) {
  return (
    <div className="space-y-3 rounded-xl border border-danger/30 bg-danger/[0.06] p-4">
      <p className="flex items-center gap-2 text-sm font-medium text-danger">
        <ShieldAlert className="size-4" /> Not published: security problems found
      </p>
      {message && <p className="text-xs leading-relaxed text-slate-2">{message}</p>}
      <ul className="space-y-2">
        {details.findings.map((f, i) => (
          <li key={i} className="text-xs leading-snug">
            <span className="mr-1.5 font-semibold text-danger uppercase">{f.severity}</span>
            <span className="text-white">{f.title}</span>
            <span className="block font-mono text-[11px] text-slate">
              {f.file}
              {f.line ? `:${f.line}` : ""}
            </span>
            {f.fix && <span className="block text-slate-2">Fix: {f.fix}</span>}
          </li>
        ))}
      </ul>
      {onFix && (
        <button type="button" onClick={onFix} className="btn-primary w-full py-2 text-sm">
          <Wrench className="size-4" /> Fix with Codaq (free)
        </button>
      )}
      <p className="text-[11px] text-slate">Security fixes don&apos;t use your credit. Medium and Low findings are reported but never block publishing.</p>
    </div>
  );
}
