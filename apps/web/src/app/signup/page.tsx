"use client";

import Link from "next/link";
import { TERMS_VERSION } from "@/lib/legal-version";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { AuthOptions, AuthShell } from "@/components/auth/auth-shell";
import { Alert, cn, Input, PasswordInput, SubmitButton } from "@codaq/ui";
import { api, ApiError } from "@/lib/api";
import { confirmSignUp, resendCode, signIn } from "@/lib/auth";
import { powChallengeFromError, withPowChallenge } from "@codaq/core";
import { TurnstileBox } from "@/components/auth/turnstile";

const DRAFT_KEY = "codaq-signup-draft";
interface SignupDraft {
  email: string;
  name: string;
  step: "form" | "verify";
  at: number;
}

function SignupForm() {
  // Read after mount (static export): whether this visit came through a referral link.
  const [invited, setInvited] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setInvited(Boolean(referralCode()));
  }, []);
  // Hidden from people (and from autofill): only bots fill it in.
  const [honeypot, setHoneypot] = useState("");
  // Turnstile, only when the server asks for it (high-risk sign-ups with keys configured).
  const [captcha, setCaptcha] = useState<{ siteKey: string; resolve: (t: string | null) => void } | null>(null);
  const router = useRouter();
  const params = useSearchParams();
  const [step, setStep] = useState<"options" | "form" | "verify">("options");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  /** Set when the email belongs to an account closed in the last 14 days. */
  const [closedAccount, setClosedAccount] = useState<{ purgeAfter?: string } | null>(null);

  // Resume an interrupted sign-up (closed tab, lost connection): the email and name typed so far,
  // and the verification step if the code was already sent. The password is never stored.
  useEffect(() => {
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "null") as SignupDraft | null;
      if (!d || Date.now() - d.at > 24 * 3600_000) return localStorage.removeItem(DRAFT_KEY);
      /* eslint-disable react-hooks/set-state-in-effect */
      setEmail(d.email ?? "");
      setName(d.name ?? "");
      if (d.step === "verify" && d.email) {
        setStep("verify");
        setInfo(`Enter the 6-digit code we sent to ${d.email}.`);
      } else if (d.email) setStep("form");
      /* eslint-enable react-hooks/set-state-in-effect */
    } catch {
      /* ignore */
    }
  }, []);
  useEffect(() => {
    if (step === "options" || (!email && !name)) return;
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ email, name, step: step === "verify" ? "verify" : "form", at: Date.now() } satisfies SignupDraft));
  }, [email, name, step]);

  const nextUrl = () => {
    const plan = params.get("plan");
    if (plan) return `/billing?plan=${encodeURIComponent(plan)}${params.get("price") ? `&price=${params.get("price")}` : ""}`;
    return "/home";
  };

  async function signup(replaceDeleted = false) {
    setBusy(true);
    setError(null);
    try {
      // When the network looks busy or automated, the server asks for a quick proof-of-work check
      // (428 CHALLENGE_REQUIRED); the browser solves it in a second or two and sends again.
      await withPowChallenge(
        (proofs) => api("/auth/signup", { auth: false, body: { email, password, name: name || undefined, termsVersion: TERMS_VERSION, ...(replaceDeleted ? { replaceDeleted: true } : {}), ...proofs, ...(honeypot ? { website: honeypot } : {}), ...(referralCode() ? { ref: referralCode() } : {}) } }),
        powChallengeFromError,
        () => setInfo("Checking your connection, one moment…"),
        (siteKey) => new Promise<string | null>((resolve) => setCaptcha({ siteKey, resolve })),
      );
      setClosedAccount(null);
      setStep("verify");
      setInfo(
        replaceDeleted
          ? `We sent a 6-digit code to ${email}. When you verify it, your old account is permanently deleted.`
          : `We sent a 6-digit code to ${email}.`,
      );
    } catch (err) {
      if (err instanceof ApiError && err.code === "RECENTLY_DELETED") {
        setClosedAccount({ purgeAfter: err.details?.purgeAfter as string | undefined });
      } else if (err instanceof ApiError && err.code === "EMAIL_EXISTS") {
        setError("An account with this email already exists.");
      } else setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function onSignup(e: React.FormEvent) {
    e.preventDefault();
    await signup(false);
  }

  async function onVerify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await confirmSignUp(email, code);
      localStorage.removeItem(DRAFT_KEY);
      // Resumed after a reload: the password isn't kept, so log in to continue.
      if (!password) return router.replace(`/login?email=${encodeURIComponent(email)}&verified=1`);
      await signIn(email, password);
      router.replace(nextUrl());
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  if (step === "verify") {
    return (
      <AuthShell
        title="Check your email"
        subtitle={info}
        back={() => {
          localStorage.removeItem(DRAFT_KEY);
          setCode("");
          setStep("form");
        }}
      >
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

  if (closedAccount) {
    const until = closedAccount.purgeAfter ? new Date(closedAccount.purgeAfter).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }) : null;
    return (
      <AuthShell title="You recently deleted an account" subtitle={`An account with ${email} was deleted${until ? ` and will be permanently removed on ${until}` : " recently"}.`}>
        <div className="space-y-4">
          {error && <Alert>{error}</Alert>}
          <div className="rounded-xl border border-line bg-charcoal p-4 text-sm leading-relaxed text-slate-2">
            <p className="font-medium text-white">Want your old account back?</p>
            <p className="mt-1">
              Until then our support team can restore it with all its projects. Email{" "}
              <a href="mailto:support@getcodaq.com?subject=Restore%20my%20Codaq%20account" className="text-pink underline">
                support@getcodaq.com
              </a>{" "}
              from this address.
            </p>
          </div>
          <div className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm leading-relaxed text-[#ffb3c1]">
            <p className="font-medium">Starting a new account deletes the old one for good</p>
            <p className="mt-1">As soon as you verify the new account, the old account and everything in it (projects, published apps, databases and files) are permanently deleted. Support can no longer restore it.</p>
          </div>
          <a href="mailto:support@getcodaq.com?subject=Restore%20my%20Codaq%20account" className="btn-primary w-full py-3">
            Contact support to restore it
          </a>
          <button type="button" disabled={busy} onClick={() => void signup(true)} className="btn-outline w-full py-3">
            {busy ? "Working…" : "Delete the old account and create a new one"}
          </button>
          <button type="button" onClick={() => setClosedAccount(null)} className="btn-ghost w-full">
            Use a different email
          </button>
        </div>
      </AuthShell>
    );
  }

  if (step === "options") {
    return (
      <AuthShell title="Create a Codaq account" footer={
        <>
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-pink hover:text-pink-300">
            Log in
          </Link>
        </>
      }>
        <AuthOptions mode="signup" onEmail={() => setStep("form")} />
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Sign up with email"
      subtitle="Includes $5 of AI credit. No card needed."
      back={() => setStep("options")}
      footer={
        <>
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-pink hover:text-pink-300">
            Log in
          </Link>
        </>
      }
    >
      {captcha && (
        <TurnstileBox
          siteKey={captcha.siteKey}
          onToken={(t) => (captcha.resolve(t), setCaptcha(null))}
          onClose={() => (captcha.resolve(null), setCaptcha(null))}
        />
      )}
      {invited && (
        <p className="mb-4 rounded-xl border border-pink/30 bg-pink/[0.07] px-4 py-3 text-sm text-slate-2">
          You were invited by a friend. You both get <span className="font-medium text-white">$10 in building credit</span> as soon as either of you subscribes to a paid plan.
        </p>
      )}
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
        <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
          <label>
            Website
            <input type="text" name="website" tabIndex={-1} autoComplete="off" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} />
          </label>
        </div>
        <Input label="Email" autoFocus type="email" inputMode="email" autoComplete="email" autoCapitalize="off" spellCheck={false} placeholder="you@example.com" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <PasswordInput label="Password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />
        <PasswordChecklist password={password} />
        <SubmitButton busy={busy}>Create account</SubmitButton>
        <p className="text-center text-xs leading-relaxed text-slate">
          By creating an account you agree to the{" "}
          <Link href="/legal/terms" target="_blank" className="text-pink underline-offset-2 hover:underline">
            Terms of Service
          </Link>{" "}
          and{" "}
          <Link href="/legal/privacy" target="_blank" className="text-pink underline-offset-2 hover:underline">
            Privacy Policy
          </Link>
          .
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

const REF_KEY = "codaq-ref";
/** A ?ref= code from a shared link, remembered for 30 days in this browser (the server checks it). */
function rememberReferral() {
  try {
    const ref = new URLSearchParams(window.location.search).get("ref");
    if (ref && /^[0-9A-Za-z-]{6,16}$/.test(ref)) localStorage.setItem(REF_KEY, JSON.stringify({ ref, at: Date.now() }));
  } catch {
    /* storage unavailable */
  }
}
function referralCode(): string | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(REF_KEY) ?? "null") as { ref: string; at: number } | null;
    return v && Date.now() - v.at < 30 * 86400_000 ? v.ref : undefined;
  } catch {
    return undefined;
  }
}
if (typeof window !== "undefined") rememberReferral();

export default function SignupPage() {
  return (
    <Suspense>
      <SignupForm />
    </Suspense>
  );
}
