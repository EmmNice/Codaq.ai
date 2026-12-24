"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, Loader2, Plus, Trash2 } from "lucide-react";
import { Alert, cn, Spinner } from "@codaq/ui";
import { ApiError, type SecurityBlockedDetails } from "@/lib/api";
import { SecurityBlocked } from "./cloud-tools";
import { integrationsApi, PROVIDER_INFO, type Connected, type DeployResult, type EnvVarInfo, type ProviderId } from "@/lib/integrations";

/**
 * Deploy to the user's own cloud account. Lists the variables the app needs (from
 * .env.example and the code), lets the user fill them in, then deploys.
 */
/** `shared`: an admin deploying someone else's project. It goes to the OWNER's connected accounts. */
export function DeployPanel({ projectId, buildHtml, onSecurityFix, shared }: { projectId: string; buildHtml: () => string; onSecurityFix?: () => void; shared?: boolean }) {
  const [connected, setConnected] = useState<(Connected & { provider: ProviderId })[] | null>(null);
  const [vars, setVars] = useState<EnvVarInfo[]>([]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [newKey, setNewKey] = useState("");
  const [provider, setProvider] = useState<ProviderId | null>(null);
  const [busy, setBusy] = useState<"save" | "deploy" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<SecurityBlockedDetails | null>(null);
  const [result, setResult] = useState<DeployResult | null>(null);

  const load = useCallback(async () => {
    try {
      const [c, e] = await Promise.all([integrationsApi.list(), integrationsApi.env(projectId)]);
      // Only hosting providers deploy; GitHub/GitLab connections are for importing.
      // An admin can't see the owner's connections: offer every host, the server checks the owner's.
      const hosting = shared
        ? (Object.keys(PROVIDER_INFO) as ProviderId[]).map((provider) => ({ provider }) as Connected & { provider: ProviderId })
        : c.connected.filter((x): x is Connected & { provider: ProviderId } => x.provider in PROVIDER_INFO);
      setConnected(hosting);
      setVars(e.vars);
      setProvider((p) => p ?? hosting[0]?.provider ?? null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [projectId, shared]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function save(extra: Record<string, string | null> = {}) {
    const changes = { ...Object.fromEntries(Object.entries(edits).filter(([, v]) => v !== "")), ...extra };
    if (!Object.keys(changes).length) return;
    setBusy("save");
    setError(null);
    try {
      await integrationsApi.saveEnv(projectId, changes);
      setEdits({});
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function deploy() {
    if (!provider) return;
    setBusy("deploy");
    setError(null);
    setBlocked(null);
    setResult(null);
    try {
      await save();
      setBusy("deploy");
      setResult(await integrationsApi.deploy(projectId, provider, buildHtml()));
    } catch (err) {
      if (err instanceof ApiError && err.code === "SECURITY_BLOCKED") setBlocked(err.details as unknown as SecurityBlockedDetails);
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (!connected) {
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    );
  }

  if (connected.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-line p-6 text-center">
        <p className="font-medium text-white">Deploy to your own cloud</p>
        <p className="mt-2 text-sm text-slate">Connect Vercel, Netlify or Railway with an API token. Codaq sets up the project and its variables for you.</p>
        <Link href="/integrations" className="btn-outline mt-4 px-4 py-2 text-sm">
          Connect an account
        </Link>
      </div>
    );
  }

  const missing = vars.filter((v) => v.required && !v.set && !edits[v.key]);

  return (
    <div className="space-y-5">
      {blocked ? <SecurityBlocked details={blocked} message={error} onFix={onSecurityFix} /> : error && <Alert>{error}</Alert>}

      <div>
        <p className="text-xs font-medium text-slate-2">Deploy to</p>
        <div className="mt-2 grid grid-cols-3 gap-2">
          {connected.map((c) => (
            <button
              key={c.provider}
              type="button"
              onClick={() => setProvider(c.provider)}
              className={cn("rounded-lg border px-3 py-2 text-sm transition", provider === c.provider ? "border-pink bg-pink/10 text-white" : "border-line text-slate-2 hover:text-white")}
            >
              {PROVIDER_INFO[c.provider].label}
            </button>
          ))}
        </div>
        {provider && <p className="mt-2 text-xs text-slate">{PROVIDER_INFO[provider].summary}</p>}
        {shared && <p className="mt-2 text-xs text-slate">Deploys go to the workspace owner&apos;s connected account.</p>}
      </div>

      <div>
        <p className="text-xs font-medium text-slate-2">Environment variables</p>
        <p className="mt-1 text-[11px] text-slate">Found in your .env.example and code. Values are encrypted and sent only to your provider.</p>
        <ul className="mt-3 space-y-2">
          {vars.length === 0 && <li className="text-xs text-slate">This app doesn&apos;t use any environment variables.</li>}
          {vars.map((v) => (
            <li key={v.key} className="rounded-lg border border-line-soft bg-obsidian p-2.5">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-white">{v.key}</span>
                {v.required && !v.set && <span className="text-[10px] text-warning">required</span>}
                {v.set && <CheckCircle2 className="size-3.5 text-success" aria-label="Set" />}
                {v.set && (
                  <button type="button" aria-label={`Remove ${v.key}`} className="ml-auto text-slate hover:text-danger" onClick={() => void save({ [v.key]: null })}>
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </div>
              <input
                type="password"
                autoComplete="off"
                placeholder={v.set ? `${v.preview} (saved — type to replace)` : (v.hint ?? "Value")}
                value={edits[v.key] ?? ""}
                onChange={(e) => setEdits((s) => ({ ...s, [v.key]: e.target.value }))}
                aria-label={`Value for ${v.key}`}
                className="mt-1.5 w-full rounded-md border border-line bg-charcoal px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-pink/60"
              />
            </li>
          ))}
        </ul>
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const key = newKey.trim().toUpperCase();
            if (!key || vars.some((v) => v.key === key)) return;
            setVars((list) => [...list, { key, required: false, set: false }]);
            setNewKey("");
          }}
        >
          <input
            value={newKey}
            onChange={(e) => setNewKey(e.target.value.replace(/[^A-Za-z0-9_]/g, ""))}
            placeholder="ADD_VARIABLE"
            aria-label="New variable name"
            className="flex-1 rounded-md border border-line bg-obsidian px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-pink/60"
          />
          <button type="submit" className="btn-ghost px-2.5 py-1.5 text-xs">
            <Plus className="size-3.5" /> Add
          </button>
        </form>
      </div>

      <button type="button" onClick={() => void deploy()} disabled={!provider || busy !== null || missing.length > 0} className="btn-primary w-full py-2.5">
        {busy && <Loader2 className="size-4 animate-spin" />}
        {busy === "deploy" ? "Deploying…" : provider ? `Deploy to ${PROVIDER_INFO[provider].label}` : "Deploy"}
      </button>
      {missing.length > 0 && <p className="text-xs text-warning">Fill in {missing.map((m) => m.key).join(", ")} first.</p>}

      {result && (
        <div className="rounded-xl border border-success/30 bg-success/5 p-4 text-sm">
          <p className="flex items-center gap-2 font-medium text-success">
            <CheckCircle2 className="size-4" /> {result.mode === "setup-only" ? "Project set up" : "Deployed"}
          </p>
          {result.note && <p className="mt-2 text-xs text-slate-2">{result.note}</p>}
          <div className="mt-3 flex gap-2">
            <a href={result.url} target="_blank" rel="noreferrer noopener" className="btn-outline flex-1 px-3 py-1.5 text-xs">
              Open <ExternalLink className="size-3.5" />
            </a>
            <a href={result.dashboardUrl} target="_blank" rel="noreferrer noopener" className="btn-ghost flex-1 px-3 py-1.5 text-xs">
              Dashboard
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
