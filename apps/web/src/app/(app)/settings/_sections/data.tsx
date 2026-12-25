"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { Alert } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { notificationsApi } from "@/lib/notify-prefs";
import { Panel } from "./ui";
import { DeleteAccountPanel } from "./delete-account";

export function DataSection() {
  return (
    <>
      <ExportAppsPanel />
      <DeleteAccountPanel />
    </>
  );
}

/**
 * Bulk export: Codaq prepares one folder with all your apps on its servers, then emails a link and
 * adds it to your notifications. The link works for 7 days.
 */
function ExportAppsPanel() {
  const { projects } = useSession();
  const params = useSearchParams();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const exportId = params.get("export");

  // Opened from the email or a notification: fetch a fresh download link and start the download.
  useEffect(() => {
    if (!exportId) return;
    let alive = true;
    notificationsApi
      .exportStatus(exportId)
      .then((r) => {
        if (!alive) return;
        if (r.status === "ready" && r.url) {
          setNotice(`Downloading ${r.count ?? ""} app${r.count === 1 ? "" : "s"}. The link works until ${new Date(r.expiresAt).toLocaleDateString()}.`);
          location.assign(r.url);
        } else if (r.status === "pending") setNotice("Your export is still being prepared. You'll get a notification (and an email) when it's ready.");
        else setError("That export didn't finish. Start a new one.");
      })
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [exportId]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await notificationsApi.startExport();
      setOpen(false);
      setNotice("We're preparing your apps. You'll get an email and a notification with the download link, usually within a few minutes.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      title="Export apps"
      description="Bulk export your personal apps. We'll send you a download link when it's ready."
      footer={
        <button type="button" disabled={projects.length === 0} onClick={() => setOpen(true)} className="btn-outline px-4 py-2">
          <Download className="size-4" /> Start export
        </button>
      }
    >
      {notice && <Alert kind="success">{notice}</Alert>}
      {error && <Alert>{error}</Alert>}
      {open && (
        <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label="Export apps">
          <button type="button" aria-label="Close" className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => !busy && setOpen(false)} />
          <div className="relative w-full max-w-md rounded-t-2xl border border-line bg-charcoal p-6 sm:rounded-2xl">
            <h2 className="text-xl font-semibold text-white">Export apps</h2>
            <p className="mt-3 text-sm text-slate-2">We&apos;ll prepare a folder with your apps and send it to your email address and your notifications.</p>
            <p className="mt-2 text-sm text-slate-2">Your export link will be available for 7 days.</p>
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" className="btn-ghost px-4 py-2" disabled={busy} onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="button" className="btn-primary px-4 py-2" disabled={busy} onClick={() => void start()}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />} Start export
              </button>
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}
