"use client";

import { useState } from "react";
import { CheckCircle2, ExternalLink, Loader2 } from "lucide-react";
import { Alert, PasswordInput } from "@codaq/ui";
import { GIT_INFO, integrationsApi, type Connected, type GitHost } from "@/lib/integrations";
import { GitHostIcon } from "./git-icons";

/** Connect / disconnect a GitHub or GitLab account with a personal access token. */
export function GitConnect({ host, connected, onChange, compact }: { host: GitHost; connected?: Connected; onChange: () => Promise<void>; compact?: boolean }) {
  const info = GIT_INFO[host];
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (connected) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-success/30 bg-success/[0.06] px-4 py-3 text-sm">
        <span className="inline-flex items-center gap-2 text-slate-2">
          <CheckCircle2 className="size-4 text-success" /> Connected as <span className="font-medium text-white">{connected.account}</span>
          <span className="font-mono text-xs text-slate">{connected.tokenHint}</span>
        </span>
        <button
          type="button"
          className="text-xs text-slate hover:text-danger"
          onClick={async () => {
            if (!confirm(`Disconnect ${info.label}? Codaq will delete the stored token.`)) return;
            await integrationsApi.disconnect(host);
            await onChange();
          }}
        >
          Disconnect
        </button>
      </div>
    );
  }

  if (!open) {
    return (
      <div className={compact ? "" : "rounded-xl border border-dashed border-line p-4"}>
        {!compact && <p className="mb-3 text-sm text-slate">Connect {info.label} to see your repositories and import private ones.</p>}
        <button type="button" className="btn-outline px-4 py-2" onClick={() => setOpen(true)}>
          <GitHostIcon host={host} className="size-4" /> Connect {info.label}
        </button>
      </div>
    );
  }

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
          setOpen(false);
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
        <br />
        The token is encrypted and never shown again. Codaq only reads repositories; it never writes to them.
      </p>
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="btn-primary px-4 py-2">
          {busy && <Loader2 className="size-4 animate-spin" />} Connect
        </button>
        <button type="button" className="btn-ghost px-4 py-2" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
