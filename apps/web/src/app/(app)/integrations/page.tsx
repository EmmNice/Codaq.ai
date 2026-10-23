"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, Loader2 } from "lucide-react";
import { Alert, Spinner } from "@codaq/ui";
import { AppShell } from "@/components/app/sidebar";
import { integrationsApi, PROVIDER_INFO, type Connected, type ProviderId } from "@/lib/integrations";

function ProviderCard({ id, connected, onChange }: { id: ProviderId; connected?: Connected; onChange: () => Promise<void> }) {
  const info = PROVIDER_INFO[id];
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
              if (!confirm(`Disconnect ${info.label}? Codaq will delete the stored token.`)) return;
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
            <span className="text-sm text-slate-2">{info.label} API token</span>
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
    <AppShell>
      <div className="mx-auto max-w-4xl px-5 pt-20 pb-16 lg:pt-14">
        <h1 className="text-3xl font-medium tracking-tight text-white">Integrations</h1>
        <p className="mt-2 text-slate">
          Connect your own hosting accounts and Codaq will deploy your projects there, including their environment variables.
        </p>
        <p className="mt-1 text-sm text-slate">Tokens are encrypted and never shown again after you save them.</p>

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
          <div className="mt-8 grid gap-4">
            {(Object.keys(PROVIDER_INFO) as ProviderId[]).map((id) => (
              <ProviderCard key={id} id={id} connected={connected.find((c) => c.provider === id)} onChange={load} />
            ))}
          </div>
        )}
      </div>
    </AppShell>
  );
}
