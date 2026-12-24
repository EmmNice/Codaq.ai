"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Activity, Check, Cloud, Copy, Database, ExternalLink, Globe, KeyRound, Loader2, Rocket, ScrollText, ShieldAlert, Wrench, X } from "lucide-react";
import { can, formatUsd } from "@codaq/core";
import { Alert } from "@codaq/ui";
import type { Generation, Project, SecurityBlockedDetails } from "@/lib/api";
import { confirmDialog } from "@/components/app/confirm";
import { DeployPanel } from "./deploy-panel";
import { KeysPanel } from "./keys-panel";
import { DomainsPanel, MonitoringPanel } from "./cloud-panels";
import { cn } from "@codaq/ui";

const TABS = [
  { id: "publish", label: "Publishing", icon: Rocket },
  { id: "deploy", label: "Your cloud", icon: Cloud },
  { id: "domains", label: "Domains", icon: Globe },
  { id: "monitoring", label: "Monitoring", icon: Activity },
  { id: "database", label: "Database", icon: Database },
  { id: "keys", label: "Keys & tokens", icon: KeyRound },
  { id: "rules", label: "Rules", icon: ScrollText },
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
  onAsk,
  onRulesSaved,
  onUnpublished,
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
  /** Sends a request to Codaq (e.g. "add a database") and closes the sheet. */
  onAsk?: (prompt: string) => void;
  onRulesSaved?: (rules: string) => void;
  /** Called after the owner unpublishes the app. */
  onUnpublished?: () => void;
}) {
  const [unpublishing, setUnpublishing] = useState(false);
  const [unpublishError, setUnpublishError] = useState<string | null>(null);
  const unpublish = async () => {
    const ok = await confirmDialog({
      title: "Unpublish this app?",
      body: `${project.publishedUrl} stops working within a minute. Your project and its history stay. You can publish again any time, and it gets the same address.`,
      confirmLabel: "Unpublish",
      danger: true,
    });
    if (!ok) return;
    setUnpublishing(true);
    setUnpublishError(null);
    try {
      await api(`/projects/${project.projectId}/publish`, { method: "DELETE" });
      onUnpublished?.();
    } catch (e) {
      setUnpublishError((e as Error).message);
    } finally {
      setUnpublishing(false);
    }
  };
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("publish");
  const [copied, setCopied] = useState(false);
  const [launchReady, setLaunchReady] = useState(false);
  if (!open) return null;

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
        {/* Scrolls sideways on narrow screens so every tab stays reachable. */}
        <div role="tablist" className="no-scrollbar flex shrink-0 snap-x gap-1 overflow-x-auto overscroll-x-contain border-b border-line-soft px-3 py-2 [-webkit-overflow-scrolling:touch]">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={(e) => {
                setTab(id);
                e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
              }}
              className={cn(
                "flex min-w-[4.75rem] shrink-0 snap-start flex-col items-center gap-1 rounded-lg px-2.5 py-2 text-[11px] whitespace-nowrap transition",
                tab === id ? "bg-pink/10 text-white" : "text-slate hover:text-white",
              )}
            >
              <Icon className={cn("size-4", tab === id && "text-pink")} />
              {label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 [-webkit-overflow-scrolling:touch]">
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
              <LaunchChecklistCard projectId={project.projectId} version={project.version} onReady={setLaunchReady} />
              <button type="button" onClick={onPublish} disabled={publishing || project.fileCount === 0} className={cn("w-full py-2.5", launchReady ? "btn-primary" : "btn-outline")}>
                {publishing ? <Loader2 className="size-4 animate-spin" /> : <Rocket className="size-4" />}
                {launchReady ? (project.publishedUrl ? "Publish update" : "Publish") : project.publishedUrl ? "Publish update (test version)" : "Publish a test version"}
              </button>
              <p className="text-xs text-slate">
                Published apps are public. Free SSL is included.
                {!launchReady && " Until the checklist passes, share it for testing only, not with real customers."}
              </p>
              {unpublishError && <Alert>{unpublishError}</Alert>}
              {project.publishedUrl && can(project.role ?? "owner", "publish") && (
                <button type="button" onClick={() => void unpublish()} disabled={unpublishing || publishing} className="btn-ghost w-full py-2 text-sm text-[#ffb3c1] hover:text-danger">
                  {unpublishing ? <Loader2 className="size-4 animate-spin" /> : null} Unpublish
                </button>
              )}
            </div>
          )}
          {tab === "deploy" && <DeployPanel projectId={project.projectId} buildHtml={buildHtml} onSecurityFix={onSecurityFix} shared={(project.role ?? "owner") !== "owner"} />}
          {tab === "domains" && <DomainsPanel project={project} />}
          {tab === "monitoring" && <MonitoringPanel project={project} generations={generations} />}
          {tab === "database" && <DatabasePanel projectId={project.projectId} onAsk={onAsk} />}
          {tab === "keys" && <KeysPanel projectId={project.projectId} />}
          {tab === "rules" && <RulesPanel project={project} onSaved={onRulesSaved} />}
        </div>
      </aside>
    </div>
  );
}

interface LaunchItemView {
  id: string;
  level: "required" | "recommended" | "owner";
  label: string;
  status: "pass" | "fail" | "unknown";
  detail?: string;
}

/**
 * The go-live checklist: what has to be true before the app is ready for real users. Publishing
 * stays possible (to share a test version), but it isn't presented as ready until nothing is open.
 */
function LaunchChecklistCard({ projectId, version, onReady }: { projectId: string; version?: number; onReady: (ready: boolean) => void }) {
  const [data, setData] = useState<{ ready: boolean; headline: string; items: LaunchItemView[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let live = true;
    api<{ ready: boolean; headline: string; items: LaunchItemView[] }>(`/projects/${projectId}/launch`).then(
      (d) => {
        if (!live) return;
        setData(d);
        onReady(d.ready);
      },
      (e) => live && setError((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [projectId, version, onReady]);
  if (error) return <p className="text-xs text-slate">The go-live checklist couldn&apos;t load: {error}</p>;
  if (!data) return <p className="flex items-center gap-2 text-xs text-slate"><Loader2 className="size-3.5 animate-spin" /> Checking whether the app is ready to go live…</p>;
  const group = (level: LaunchItemView["level"], title: string) => {
    const items = data.items.filter((i) => i.level === level && (all || level === "owner" || i.status !== "pass"));
    if (!items.length) return null;
    return (
      <div>
        <p className="mb-1 text-[11px] font-medium tracking-wide text-slate uppercase">{title}</p>
        <ul className="space-y-1.5">
          {items.map((i) => (
            <li key={i.id} className="flex items-start gap-2 text-xs">
              {i.status === "pass" ? <Check className="mt-[1px] size-3.5 shrink-0 text-success" /> : i.status === "fail" ? <X className="mt-[1px] size-3.5 shrink-0 text-danger" /> : <span className="mt-[5px] size-2 shrink-0 rounded-full border border-slate" />}
              <span className="text-white/85">
                {i.label}
                {i.detail && <span className="block text-slate">{i.detail}</span>}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  };
  return (
    <div className={cn("space-y-3 rounded-xl border p-4", data.ready ? "border-success/30 bg-success/5" : "border-white/10 bg-white/[0.03]")} data-testid="launch-checklist">
      <p className={cn("text-sm font-medium", data.ready ? "text-success" : "text-white")}>{data.headline}</p>
      {group("required", data.ready ? "Required" : "Required before going live")}
      {group("recommended", "Recommended")}
      {group("owner", "Check yourself")}
      <button type="button" onClick={() => setAll((v) => !v)} className="text-xs text-slate underline-offset-2 hover:text-white hover:underline">
        {all ? "Hide passed checks" : `Show all checks (${data.items.filter((i) => i.status === "pass").length} passed)`}
      </button>
    </div>
  );
}

/**
 * Project rules ("steering"): standing instructions Codaq follows in every task of this project,
 * so the owner doesn't repeat them ("Always use our brand colours", "Our customers are nurses").
 */
function RulesPanel({ project, onSaved }: { project: Project; onSaved?: (rules: string) => void }) {
  const [rules, setRules] = useState(project.rules ?? "");
  const [saved, setSaved] = useState(project.rules ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const owner = can(project.role ?? "owner", "settings");
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ rules: string }>(`/projects/${project.projectId}/settings`, { method: "PUT", body: { rules } });
      setRules(r.rules);
      setSaved(r.rules);
      onSaved?.(r.rules);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate">Things Codaq should always keep in mind for this project. They apply to every request, so you don&apos;t have to repeat them.</p>
      <textarea
        value={rules}
        onChange={(e) => setRules(e.target.value)}
        disabled={!owner || busy}
        maxLength={4000}
        rows={9}
        placeholder={"For example:\n- Our brand colours are deep green and cream\n- The app is for nurses on night shifts: big buttons, dark mode\n- Prices are in naira\n- Never change the logo"}
        className="block w-full resize-y rounded-xl border border-line bg-obsidian px-3 py-2.5 text-sm text-white outline-none placeholder:text-slate focus:border-pink/60"
      />
      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] text-slate">{owner ? `${rules.length}/4000 · never put passwords or keys here` : "Only the owner or an admin can change the rules."}</span>
        {owner && (
          <button type="button" onClick={save} disabled={busy || rules === saved} className="btn-primary px-4 py-1.5 text-xs">
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : rules === saved ? <Check className="size-3.5" /> : null} {rules === saved ? "Saved" : "Save rules"}
          </button>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

interface DatabaseInfo {
  available: boolean;
  database: { engine: string; host: string; createdAt: string } | null;
  included?: number;
}

/** The project's managed database: attached or not, and a one-tap way to add one. */
function DatabasePanel({ projectId, onAsk }: { projectId: string; onAsk?: (prompt: string) => void }) {
  const [info, setInfo] = useState<DatabaseInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<DatabaseInfo>(`/projects/${projectId}/database`).then(setInfo, (e) => setError((e as Error).message));
  }, [projectId]);
  if (error) return <Alert>{error}</Alert>;
  if (!info)
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="size-5 animate-spin text-slate" />
      </div>
    );
  if (!info.available) return <ComingSoon title="Managed database" body="Give your app real tables (users, products, orders). Until then, apps keep demo data in the browser." />;
  if (info.database)
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-success/30 bg-success/5 p-4">
          <p className="flex items-center gap-2 text-xs font-medium text-success">
            <span className="size-1.5 rounded-full bg-success" /> Connected
          </p>
          <p className="mt-2 text-sm text-white">Your app stores its data in its own database.</p>
          <dl className="mt-3 space-y-1.5 text-xs">
            <div className="flex justify-between gap-3">
              <dt className="text-slate">Type</dt>
              <dd className="text-white">{info.database.engine}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate">Added</dt>
              <dd className="text-white">{new Date(info.database.createdAt).toLocaleDateString()}</dd>
            </div>
          </dl>
        </div>
        <p className="text-xs leading-relaxed text-slate">
          Codaq keeps the connection settings in the project&apos;s secure environment variables, and your app connects with short-lived keys. Ask Codaq to add tables or change what the app stores.
        </p>
        {onAsk && (
          <button type="button" onClick={() => onAsk("Show me what my app stores in its database, and suggest anything that's missing.")} className="btn-outline w-full py-2 text-sm">
            <Database className="size-4" /> Ask Codaq about my data
          </button>
        )}
      </div>
    );
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-line-soft bg-obsidian p-4">
        <p className="font-medium text-white">Give your app a real database</p>
        <p className="mt-1.5 text-sm leading-relaxed text-slate">
          Save sign-ups, orders, bookings and anything else your app needs, so it&apos;s still there tomorrow and for every visitor. Codaq sets it up, connects your app and creates the tables.
        </p>
        <p className="mt-2 text-xs text-slate">Your plan includes {info.included ?? 1} database{(info.included ?? 1) === 1 ? "" : "s"}. Storage and use are billed from your credit.</p>
      </div>
      {onAsk && (
        <button
          type="button"
          onClick={() => onAsk("Add a managed database to this app and store its data there (create the tables it needs and connect the app to it).")}
          className="btn-primary w-full py-2.5"
        >
          <Database className="size-4" /> Add a database
        </button>
      )}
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
            <span className="text-white">{f.title.split(":")[0]}</span>
            {f.fix && <span className="block text-slate-2">{f.fix}</span>}
          </li>
        ))}
      </ul>
      {onFix && (
        <button type="button" onClick={onFix} className="btn-primary w-full py-2 text-sm">
          <Wrench className="size-4" /> Fix it for me (free)
        </button>
      )}
      <p className="text-[11px] text-slate">Security fixes don&apos;t use your credit. Smaller issues never block publishing.</p>
    </div>
  );
}
