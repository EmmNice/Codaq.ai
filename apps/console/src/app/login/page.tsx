"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Alert, Input, LogoMark, SubmitButton } from "@codaq/ui";
import { signIn, type SignInStep, markSignedIn, signInError } from "@/lib/auth";

function safeNext(next: string | null) {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [value, setValue] = useState("");
  const [step, setStep] = useState<SignInStep | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function advance(next: Promise<SignInStep>) {
    setBusy(true);
    setError(null);
    try {
      const s = await next;
      setValue("");
      if (s.kind === "DONE") {
        markSignedIn();
        router.replace(safeNext(params.get("next")));
        return;
      }
      setStep(s);
    } catch (e) {
      setError(signInError(e).message);
    }
    setBusy(false);
  }

  const title =
    step?.kind === "NEW_PASSWORD" ? "Set a new password" : step?.kind === "MFA_SETUP" ? "Set up two-factor authentication" : step?.kind === "MFA_CODE" ? "Enter your code" : "Staff sign in";

  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center gap-3">
          <LogoMark className="size-9" glow={false} tone="console" />
          <div>
            <p className="font-wordmark text-xl font-extrabold text-white">Codaq Console</p>
            <p className="text-xs text-slate">Authorized staff only</p>
          </div>
        </div>
        <form
          className="card space-y-4 p-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (!step) void advance(signIn(email, password));
            else if (step.kind !== "DONE") void advance(step.submit(value));
          }}
        >
          <h1 className="text-lg font-semibold text-white">{title}</h1>
          {error && <Alert>{error}</Alert>}

          {!step && (
            <>
              <Input label="Work email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
              <Input label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            </>
          )}
          {step?.kind === "NEW_PASSWORD" && (
            <Input
              label="New password"
              type="password"
              autoComplete="new-password"
              required
              minLength={14}
              hint="14+ characters with upper and lower case, a number and a symbol."
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
          {step?.kind === "MFA_SETUP" && (
            <>
              <p className="text-slate-2">Staff accounts require an authenticator app. Add this key, then enter the 6-digit code.</p>
              <p className="rounded-lg border border-line-soft bg-obsidian p-3 font-mono text-xs break-all text-white select-all">{step.secret}</p>
              <a
                className="text-xs text-accent-300 underline"
                href={`otpauth://totp/Codaq%20Console:${encodeURIComponent(step.email)}?secret=${step.secret}&issuer=Codaq%20Console`}
              >
                Open in authenticator app
              </a>
            </>
          )}
          {(step?.kind === "MFA_SETUP" || step?.kind === "MFA_CODE") && (
            <Input
              label="Authentication code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value.replace(/\D/g, ""))}
              className="text-center font-mono text-lg tracking-[0.5em]"
            />
          )}
          <SubmitButton busy={busy}>Continue</SubmitButton>
        </form>
        <p className="mt-6 text-center text-xs text-slate">Access is logged. Accounts are issued by a Codaq administrator.</p>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
