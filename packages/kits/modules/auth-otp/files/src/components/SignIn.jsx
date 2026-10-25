// Phone-first sign-in with a one-time code, and email as the fallback. Codaq module: auth-otp.
import { useEffect, useState } from "react";
import { normalizeEmail, normalizePhone } from "../../shared/validation.js";
import { requestCode, verifyCode } from "../lib/auth.js";
import { Button, ErrorNote, Field, Input } from "./ui.jsx";

export default function SignIn({ onSignedIn, title = "Sign in", subtitle = "We'll text you a 6-digit code." }) {
  const [method, setMethod] = useState("phone");
  const [contact, setContact] = useState("");
  const [challenge, setChallenge] = useState(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return undefined;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  async function send(e) {
    e?.preventDefault();
    setError(null);
    const value = method === "phone" ? normalizePhone(contact) : normalizeEmail(contact);
    if (!value) return setError(new Error(method === "phone" ? "Enter a valid mobile number, e.g. 0803 123 4567." : "Enter a valid email address."));
    setBusy(true);
    try {
      const r = await requestCode(method === "phone" ? { phone: value } : { email: value });
      setChallenge(r);
      setWait(r.resendInSec ?? 60);
      setCode("");
    } catch (err) {
      setError(err);
      if (err.details?.retryAfterSec) setWait(err.details.retryAfterSec);
    } finally {
      setBusy(false);
    }
  }

  async function verify(e) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      // Verify first: `onSignedIn?.(await …)` would skip the call entirely when no callback is passed.
      const user = await verifyCode({ challengeId: challenge.challengeId, code });
      if (onSignedIn) onSignedIn(user);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const switchMethod = () => {
    setMethod(method === "phone" ? "email" : "phone");
    setContact("");
    setChallenge(null);
    setError(null);
  };

  return (
    <div className="mx-auto w-full max-w-sm space-y-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">{title}</h1>
        <p className="mt-1 text-sm text-slate-600">{challenge ? `Enter the code we sent to ${contact}.` : method === "phone" ? subtitle : "We'll email you a 6-digit code."}</p>
      </div>
      {!challenge ? (
        <form onSubmit={send} className="space-y-4" noValidate>
          <Field label={method === "phone" ? "Phone number" : "Email"} id="contact">
            <Input
              id="contact"
              type={method === "phone" ? "tel" : "email"}
              inputMode={method === "phone" ? "tel" : "email"}
              autoComplete={method === "phone" ? "tel" : "email"}
              placeholder={method === "phone" ? "0803 123 4567" : "you@example.com"}
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              required
            />
          </Field>
          <ErrorNote error={error} />
          <Button type="submit" loading={busy} className="w-full" disabled={wait > 0}>
            {wait > 0 ? `Send again in ${wait}s` : "Send code"}
          </Button>
        </form>
      ) : (
        <form onSubmit={verify} className="space-y-4" noValidate>
          <Field label="6-digit code" id="code" hint={challenge.demoCode ? `Demo mode: use ${challenge.demoCode}` : "The code expires in 5 minutes."}>
            <Input
              id="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              placeholder="123456"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              className="text-center text-2xl tracking-[0.5em]"
              required
            />
          </Field>
          <ErrorNote error={error} />
          <Button type="submit" loading={busy} className="w-full" disabled={code.length !== 6}>
            Continue
          </Button>
          <div className="flex items-center justify-between text-sm">
            <button type="button" className="font-medium text-brand disabled:text-slate-400" onClick={send} disabled={wait > 0 || busy}>
              {wait > 0 ? `Resend in ${wait}s` : "Resend code"}
            </button>
            <button type="button" className="text-slate-600 underline" onClick={() => setChallenge(null)}>
              Change {method === "phone" ? "number" : "email"}
            </button>
          </div>
        </form>
      )}
      <button type="button" className="w-full text-center text-sm text-slate-600 underline" onClick={switchMethod}>
        {method === "phone" ? "No SMS? Use your email instead" : "Use your phone number instead"}
      </button>
      {error?.details?.fallback === "email" && method === "phone" && (
        <Button variant="secondary" className="w-full" onClick={switchMethod}>
          Send the code by email
        </Button>
      )}
    </div>
  );
}
