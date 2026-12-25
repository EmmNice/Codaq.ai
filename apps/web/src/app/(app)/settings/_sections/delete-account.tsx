"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { Alert, Input } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { account, api } from "@/lib/api";
import { signOut } from "@/lib/auth";
import { Panel } from "./ui";

export function DeleteAccountPanel() {
  const { me } = useSession();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renewal, setRenewal] = useState<{ planName: string; renewsOn: string } | null>(null);
  const [cancelRenewal, setCancelRenewal] = useState(false);
  const matches = typed.trim().toLowerCase() === me.email.toLowerCase();

  useEffect(() => {
    if (!open) return;
    // Closing an account doesn't cancel a plan by itself, so say so when one will renew.
    api<{ subscription: { planName: string; status: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: string } | null }>("/billing")
      .then((b) => {
        const s = b.subscription;
        if (s && (s.status === "active" || s.status === "past_due") && !s.cancelAtPeriodEnd) setRenewal({ planName: s.planName, renewsOn: new Date(s.currentPeriodEnd).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }) });
      })
      .catch(() => undefined);
  }, [open]);
  return (
    <Panel
      danger
      title="Delete account"
      description="Your account is closed straight away: you're signed out everywhere and your published apps go offline. Everything is kept for 14 days in case you change your mind (contact support to restore it), then permanently deleted. Download your projects first if you want a copy. A paid plan keeps renewing unless you cancel it."
      footer={
        !open ? (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="btn border border-danger/50 px-4 py-2 text-[#ffb3c1] hover:bg-danger/10"
          >
            Delete account
          </button>
        ) : undefined
      }
    >
      {open && (
        <form
          className="max-w-md space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!matches) return;
            setBusy(true);
            setError(null);
            try {
              await account.deleteAccount(typed.trim(), cancelRenewal);
              await signOut().catch(() => undefined);
              router.replace("/");
            } catch (err) {
              setError((err as Error).message);
              setBusy(false);
            }
          }}
        >
          {error && <Alert>{error}</Alert>}
          {renewal && (
            <div className="rounded-xl border border-line-soft bg-obsidian/60 p-4 text-sm text-slate-2">
              <p>
                Your <span className="text-white">{renewal.planName}</span> plan renews on {renewal.renewsOn}. Closing your account doesn&apos;t cancel it: your card is still charged unless you cancel renewal.
              </p>
              <label className="mt-3 flex items-start gap-2 text-white">
                <input type="checkbox" className="mt-0.5" checked={cancelRenewal} onChange={(e) => setCancelRenewal(e.target.checked)} />
                Cancel my plan&apos;s renewal too
              </label>
            </div>
          )}
          <Input
            label={`Type ${me.email} to confirm`}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={!matches || busy}
              className="btn bg-danger px-4 py-2 text-white hover:bg-danger/90 disabled:opacity-50"
            >
              {busy && <Loader2 className="size-4 animate-spin" />} Close and
              delete my account
            </button>
            <button
              type="button"
              className="btn-ghost px-4 py-2"
              onClick={() => {
                setOpen(false);
                setTyped("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </Panel>
  );
}
