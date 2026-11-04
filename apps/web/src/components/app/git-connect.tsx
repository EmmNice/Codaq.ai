"use client";

import { confirmDialog } from "@/components/app/confirm";
import { useState } from "react";
import { CheckCircle2, ExternalLink, Loader2 } from "lucide-react";
import { Alert, PasswordInput } from "@codaq/ui";
import { GIT_INFO, integrationsApi, startGitSignIn, type Connected, type GitHost } from "@/lib/integrations";
import { GitHostIcon } from "./git-icons";

/**
 * Connect a GitHub or GitLab account by signing in with it (the provider's own page, where the
 * customer chooses what Codaq may access). Accounts connected earlier with a pasted token still
 * show here and can be switched to sign-in.
 */
export function GitConnect({ host, connected, onChange, compact }: { host: GitHost; connected?: Connected; onChange: () => Promise<void>; compact?: boolean }) {
  const info = GIT_INFO[host];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signIn = async (install?: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await startGitSignIn(host, { install });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  if (connected) {
    const legacy = connected.authType !== "oauth";
    return (
      <div className="space-y-2">
        {error && <Alert>{error}</Alert>}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-success/30 bg-success/[0.06] px-4 py-3 text-sm">
          <span className="inline-flex items-center gap-2 text-slate-2">
            <CheckCircle2 className="size-4 text-success" /> Connected as <span className="font-medium text-white">{connected.account}</span>
          </span>
          <span className="flex items-center gap-3">
            {host === "github" && !legacy && (
              <button type="button" className="text-xs text-pink hover:underline" disabled={busy} onClick={() => void signIn(true)}>
                Choose repositories
              </button>
            )}
            <button
              type="button"
              className="text-xs text-slate hover:text-danger"
              onClick={async () => {
                if (!(await confirmDialog({ title: `Disconnect ${info.label}?`, body: "Codaq will stop working on your repositories.", confirmLabel: "Disconnect", danger: true }))) return;
                await integrationsApi.disconnect(host);
                await onChange();
              }}
            >
              Disconnect
            </button>
          </span>
        </div>
        {legacy && (
          <p className="text-xs text-slate">
            This account was connected with a token, so Codaq can only import from it.{" "}
            <button type="button" className="text-pink hover:underline" disabled={busy} onClick={() => void signIn()}>
              Sign in with {info.label}
            </button>{" "}
            to let Codaq push changes and open {host === "github" ? "pull" : "merge"} requests.
          </p>
        )}
      </div>
    );
  }

  if (info.connect === "oauth") {
    return (
      <div className={compact ? "" : "rounded-xl border border-dashed border-line p-4"}>
        {error && <Alert>{error}</Alert>}
        {!compact && <p className="mb-3 text-sm text-slate">{info.tokenHelp}</p>}
        <button type="button" className="btn-primary px-4 py-2" disabled={busy} onClick={() => void signIn(host === "github")}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <GitHostIcon host={host} className="size-4" />} Connect {info.label}
        </button>
      </div>
    );
  }

  return <TokenConnect host={host} onChange={onChange} />;
}

/** Fallback for providers that only support access tokens. */
function TokenConnect({ host, onChange }: { host: GitHost; onChange: () => Promise<void> }) {
  const info = GIT_INFO[host];
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-3 rounded-xl border border-line bg-obsidian/60 p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          await integrationsApi.connect(host, token.trim());
          setToken("");
          await onChange();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {error && <Alert>{error}</Alert>}
      <PasswordInput label={`${info.label} access token`} autoComplete="off" required minLength={10} value={token} onChange={(e) => setToken(e.target.value)} className="font-mono" />
      <p className="text-xs leading-relaxed text-slate">
        {info.tokenHelp}{" "}
        <a href={info.tokenUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-pink hover:underline">
          Create a token <ExternalLink className="size-3" />
        </a>
      </p>
      <button type="submit" disabled={busy} className="btn-primary px-4 py-2">
        {busy && <Loader2 className="size-4 animate-spin" />} Connect
      </button>
    </form>
  );
}
