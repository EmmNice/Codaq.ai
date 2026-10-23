"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AuthShell } from "@/components/auth/auth-shell";
import { Alert, Input, SubmitButton } from "@codaq/ui";
import { confirmNewPassword, forgotPassword, signIn } from "@/lib/auth";

export default function ForgotPasswordPage() {
  const router = useRouter();
  const [step, setStep] = useState<"email" | "reset">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (step === "email") {
        await forgotPassword(email);
        setStep("reset");
      } else {
        await confirmNewPassword(email, code, password);
        await signIn(email, password);
        router.replace("/home");
        return;
      }
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  }

  return (
    <AuthShell
      title={step === "email" ? "Reset your password" : "Choose a new password"}
      subtitle={step === "email" ? "We'll email you a reset code." : `If an account exists for ${email}, we sent it a code.`}
      footer={
        <Link href="/login" className="text-pink hover:text-pink-300">
          Back to log in
        </Link>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {step === "email" ? (
          <Input label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        ) : (
          <>
            <Input
              label="Reset code"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            />
            <Input
              label="New password"
              type="password"
              autoComplete="new-password"
              required
              minLength={10}
              hint="At least 10 characters with upper and lower case letters and a number."
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </>
        )}
        <SubmitButton busy={busy}>{step === "email" ? "Send reset code" : "Reset password"}</SubmitButton>
      </form>
    </AuthShell>
  );
}
