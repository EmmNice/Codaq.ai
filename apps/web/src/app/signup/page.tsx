"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { AuthShell } from "@/components/auth/auth-shell";
import { Alert, cn, Input, PasswordInput, SubmitButton } from "@codaq/ui";
import { api, ApiError } from "@/lib/api";
import { confirmSignUp, resendCode, signIn } from "@/lib/auth";

function SignupForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [step, setStep] = useState<"form" | "verify">("form");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const nextUrl = () => {
    const plan = params.get("plan");
    if (plan) return `/billing?plan=${encodeURIComponent(plan)}${params.get("price") ? `&price=${params.get("price")}` : ""}`;
    return "/home";
  };

  async function onSignup(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/auth/signup", { auth: false, body: { email, password, name: name || undefined } });
      setStep("verify");
      setInfo(`We sent a 6-digit code to ${email}.`);
    } catch (err) {
      if (err instanceof ApiError && err.code === "EMAIL_EXISTS") {
        setError("An account with this email already exists.");
      } else setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function onVerify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await confirmSignUp(email, code);
      await signIn(email, password);
      router.replace(nextUrl());
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  if (step === "verify") {
    return (
      <AuthShell title="Check your email" subtitle={info}>
        <form onSubmit={onVerify} className="space-y-4">
          {error && <Alert>{error}</Alert>}
          <Input
            label="Verification code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            className="text-center font-mono text-lg tracking-[0.5em]"
          />
          <SubmitButton busy={busy}>Verify and continue</SubmitButton>
          <button
            type="button"
            className="btn-ghost w-full"
            onClick={async () => {
              setError(null);
              try {
                await resendCode(email);
                setInfo(`New code sent to ${email}.`);
              } catch (err) {
                setError((err as Error).message);
              }
            }}
          >
            Resend code
          </button>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Create your account"
      subtitle="Includes $5 of AI credit. No card needed."
      footer={
        <>
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-pink hover:text-pink-300">
            Log in
          </Link>
        </>
      }
    >
      <form onSubmit={onSignup} className="space-y-4">
        {error && (
          <Alert>
            {error}{" "}
            {error.includes("already exists") && (
              <Link href="/login" className="underline">
                Log in instead
              </Link>
            )}
          </Alert>
        )}
        <Input label="Name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        <Input label="Email" type="email" inputMode="email" autoComplete="email" autoCapitalize="off" spellCheck={false} placeholder="you@example.com" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <PasswordInput label="Password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />
        <PasswordChecklist password={password} />
        <SubmitButton busy={busy}>Create account</SubmitButton>
        <p className="text-center text-xs text-slate">
          By signing up you agree to the Codaq Terms of Service and Privacy Policy.
        </p>
      </form>
    </AuthShell>
  );
}

/** Live password rules, matching the account password policy. */
function PasswordChecklist({ password }: { password: string }) {
  const rules = [
    { ok: password.length >= 10, label: "10+ characters" },
    { ok: /[a-z]/.test(password) && /[A-Z]/.test(password), label: "Upper & lower case" },
    { ok: /\d/.test(password), label: "A number" },
  ];
  return (
    <ul className="-mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-label="Password requirements">
      {rules.map((r) => (
        <li key={r.label} className={cn("inline-flex items-center gap-1.5 transition", r.ok ? "text-success" : "text-slate")}>
          <span className={cn("size-1.5 rounded-full", r.ok ? "bg-success" : "bg-slate/60")} /> {r.label}
        </li>
      ))}
    </ul>
  );
}

export default function SignupPage() {
  return (
    <Suspense>
      <SignupForm />
    </Suspense>
  );
}
