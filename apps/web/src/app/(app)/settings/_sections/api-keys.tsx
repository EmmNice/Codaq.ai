"use client";

import { confirmDialog } from "@/components/app/confirm";
import { useEffect, useState } from "react";
import { Check, RefreshCw, Search, ExternalLink, Loader2 } from "lucide-react";
import { Alert, cn, PasswordInput, Spinner, Switch } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { useModelChoice } from "@/lib/agent-prefs";
import { byokApi, byokChanged, type ByokKey, type ByokModel, type ByokProviderInfo } from "@/lib/byok";
import { timeAgo } from "@/lib/time";
import { Panel } from "./ui";

/**
 * Bring your own key. Keys are checked with the provider, then stored encrypted; the browser only
 * ever sees a masked hint. Paid plans only (the server enforces it).
 */
export function ApiIntegrationSection() {
  const { me } = useSession();
  const [model, setModel] = useModelChoice();
  const [data, setData] = useState<{ keys: ByokKey[]; providers: ByokProviderInfo[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const paid = me.plan !== "FREE";
  const load = async () => {
    try {
      setData(await byokApi.list());
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    if (!paid) return;
    let alive = true;
    byokApi
      .list()
      .then((r) => alive && setData(r))
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [paid]);
  const changed = async (provider: string, stillUsable: boolean) => {
    // Turning off or removing the key you're using switches you back to Codaq's models.
    if (!stillUsable && model === `byok:${provider}`) setModel("auto");
    byokChanged();
    await load();
  };

  if (!paid) {
    return (
      <Panel title="API integration" description="Use your own OpenAI, Anthropic, Google Gemini or OpenRouter key with Codaq's agent.">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line-soft bg-obsidian/60 px-4 py-3">
          <p className="text-sm text-slate-2">Using your own API keys is available on paid plans.</p>
          <a href="/billing" className="btn-primary px-3 py-1.5 text-xs">
            Upgrade
          </a>
        </div>
      </Panel>
    );
  }
  return (
    <>
      <Panel
        title="API integration"
        description="Add your own key and choose it in the prompt box. Codaq then runs the agent and chat on your key and uses no Codaq AI credit for those requests; your provider bills you. Choose Auto or a Codaq mode to go back to Codaq's models."
      >
        {error && <Alert>{error}</Alert>}
        {!data ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : (
          <div className="space-y-3">
            {data.providers.map((p) => (
              <ByokCard key={p.id} info={p} saved={data.keys.find((k) => k.provider === p.id)} inUse={model === `byok:${p.id}`} onChanged={(usable) => changed(p.id, usable)} />
            ))}
          </div>
        )}
        <p className="mt-4 text-xs text-slate">
          Keys are checked with the provider before they&apos;re saved, then encrypted (AES-256 with a key held in a separate key service). Codaq never shows a key again and never sends it to your browser. Workspace time (when the agent runs your code) is still charged as usual.
        </p>
      </Panel>
    </>
  );
}

function ByokCard({ info, saved, inUse, onChanged }: { info: ByokProviderInfo; saved?: ByokKey; inUse: boolean; onChanged: (stillUsable: boolean) => Promise<void> }) {
  const [editing, setEditing] = useState(!saved);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, stillUsable = true) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onChanged(stillUsable);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-xl border border-line-soft p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-white">
            {info.label}
            {saved && inUse && <span className="ml-2 rounded-full bg-pink/15 px-2 py-0.5 text-[10px] font-semibold text-pink">In use</span>}
          </p>
          {saved ? (
            <p className="mt-0.5 font-mono text-xs text-slate">
              {saved.hint} · checked {timeAgo(saved.validatedAt)}
              {saved.lastUsedAt ? ` · last used ${timeAgo(saved.lastUsedAt)}` : ""}
            </p>
          ) : (
            <p className="mt-0.5 text-xs text-slate">Not added</p>
          )}
        </div>
        {saved && <Switch checked={saved.enabled} label={`Use my ${info.label} key`} disabled={busy} onChange={(v) => void run(() => byokApi.update(info.id, { enabled: v }), v)} />}
      </div>
      {saved?.problem && (
        <div className="mt-3">
          <Alert>{saved.problem.message}</Alert>
        </div>
      )}
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {saved && !editing && (
        <>
          <ModelChooser
            saved={saved}
            busy={busy}
            onPick={(id) => void run(() => byokApi.update(info.id, { model: id }))}
            onRefresh={() => void run(() => byokApi.refreshModels(info.id))}
          />
          <div className="mt-3 flex flex-wrap gap-3">
            <button type="button" className="btn-ghost px-3 py-2 text-xs" disabled={busy} onClick={() => setEditing(true)}>
              Replace key
            </button>
            <button
              type="button"
              className="btn-ghost px-3 py-2 text-xs text-danger"
              disabled={busy}
              onClick={async () => {
                if (await confirmDialog({ title: `Delete your ${info.label} key?`, body: "Codaq will stop using it. You can add it again any time.", confirmLabel: "Delete key", danger: true })) void run(() => byokApi.remove(info.id), false);
              }}
            >
              Delete
            </button>
          </div>
        </>
      )}
      {editing && (
        <form
          className="mt-3 space-y-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await run(() => byokApi.save(info.id, apiKey.trim()));
            if (ok) {
              setApiKey("");
              setEditing(false);
            }
          }}
        >
          <PasswordInput label={`${info.label} API key`} autoComplete="off" required minLength={16} value={apiKey} placeholder={info.usualPrefixes?.length ? `Usually starts with ${info.usualPrefixes.join(" or ")}` : undefined} onChange={(e) => setApiKey(e.target.value)} className="font-mono" />
          <p className="text-xs text-slate">
            {info.keyHelp} New key formats work too: {info.label} checks the key, and Codaq lists the models it can use.{" "}
            <a href={info.keyUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-pink hover:underline">
              Get a key <ExternalLink className="size-3" />
            </a>
          </p>
          <div className="flex gap-2">
            <button type="submit" className="btn-primary px-4 py-2 text-xs" disabled={busy}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : null} Check and save
            </button>
            {saved && (
              <button type="button" className="btn-ghost px-4 py-2 text-xs" disabled={busy} onClick={() => setEditing(false)}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}

const tokens = (n?: number) => (!n ? "" : n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M context` : `${Math.round(n / 1000)}K context`);

/** The models a saved key can use: search, pick one (tested with the provider first), refresh the list. */
function ModelChooser({ saved, busy, onPick, onRefresh }: { saved: ByokKey; busy: boolean; onPick: (id: string) => void; onRefresh: () => void }) {
  const [query, setQuery] = useState("");
  const [freeOnly, setFreeOnly] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const all: ByokModel[] = saved.models.some((m) => m.id === saved.model) ? saved.models : [{ id: saved.model, name: saved.model }, ...saved.models];
  const hasFree = all.some((m) => m.free);
  const q = query.trim().toLowerCase();
  const shown = all.filter((m) => (!freeOnly || m.free) && (!q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)));
  const current = all.find((m) => m.id === saved.model);
  return (
    <div className="mt-3 rounded-xl border border-line-soft bg-obsidian/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-2">
          Model: <span className="font-medium text-white">{current?.name ?? saved.model}</span>
          <span className="ml-1 font-mono text-[11px] text-slate">({saved.model})</span>
        </p>
        <button type="button" className="btn-ghost inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs" disabled={busy}
          onClick={() => {
            setPending(null);
            onRefresh();
          }}
          title="Ask the provider again which models this key can use">
          <RefreshCw className={cn("size-3.5", busy && !pending && "animate-spin")} /> Refresh models
        </button>
      </div>
      <p className="mt-1 text-[11px] text-slate">
        {all.length} model{all.length === 1 ? "" : "s"} available with this key
        {saved.modelsCheckedAt ? ` · list updated ${timeAgo(saved.modelsCheckedAt)}` : ""}. Codaq tests a model with your provider before switching to it.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-slate" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search models"
            aria-label="Search models"
            className="w-full rounded-lg border border-line-soft bg-obsidian py-1.5 pl-8 pr-2 text-xs text-white placeholder:text-slate focus:border-pink/60 focus:outline-none"
          />
        </label>
        {hasFree && (
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-2">
            <input type="checkbox" checked={freeOnly} onChange={(e) => setFreeOnly(e.target.checked)} className="accent-pink" /> Free only
          </label>
        )}
      </div>
      <ul role="listbox" aria-label="Models" className="mt-2 max-h-64 space-y-1 overflow-y-auto pr-1">
        {shown.length === 0 && <li className="px-2 py-3 text-xs text-slate">No models match.</li>}
        {shown.slice(0, 200).map((m) => {
          const selected = m.id === saved.model;
          return (
            <li key={m.id}>
              <button
                type="button"
                role="option"
                aria-selected={selected}
                disabled={busy || selected}
                onClick={() => {
                  setPending(m.id);
                  onPick(m.id);
                }}
                className={cn(
                  "flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs transition",
                  selected ? "bg-pink/10 text-white" : "text-slate-2 hover:bg-white/5 hover:text-white",
                )}
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{m.name}</span>
                  <span className="block truncate font-mono text-[10px] text-slate">
                    {m.id}
                    {m.context ? ` · ${tokens(m.context)}` : ""}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {m.free && <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-400">Free</span>}
                  {pending === m.id && busy ? <Loader2 className="size-3.5 animate-spin" /> : selected ? <Check className="size-3.5 text-pink" /> : null}
                </span>
              </button>
            </li>
          );
        })}
        {shown.length > 200 && <li className="px-2 py-2 text-[11px] text-slate">Showing 200 of {shown.length}. Search to find more.</li>}
      </ul>
    </div>
  );
}
