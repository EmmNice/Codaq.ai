"use client";

import { useState } from "react";
import { Alert, SubmitButton } from "@codaq/ui";
import { api } from "@/lib/api";
import { useSession } from "./session";

/**
 * Shown while a temporary security restriction is on the account: what it means, until when,
 * and a short appeal form (reviewed by staff). Nothing is shown for normal accounts.
 */
export function RestrictionNotice() {
  const { me } = useSession();
  const r = me?.restriction;
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState<string | null>(r?.appealed ? "Your appeal was received. Our team will reply by email." : null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!r) return null;
  const until = new Date(r.until).toLocaleString();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ message: string }>("/me/appeal", { body: { message } });
      setSent(res.message);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-6 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-5">
      <p className="text-sm font-semibold text-white">{r.level === "restricted" ? "Some activity on your account is paused" : "Your account is temporarily slowed down"}</p>
      <p className="mt-1 text-sm text-slate">
        {r.level === "restricted"
          ? `New tasks, publishing and payments are paused until ${until} or until our team reviews it. You can still view, export and download your work.`
          : `You can run one task at a time until ${until}. This happens automatically after a burst of activity.`}
      </p>
      {r.level === "restricted" &&
        (sent ? (
          <div className="mt-3">
            <Alert kind="success">{sent}</Alert>
          </div>
        ) : (
          <form onSubmit={submit} className="mt-3 space-y-3">
            {error && <Alert>{error}</Alert>}
            <textarea
              required
              minLength={10}
              maxLength={2000}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Think this is a mistake? Tell us what you're building."
              className="block min-h-24 w-full rounded-xl border border-line bg-charcoal px-3.5 py-3 text-sm text-white placeholder:text-slate focus:outline-none"
            />
            <SubmitButton busy={busy}>Send appeal</SubmitButton>
          </form>
        ))}
    </div>
  );
}
