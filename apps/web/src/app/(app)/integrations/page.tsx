"use client";

import { confirmDialog } from "@/components/app/confirm";
import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, Loader2 } from "lucide-react";
import { Alert, Spinner } from "@codaq/ui";
import { FIGMA_INFO, GIT_INFO, integrationsApi, PROVIDER_INFO, type Connected, type GitHost, type ProviderId, type ProviderInfo } from "@/lib/integrations";
import { useSession } from "@/components/app/session";
import { GitConnect } from "@/components/app/git-connect";
import { GitHostIcon } from "@/components/app/git-icons";
import Link from "next/link";

function ProviderCard({ id, connected, onChange }: { id: ProviderId | "figma"; connected?: Connected; onChange: () => Promise<void> }) {
  const info: ProviderInfo = id === "figma" ? FIGMA_INFO : PROVIDER_INFO[id];
  const [token, setToken] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await integrationsApi.connect(id, token.trim());
      setToken("");
      setOpen(false);
      await onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-2xl border border-line bg-charcoal p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-medium text-white">{info.label}</h2>
          <p className="mt-1 text-sm text-slate">{info.summary}</p>
        </div>
        {connected && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-success/40 px-2.5 py-1 text-xs text-success">
            <CheckCircle2 className="size-3.5" /> Connected
          </span>
        )}
      </div>

      {connected ? (
        <div className="mt-5 flex items-center justify-between rounded-xl border border-line-soft bg-obsidian px-4 py-3 text-sm">
          <span className="text-slate-2">
            {connected.account} <span className="ml-2 font-mono text-xs text-slate">{connected.tokenHint}</span>
          </span>
          <button
            type="button"
            className="text-xs text-slate hover:text-danger"
            onClick={async () => {
              if (!(await confirmDialog({ title: `Disconnect ${info.label}?`, body: "Codaq will delete the stored token.", confirmLabel: "Disconnect", danger: true }))) return;
              await integrationsApi.disconnect(id);
              await onChange();
            }}
          >
            Disconnect
          </button>
        </div>
      ) : open ? (
        <form onSubmit={connect} className="mt-5 space-y-3">
          {error && <Alert>{error}</Alert>}
          <label className="block">
            <span className="text-sm text-slate-2">{info.label} {id === "figma" ? "personal access token" : "API token"}</span>
            <input
              type="password"
              autoComplete="off"
              required
              minLength={10}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              className="mt-1.5 block w-full rounded-xl border border-line bg-obsidian px-3.5 py-2.5 font-mono text-sm text-white outline-none focus:border-pink/70"
            />
          </label>
          <p className="text-xs text-slate">
            {info.tokenHelp}{" "}
            <a href={info.tokenUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-pink hover:underline">
              Create a token <ExternalLink className="size-3" />
            </a>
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
      ) : (
        <button type="button" className="btn-outline mt-5 px-4 py-2" onClick={() => setOpen(true)}>
          Connect {info.label}
        </button>
      )}
    </div>
  );
}

export default function IntegrationsPage() {
  const { me } = useSession();
  const [connected, setConnected] = useState<Connected[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setConnected((await integrationsApi.list()).connected);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  return (
    <>
      <div className="mx-auto max-w-4xl px-5 pt-8 pb-16 lg:pt-12">
        <h1 className="text-2xl font-bold text-white">Integrations</h1>
        <p className="mt-1 text-sm text-slate">Connect your Git and hosting accounts. Tokens are encrypted and never shown again after you save them.</p>

        {error && (
          <div className="mt-6">
            <Alert>{error}</Alert>
          </div>
        )}
        {!connected ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : (
          <>
            <h2 className="mt-8 text-sm font-semibold tracking-wider text-slate uppercase">Git providers</h2>
            <p className="mt-1 text-sm text-slate">
              Import repositories into Codaq.{" "}
              <Link href="/import" className="text-pink hover:underline">
                Go to Import →
              </Link>
            </p>
            <div className="mt-4 grid gap-4">
              {(Object.keys(GIT_INFO) as GitHost[]).map((id) => (
                <div key={id} className="rounded-2xl border border-line bg-charcoal p-6">
                  <h3 className="flex items-center gap-2 text-lg font-medium text-white">
                    <GitHostIcon host={id} className="size-5" /> {GIT_INFO[id].label}
                  </h3>
                  <p className="mt-1 mb-4 text-sm text-slate">{GIT_INFO[id].summary}</p>
                  <GitConnect host={id} compact connected={connected.find((c) => c.provider === id)} onChange={load} />
                </div>
              ))}
            </div>
            <h2 className="mt-10 text-sm font-semibold tracking-wider text-slate uppercase">Hosting</h2>
            <p className="mt-1 text-sm text-slate">Codaq deploys your projects to these accounts, including their environment variables.</p>
            <div className="mt-4 grid gap-4">
              {(Object.keys(PROVIDER_INFO) as ProviderId[]).map((id) => (
                <ProviderCard key={id} id={id} connected={connected.find((c) => c.provider === id)} onChange={load} />
              ))}
            </div>
            {me.capabilities?.figmaImport && (
              <>
                <h2 className="mt-10 text-sm font-semibold tracking-wider text-slate uppercase">Design</h2>
                <p className="mt-1 text-sm text-slate">Import frames from Figma into a project (workspace → Import from Figma).</p>
                <div className="mt-4 grid gap-4">
                  <ProviderCard id="figma" connected={connected.find((c) => c.provider === "figma")} onChange={load} />
                </div>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}
