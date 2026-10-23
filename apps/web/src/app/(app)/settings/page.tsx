"use client";

import { useState } from "react";
import { KeyRound, ShieldCheck } from "lucide-react";
import { useSession } from "@/components/app/session";
import { AppShell } from "@/components/app/sidebar";
import { Alert, Input, SubmitButton } from "@codaq/ui";
import { startTotpSetup } from "@/lib/auth";

export default function SettingsPage() {
  const { me, logout } = useSession();
  const [setup, setSetup] = useState<{ secret: string; associate: (c: string) => Promise<void> } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const otpUri = setup ? `otpauth://totp/Codaq:${encodeURIComponent(me.email)}?secret=${setup.secret}&issuer=Codaq` : "";

  return (
    <AppShell>
      <div className="mx-auto max-w-3xl px-5 pt-20 pb-16 lg:pt-12">
        <h1 className="text-2xl font-bold text-white">Settings & security</h1>

        <section className="card mt-8 p-6">
          <h2 className="font-semibold text-white">Account</h2>
          <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-slate">Email</dt>
              <dd className="text-white">{me.email}</dd>
            </div>
            <div>
              <dt className="text-slate">Plan</dt>
              <dd className="text-white">{me.plan}</dd>
            </div>
          </dl>
        </section>

        <section className="card mt-4 p-6">
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-0.5 size-5 text-pink" />
            <div className="flex-1">
              <h2 className="font-semibold text-white">Two-factor authentication</h2>
              <p className="mt-1 text-sm text-slate">Protect your account with an authenticator app (Google Authenticator, 1Password, Authy).</p>
            </div>
          </div>
          <div className="mt-5 space-y-4">
            {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
            {!setup ? (
              <button
                type="button"
                className="btn-outline"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setMsg(null);
                  try {
                    setSetup(await startTotpSetup());
                  } catch (e) {
                    setMsg({ kind: "error", text: (e as Error).message });
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <KeyRound className="size-4" /> Set up authenticator app
              </button>
            ) : (
              <form
                className="space-y-4"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBusy(true);
                  setMsg(null);
                  try {
                    await setup.associate(code);
                    setSetup(null);
                    setCode("");
                    setMsg({ kind: "success", text: "Two-factor authentication is on. You'll be asked for a code when you log in." });
                  } catch (err) {
                    setMsg({ kind: "error", text: (err as Error).message });
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <div className="rounded-xl border border-line-soft bg-obsidian p-4 text-sm">
                  <p className="text-slate">In your authenticator app, add an account with this setup key:</p>
                  <p className="mt-2 font-mono text-sm break-all text-white select-all">{setup.secret}</p>
                  <a href={otpUri} className="mt-2 inline-block text-xs text-pink underline">
                    Open in authenticator app
                  </a>
                </div>
                <Input
                  label="6-digit code from the app"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                />
                <SubmitButton busy={busy} className="w-auto px-6">
                  Turn on
                </SubmitButton>
              </form>
            )}
          </div>
        </section>

        <section className="card mt-4 p-6">
          <h2 className="font-semibold text-white">Sessions</h2>
          <p className="mt-1 text-sm text-slate">Sign out of Codaq on every device.</p>
          <button type="button" className="btn-outline mt-4" onClick={logout}>
            Sign out everywhere
          </button>
        </section>
      </div>
    </AppShell>
  );
}
