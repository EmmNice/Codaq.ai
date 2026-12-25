"use client";

import { confirmDialog } from "@/components/app/confirm";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { KeyRound, Loader2 } from "lucide-react";
import { Alert, Input, PasswordInput, Spinner } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { account } from "@/lib/api";
import { changePassword, disableTotp, signOut, startTotpSetup, totpEnabled } from "@/lib/auth";
import { Panel, CopyButton } from "./ui";

export function SecuritySection() {
  return (
    <>
      <PasswordPanel />
      <TwoFactorPanel />
      <SessionsPanel />
    </>
  );
}

function PasswordPanel() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{
    kind: "error" | "success";
    text: string;
  } | null>(null);
  const strongEnough =
    next.length >= 10 &&
    /[a-z]/.test(next) &&
    /[A-Z]/.test(next) &&
    /\d/.test(next);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (next !== confirm)
          return setMsg({
            kind: "error",
            text: "The new passwords don't match.",
          });
        if (!strongEnough)
          return setMsg({
            kind: "error",
            text: "Use at least 10 characters with upper and lower case letters and a number.",
          });
        setBusy(true);
        setMsg(null);
        try {
          await changePassword(current, next);
          setCurrent("");
          setNext("");
          setConfirm("");
          setMsg({ kind: "success", text: "Password changed." });
        } catch (err) {
          setMsg({ kind: "error", text: (err as Error).message });
        } finally {
          setBusy(false);
        }
      }}
    >
      <Panel
        title="Password"
        description="Use a password you don't use anywhere else."
        footer={
          <button
            type="submit"
            disabled={busy || !current || !next || !confirm}
            className="btn-primary px-4 py-2"
          >
            {busy && <Loader2 className="size-4 animate-spin" />} Change
            password
          </button>
        }
      >
        <div className="max-w-md space-y-4">
          {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
          <PasswordInput
            label="Current password"
            autoComplete="current-password"
            required
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
          <PasswordInput
            label="New password"
            autoComplete="new-password"
            required
            minLength={10}
            value={next}
            onChange={(e) => setNext(e.target.value)}
            hint="At least 10 characters with upper and lower case letters and a number."
          />
          <PasswordInput
            label="Confirm new password"
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </div>
      </Panel>
    </form>
  );
}

function TwoFactorPanel() {
  const { me } = useSession();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [setup, setSetup] = useState<{
    secret: string;
    associate: (c: string) => Promise<void>;
  } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{
    kind: "error" | "success";
    text: string;
  } | null>(null);
  const otpUri = setup
    ? `otpauth://totp/Codaq:${encodeURIComponent(me.email)}?secret=${setup.secret}&issuer=Codaq`
    : "";

  useEffect(() => {
    totpEnabled()
      .then(setEnabled)
      .catch(() => setEnabled(false));
  }, []);

  const badge =
    enabled === null ? null : enabled ? (
      <span className="rounded-full bg-success/15 px-2.5 py-0.5 text-xs font-medium text-success">
        On
      </span>
    ) : (
      <span className="rounded-full bg-white/[0.06] px-2.5 py-0.5 text-xs font-medium text-slate-2">
        Off
      </span>
    );

  return (
    <Panel
      title="Two-factor authentication"
      description={
        <>
          Ask for a code from an authenticator app (Google Authenticator,
          1Password, Authy) every time you log in. {badge}
        </>
      }
    >
      <div className="space-y-4">
        {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
        {enabled === null ? (
          <Spinner />
        ) : enabled ? (
          <button
            type="button"
            className="btn-outline px-4 py-2"
            disabled={busy}
            onClick={async () => {
              if (!(await confirmDialog({ title: "Turn off two-factor authentication?", body: "Your account will be protected by your password only.", confirmLabel: "Turn off", danger: true }))) return;
              setBusy(true);
              setMsg(null);
              try {
                await disableTotp();
                setEnabled(false);
                setMsg({
                  kind: "success",
                  text: "Two-factor authentication is off.",
                });
              } catch (e) {
                setMsg({ kind: "error", text: (e as Error).message });
              } finally {
                setBusy(false);
              }
            }}
          >
            Turn off
          </button>
        ) : !setup ? (
          <button
            type="button"
            className="btn-outline px-4 py-2"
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
            {busy ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <KeyRound className="size-4" />
            )}{" "}
            Set up authenticator app
          </button>
        ) : (
          <form
            className="max-w-md space-y-4"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setMsg(null);
              try {
                await setup.associate(code);
                setSetup(null);
                setCode("");
                setEnabled(true);
                setMsg({
                  kind: "success",
                  text: "Two-factor authentication is on. You'll be asked for a code when you log in.",
                });
              } catch (err) {
                setMsg({ kind: "error", text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
          >
            <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-2">
              <li>Open your authenticator app and add an account.</li>
              <li>Enter this setup key (or tap the link on this device).</li>
              <li>Type the 6-digit code it shows.</li>
            </ol>
            <div className="rounded-xl border border-line-soft bg-obsidian p-4 text-sm">
              <p className="font-mono text-sm break-all text-white select-all">
                {setup.secret}
              </p>
              <div className="mt-2 flex items-center gap-3">
                <CopyButton value={setup.secret} />
                <a href={otpUri} className="text-xs text-pink underline">
                  Open in authenticator app
                </a>
              </div>
            </div>
            <Input
              label="6-digit code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              className="font-mono tracking-[0.4em]"
            />
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={busy || code.length !== 6}
                className="btn-primary px-4 py-2"
              >
                {busy && <Loader2 className="size-4 animate-spin" />} Turn on
              </button>
              <button
                type="button"
                className="btn-ghost px-4 py-2"
                onClick={() => setSetup(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </Panel>
  );
}

function SessionsPanel() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Panel
      title="Sessions"
      description="Signed in on a device you no longer use? Sign out everywhere, including this browser. You'll need to log in again."
      footer={
        <button
          type="button"
          className="btn-outline px-4 py-2"
          disabled={busy}
          onClick={async () => {
            if (!(await confirmDialog({ title: "Sign out everywhere?", body: "You'll be signed out of Codaq on every device, including this one.", confirmLabel: "Sign out" }))) return;
            setBusy(true);
            await signOut(); // global sign-out revokes every refresh token
            router.replace("/login");
          }}
        >
          {busy && <Loader2 className="size-4 animate-spin" />} Sign out of all
          devices
        </button>
      }
    />
  );
}
