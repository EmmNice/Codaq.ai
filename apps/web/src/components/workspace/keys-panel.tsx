"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, ExternalLink, KeyRound, Loader2, Lock, Plus, Trash2 } from "lucide-react";
import { isUserKeyName, SERVICE_KEY_PRESETS, type ServiceKeyPreset } from "@codaq/core";
import { Alert, cn } from "@codaq/ui";
import { confirmDialog } from "@/components/app/confirm";
import { integrationsApi, type EnvVarInfo } from "@/lib/integrations";

const OTHER: ServiceKeyPreset = { id: "other", label: "Other", vars: [], link: "", help: "Any other API key or token. Use the name the service's docs use, in CAPITALS_WITH_UNDERSCORES." };

/**
 * Keys & tokens: where users give Codaq access to their own cloud or database (a Railway token,
 * a database URL, a Supabase key…). Saved encrypted in the project's environment variables; the
 * agent uses them from its workspace and never shows them.
 */
export function KeysPanel({ projectId }: { projectId: string }) {
  const [vars, setVars] = useState<EnvVarInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preset, setPreset] = useState<ServiceKeyPreset | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [customName, setCustomName] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const load = useCallback(() => integrationsApi.env(projectId).then((r) => setVars(r.vars), (e) => setError((e as Error).message)), [projectId]);
  useEffect(() => {
    void load();
  }, [load]);

  const pick = (p: ServiceKeyPreset, name = "") => {
    setPreset(p);
    setValues({});
    setCustomName(name);
    setSaved(null);
    setError(null);
  };

  const fields = preset?.id === "other" ? [{ key: customName.trim().toUpperCase(), label: "Value", placeholder: "Paste the key or token" }] : (preset?.vars ?? []);
  const nameOk = preset?.id !== "other" || isUserKeyName(customName.trim().toUpperCase());
  const ready = Boolean(preset) && nameOk && fields.every((f) => (values[f.key] ?? "").trim());

  const save = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const body = Object.fromEntries(fields.map((f) => [f.key, values[f.key]!.trim()]));
      await integrationsApi.saveEnv(projectId, body);
      setSaved(`${preset!.id === "other" ? fields[0]!.key : preset!.label} saved`);
      setPreset(null);
      setValues({});
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (key: string) => {
    if (!(await confirmDialog({ title: `Remove ${key}?`, body: "Codaq and your deploys will no longer be able to use it.", confirmLabel: "Remove key", danger: true }))) return;
    setRemoving(key);
    setError(null);
    try {
      await integrationsApi.saveEnv(projectId, { [key]: null });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRemoving(null);
    }
  };

  if (!vars && !error)
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="size-5 animate-spin text-slate" />
      </div>
    );

  const mine = (vars ?? []).filter((v) => v.set && !v.managed);
  const managed = (vars ?? []).filter((v) => v.set && v.managed);
  const needed = (vars ?? []).filter((v) => v.required && !v.set && !v.managed);

  return (
    <div className="space-y-4">
      <p className="text-sm leading-relaxed text-slate">
        Give Codaq access to your own cloud or database. Paste a token here (for example your Railway token or a database URL) and ask Codaq to use it: &ldquo;Check my Railway
        deploy logs&rdquo;, &ldquo;Create the tables in my database&rdquo;.
      </p>

      {error && <Alert>{error}</Alert>}
      {saved && (
        <p className="flex items-center gap-1.5 text-xs text-success">
          <Check className="size-3.5" /> {saved}. Codaq can use it from the next request.
        </p>
      )}

      <section>
        <h3 className="mb-2 text-xs font-medium tracking-wide text-slate uppercase">Saved for this project</h3>
        {mine.length === 0 ? (
          <p className="rounded-xl border border-dashed border-line px-4 py-3 text-xs text-slate">No keys yet.</p>
        ) : (
          <ul className="space-y-1.5">
            {mine.map((v) => (
              <li key={v.key} className="flex items-center gap-3 rounded-xl border border-line-soft bg-obsidian px-3 py-2.5">
                <KeyRound className="size-4 shrink-0 text-pink" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-xs text-white">{v.key}</p>
                  <p className="font-mono text-[11px] text-slate">{v.preview}</p>
                </div>
                <button type="button" onClick={() => remove(v.key)} disabled={removing === v.key} className="btn-ghost p-1.5" aria-label={`Remove ${v.key}`}>
                  {removing === v.key ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                </button>
              </li>
            ))}
          </ul>
        )}
        {managed.length > 0 && (
          <p className="mt-2 flex items-center gap-1.5 text-[11px] text-slate">
            <Lock className="size-3" /> Plus {managed.length} database setting{managed.length === 1 ? "" : "s"} managed by Codaq.
          </p>
        )}
      </section>

      {needed.length > 0 && (
        <section>
          <h3 className="mb-2 text-xs font-medium tracking-wide text-slate uppercase">Your code needs</h3>
          <div className="flex flex-wrap gap-1.5">
            {needed.map((v) => (
              <button key={v.key} type="button" onClick={() => pick(OTHER, v.key)} className="rounded-full border border-warning/40 px-2.5 py-1 font-mono text-[11px] text-warning hover:bg-warning/10">
                <Plus className="mr-1 inline size-3" />
                {v.key}
              </button>
            ))}
          </div>
        </section>
      )}

      <section>
        <h3 className="mb-2 text-xs font-medium tracking-wide text-slate uppercase">Add a key</h3>
        <div className="flex flex-wrap gap-1.5">
          {[...SERVICE_KEY_PRESETS, OTHER].map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => pick(p)}
              className={cn("rounded-full border px-3 py-1 text-xs transition", preset?.id === p.id ? "border-pink bg-pink/10 text-white" : "border-line text-slate-2 hover:text-white")}
            >
              {p.label}
            </button>
          ))}
        </div>

        {preset && (
          <div className="mt-3 space-y-3 rounded-xl border border-line-soft bg-obsidian p-4">
            <p className="text-xs leading-relaxed text-slate">{preset.help}</p>
            {preset.link && (
              <a href={preset.link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-pink hover:underline">
                Get a {preset.label} key <ExternalLink className="size-3" />
              </a>
            )}
            {preset.id === "other" && (
              <label className="block">
                <span className="text-xs text-slate-2">Name</span>
                <input
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_"))}
                  placeholder="STRIPE_SECRET_KEY"
                  maxLength={64}
                  className="mt-1 block w-full rounded-lg border border-line bg-charcoal px-3 py-2 font-mono text-xs text-white outline-none focus:border-pink/60"
                />
                {customName && !nameOk && <span className="mt-1 block text-[11px] text-danger">Use letters, numbers and _ (names starting with CODAQ_ are reserved).</span>}
              </label>
            )}
            {fields.map((f) => (
              <label key={f.key || "value"} className="block">
                <span className="text-xs text-slate-2">
                  {f.label} {f.key && <span className="font-mono text-[10px] text-slate">({f.key})</span>}
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={values[f.key] ?? ""}
                  onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  placeholder={f.placeholder}
                  maxLength={8000}
                  className="mt-1 block w-full rounded-lg border border-line bg-charcoal px-3 py-2 font-mono text-xs text-white outline-none focus:border-pink/60"
                />
              </label>
            ))}
            <button type="button" onClick={save} disabled={!ready || busy} className="btn-primary w-full py-2 text-sm">
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Lock className="size-4" />} Save securely
            </button>
          </div>
        )}
      </section>

      <p className="text-[11px] leading-relaxed text-slate">
        Keys are encrypted and never shown again. Codaq uses them only inside its secure workspace for this project, hides them from every log and message, and is told to ask you before anything
        destructive. Anyone who can edit this project can ask Codaq to use them. Remove a key here, or revoke it at the provider, at any time.
      </p>
    </div>
  );
}
