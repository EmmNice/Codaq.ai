"use client";

import { useEffect, useState } from "react";
import { Loader2, Lock, Search, X } from "lucide-react";
import { Alert, cn, Spinner } from "@codaq/ui";
import { GitConnect } from "@/components/app/git-connect";
import { GitHostIcon } from "@/components/app/git-icons";
import { GIT_INFO, importApi, integrationsApi, startGitSignIn, type Connected, type GitHost, type RepoSummary } from "@/lib/integrations";

/**
 * Picks the repository the agent will work on, from the chat. The repository is brought into this
 * (empty) project and stays linked: the agent pushes its changes to its own branch and opens a
 * pull/merge request.
 */
/** Without `projectId` (home chat box) the repository becomes a new project; `onLinked` gets its id. */
export function RepoPicker({ projectId, onClose, onLinked }: { projectId?: string; onClose: () => void; onLinked: (projectId: string) => Promise<void> }) {
  const [host, setHost] = useState<GitHost>("github");
  const [connected, setConnected] = useState<Connected[] | null>(null);
  const [repos, setRepos] = useState<RepoSummary[] | null>(null);
  const [needsInstall, setNeedsInstall] = useState(false);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const here = typeof window === "undefined" ? undefined : `${location.pathname}${location.search}`;

  const loadConnections = async () => setConnected((await integrationsApi.list()).connected);
  useEffect(() => {
    let alive = true;
    integrationsApi
      .list()
      .then((r) => alive && setConnected(r.connected))
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, []);
  const account = connected?.find((c) => c.provider === host);

  useEffect(() => {
    if (!account) return;
    let alive = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRepos(null);
    importApi
      .repos(host)
      .then((r) => {
        if (!alive) return;
        setRepos(r.repos);
        setNeedsInstall(Boolean(r.needsInstall));
      })
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [account, host]);

  const pick = async (repo: RepoSummary) => {
    setBusy(repo.fullName);
    setError(null);
    try {
      const res = await importApi.fromGit({ provider: host, repo: repo.fullName, ref: repo.defaultBranch, ...(projectId ? { projectId } : {}) });
      await onLinked(res.project.projectId);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  const shown = (repos ?? []).filter((r) => r.fullName.toLowerCase().includes(filter.toLowerCase()));
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label="Choose a repository">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative flex max-h-[85dvh] w-full max-w-lg flex-col rounded-t-2xl border border-line bg-charcoal sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-line-soft px-5 py-4">
          <div>
            <h2 className="font-semibold text-white">Work on a repository</h2>
            <p className="mt-0.5 text-xs text-slate">Codaq pushes to its own branch and opens a {host === "github" ? "pull" : "merge"} request. Nothing is merged without you.</p>
          </div>
          <button type="button" onClick={onClose} className="btn-ghost p-1.5" aria-label="Close">
            <X className="size-4" />
          </button>
        </div>
        <div className="flex gap-1 px-5 pt-4">
          {(["github", "gitlab"] as const).map((h) => (
            <button
              key={h}
              type="button"
              onClick={() => {
                setHost(h);
                setFilter("");
                setError(null);
              }}
              className={cn("inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm", host === h ? "bg-white/[0.06] text-white" : "text-slate hover:text-white")}
            >
              <GitHostIcon host={h} className="size-4" /> {GIT_INFO[h].label}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {error && <Alert>{error}</Alert>}
          {connected === null ? (
            <div className="flex justify-center py-8">
              <Spinner />
            </div>
          ) : !account || account.authType !== "oauth" ? (
            <div className="space-y-3">
              {account && <p className="text-sm text-slate">Your {GIT_INFO[host].label} account is connected with a token, which can&apos;t push. Sign in to let Codaq work on your repositories.</p>}
              {account ? (
                <button type="button" className="btn-primary px-4 py-2" onClick={() => void startGitSignIn(host, { install: host === "github", returnTo: here })}>
                  <GitHostIcon host={host} className="size-4" /> Sign in with {GIT_INFO[host].label}
                </button>
              ) : (
                <GitConnect host={host} onChange={loadConnections} />
              )}
            </div>
          ) : repos === null ? (
            <div className="flex justify-center py-8">
              <Spinner />
            </div>
          ) : repos.length === 0 ? (
            <div className="py-6 text-center text-sm text-slate">
              <p>{needsInstall ? "Choose which repositories Codaq can work on." : "No repositories you can push to."}</p>
              {host === "github" && (
                <button type="button" className="btn-primary mt-3 px-4 py-2" onClick={() => void startGitSignIn("github", { install: true, returnTo: here })}>
                  <GitHostIcon host="github" className="size-4" /> Choose repositories on GitHub
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="relative">
                <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate" />
                <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search repositories" aria-label="Search repositories" className="w-full rounded-xl border border-line bg-obsidian py-2 pr-3 pl-9 text-sm text-white" />
              </div>
              <ul className="mt-3 divide-y divide-line-soft rounded-xl border border-line-soft">
                {shown.map((r) => (
                  <li key={r.fullName}>
                    <button type="button" disabled={Boolean(busy)} onClick={() => void pick(r)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-white/[0.03] disabled:opacity-60">
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 truncate text-sm font-medium text-white">
                          {r.private && <Lock className="size-3 shrink-0 text-slate" />} {r.fullName}
                        </span>
                        <span className="block truncate text-xs text-slate">{r.description || `Branch ${r.defaultBranch}`}</span>
                      </span>
                      {busy === r.fullName ? <Loader2 className="size-4 animate-spin text-pink" /> : <span className="text-xs text-pink">Use</span>}
                    </button>
                  </li>
                ))}
                {shown.length === 0 && <li className="px-3 py-6 text-center text-sm text-slate">No repositories match “{filter}”.</li>}
              </ul>
              {host === "github" && (
                <button type="button" className="mt-3 text-xs text-pink hover:underline" onClick={() => void startGitSignIn("github", { install: true, returnTo: here })}>
                  Add or remove repositories on GitHub
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
