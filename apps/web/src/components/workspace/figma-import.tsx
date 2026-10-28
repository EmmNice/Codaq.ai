"use client";

import { useState } from "react";
import Link from "next/link";
import { Loader2, X } from "lucide-react";
import { Alert } from "@codaq/ui";
import { ApiError } from "@/lib/api";
import { figmaApi, type FigmaImportResult } from "@/lib/integrations";

/**
 * Import a Figma frame into the open project. An empty project becomes a runnable app; a
 * project with files gets the design as src/figma/<Name>.tsx (nothing else is touched), and the
 * user can then ask Codaq to place it.
 */
export function FigmaImportDialog({
  projectId,
  baseVersion,
  onClose,
  onImported,
}: {
  projectId: string;
  baseVersion: number | undefined;
  onClose: () => void;
  onImported: (r: FigmaImportResult) => void;
}) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; connect?: boolean } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onImported(await figmaApi.importFrame({ url: url.trim(), projectId, baseVersion }));
    } catch (err) {
      setError({ text: (err as Error).message, connect: err instanceof ApiError && (err.code === "FIGMA_NOT_CONNECTED" || err.code === "FIGMA_TOKEN_REJECTED") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="figma-import-title">
      <form onSubmit={submit} className="w-full max-w-lg rounded-2xl border border-line bg-charcoal p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="figma-import-title" className="text-lg font-medium text-white">
              Import from Figma
            </h2>
            <p className="mt-1 text-sm text-slate">In Figma, right-click a frame → Copy link to selection, and paste it here. Auto layout becomes Flexbox and Grid with Tailwind classes.</p>
          </div>
          <button type="button" className="btn-ghost p-1.5" aria-label="Close" onClick={onClose}>
            <X className="size-4" />
          </button>
        </div>
        {error && (
          <div className="mt-4">
            <Alert>
              {error.text}{" "}
              {error.connect && (
                <Link href="/integrations" className="underline">
                  Open Integrations
                </Link>
              )}
            </Alert>
          </div>
        )}
        <label className="mt-5 block">
          <span className="text-sm text-slate-2">Frame link</span>
          <input
            type="url"
            required
            autoFocus
            placeholder="https://www.figma.com/design/…?node-id=…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            className="mt-1.5 block w-full rounded-xl border border-line bg-obsidian px-3.5 py-2.5 font-mono text-sm text-white outline-none focus:border-pink/70"
          />
        </label>
        <p className="mt-2 text-xs text-slate">Empty projects become a runnable app. Otherwise the design is added as a new component file and nothing else changes.</p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-ghost px-4 py-2" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !url.trim()} className="btn-primary px-4 py-2">
            {busy && <Loader2 className="size-4 animate-spin" />} Import
          </button>
        </div>
      </form>
    </div>
  );
}
