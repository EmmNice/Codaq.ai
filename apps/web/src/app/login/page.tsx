"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { AuthOptions, AuthShell } from "@/components/auth/auth-shell";
import { Alert, Input, PasswordInput, SubmitButton } from "@codaq/ui";
import { signIn, type SignInResult } from "@/lib/auth";

function safeNext(next: string | null) {
  // Only allow same-site relative paths (prevents open redirects).
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/home";
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mfa, setMfa] = useState<Extract<SignInResult, { status: "MFA_REQUIRED" }> | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Straight to the email form when arriving with an email (e.g. just verified, or from sign-up).
  const [emailStep, setEmailStep] = useState(Boolean(params.get("email")));
  const verified = params.get("verified") === "1";
  const EMAIL_KEY = "codaq:last-email";
  useEffect(() => {
    // Pre-fill the address used last time on this device (never the password).
    const fromLink = params.get("email");
    const last = localStorage.getItem(EMAIL_KEY);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (fromLink || last) setEmail(fromLink ?? last ?? "");
  }, [params]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mfa) {
        await mfa.submit(code);
      } else {
        const r = await signIn(email, password);
        localStorage.setItem(EMAIL_KEY, email.trim().toLowerCase());
        if (r.status === "MFA_REQUIRED") {
          setMfa(r);
          setBusy(false);
          return;
        }
      }
      router.replace(safeNext(params.get("next")));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title={mfa ? "Two-factor authentication" : "Log in to Codaq"}
      subtitle={mfa ? "Enter the 6-digit code from your authenticator app." : verified ? "Your email is verified. Log in to finish setting up." : undefined}
      back={!mfa && emailStep && !verified ? () => setEmailStep(false) : undefined}
      top={
        mfa ? (
          <button
            type="button"
            onClick={() => {
              setMfa(null);
              setCode("");
              setError(null);
            }}
            className="inline-flex items-center gap-1.5 text-sm text-slate hover:text-white"
          >
            <ArrowLeft className="size-4" /> Use a different account
          </button>
        ) : undefined
      }
      footer={
        // ?members=1 (e.g. applying to be an Ambassador): existing Codaq accounts only, no sign-up link.
        params.get("members") === "1" ? (
          <>Only people with a Codaq account can continue.</>
        ) : (
          <>
            New to Codaq?{" "}
            <Link href="/signup" className="font-medium text-pink hover:text-pink-300">
              Create an account
            </Link>
          </>
        )
      }
    >
      {!mfa && !emailStep ? (
        <AuthOptions mode="login" onEmail={() => setEmailStep(true)} />
      ) : (
      <form onSubmit={onSubmit} className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {mfa ? (
          <Input
            label="Authentication code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            required
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            className="text-center font-mono text-lg tracking-[0.5em]"
          />
        ) : (
          <>
            <Input label="Email" type="email" inputMode="email" autoComplete="email" autoCapitalize="off" spellCheck={false} placeholder="you@example.com" required value={email} onChange={(e) => setEmail(e.target.value)} />
            <PasswordInput
              label="Password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              labelAside={
                <Link href={`/forgot-password${email ? `?email=${encodeURIComponent(email)}` : ""}`} className="text-sm text-slate hover:text-pink">
                  Forgot password?
                </Link>
              }
            />
          </>
        )}
        <SubmitButton busy={busy}>{mfa ? "Verify" : "Log in"}</SubmitButton>
      </form>
      )}
    </AuthShell>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
