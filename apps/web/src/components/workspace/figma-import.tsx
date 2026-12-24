"use client";

import { useRef, useState } from "react";
import { useAttachments } from "@/components/prompt/attachments";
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
  onScreenshot,
}: {
  projectId: string;
  baseVersion: number | undefined;
  onClose: () => void;
  onImported: (r: FigmaImportResult) => void;
  /** Fallback without Figma's API: build from screenshots of the frame (attachment ids). */
  onScreenshot?: (attachmentIds: string[]) => void;
}) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; connect?: boolean } | null>(null);
  // Figma's free Starter plan allows only a few API reads of a file per month: offer screenshots.
  const [shotMode, setShotMode] = useState(false);
  const shots = useAttachments();
  const fileInput = useRef<HTMLInputElement>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onImported(await figmaApi.importFrame({ url: url.trim(), projectId, baseVersion }));
    } catch (err) {
      setError({ text: (err as Error).message, connect: err instanceof ApiError && (err.code === "FIGMA_NOT_CONNECTED" || err.code === "FIGMA_TOKEN_REJECTED") });
      if (err instanceof ApiError && err.code === "FIGMA_RATE_LIMITED") setShotMode(true);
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
        {onScreenshot && (
          <div className="mt-4 rounded-xl border border-line-soft bg-obsidian p-3 text-xs text-slate-2">
            {!shotMode ? (
              <button type="button" className="text-pink hover:underline" onClick={() => setShotMode(true)}>
                No Figma API access, or hit Figma&apos;s limit? Use a screenshot instead
              </button>
            ) : (
              <div className="space-y-2">
                <p>
                  Export or screenshot the frame (in Figma: select it → Export → PNG, or take a screenshot on your phone) and add it here. Codaq rebuilds it from the image with Flexbox/Grid and Tailwind. It reads text and layout from the picture, so check the result against your design.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className="btn-outline px-3 py-1.5 text-xs" onClick={() => fileInput.current?.click()} disabled={shots.items.length >= 4}>
                    Add screenshot
                  </button>
                  <input
                    ref={fileInput}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    multiple
                    hidden
                    aria-label="Screenshot of the Figma frame"
                    onChange={(e) => {
                      if (e.target.files?.length) void shots.add(e.target.files);
                      e.target.value = "";
                    }}
                  />
                  {shots.items.map((i) => (
                    <span key={i.localId} className="rounded-full bg-white/[0.06] px-2 py-0.5">
                      {i.name} {i.error ? `· ${i.error}` : i.id ? "· ready" : `· ${Math.round(i.progress * 100)}%`}
                    </span>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={!shots.ready.length || shots.uploading}
                  className="btn-primary px-3 py-1.5 text-xs"
                  onClick={() => onScreenshot(shots.ready)}
                >
                  Build from screenshot
                </button>
              </div>
            )}
          </div>
        )}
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
