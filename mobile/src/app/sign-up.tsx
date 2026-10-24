import { useState } from "react";
import { AuthScreen } from "@/components/auth-screen";
import { Alert, Button, Input, Text } from "@/components/ui";
import { accountApi, ApiError } from "@/lib/api";
import { confirmSignUp, resendCode, signIn } from "@/lib/auth";
import { openLegal, TERMS_VERSION } from "@/lib/legal";
import { useSession } from "@/lib/session";

const PASSWORD_RULE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{10,128}$/;

export default function SignUp() {
  const { signedIn } = useSession();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"form" | "verify">("form");
  const [replaceDeleted, setReplaceDeleted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await fn();
    } catch (e) {
      if (e instanceof ApiError && e.code === "RECENTLY_DELETED") {
        setReplaceDeleted(true);
        setError(`${e.message} Tap "Create account" again to start fresh with this email.`);
      } else if (e instanceof ApiError && e.code === "EMAIL_EXISTS") {
        setError("An account with this email already exists. Sign in instead.");
      } else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (step === "verify") {
    return (
      <AuthScreen title="Check your email" subtitle={`We sent a 6-digit code to ${email.trim()}.`}>
        {error ? <Alert>{error}</Alert> : null}
        {info ? <Alert kind="success">{info}</Alert> : null}
        <Input label="Code" value={code} onChangeText={setCode} keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={6} autoFocus />
        <Button
          title="Verify and continue"
          busy={busy}
          disabled={code.trim().length !== 6}
          onPress={() =>
            run(async () => {
              await confirmSignUp(email, code);
              const r = await signIn(email, password);
              if (r.status === "SIGNED_IN") await signedIn();
            })
          }
        />
        <Button title="Send a new code" variant="ghost" onPress={() => run(async () => { await resendCode(email); setInfo("New code sent."); })} />
      </AuthScreen>
    );
  }

  const valid = /\S+@\S+\.\S+/.test(email.trim()) && PASSWORD_RULE.test(password);
  return (
    <AuthScreen title="Start building" subtitle="New accounts get $5 of free AI credit. No card required.">
      {error ? <Alert>{error}</Alert> : null}
      <Input label="Name (optional)" value={name} onChangeText={setName} autoComplete="name" textContentType="name" maxLength={80} />
      <Input label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="emailAddress" />
      <Input
        label="Password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete="new-password"
        textContentType="newPassword"
        placeholder="10+ characters, upper & lower case, a number"
      />
      <Button
        title="Create account"
        busy={busy}
        disabled={!valid}
        onPress={() =>
          run(async () => {
            await accountApi.signUp({ email: email.trim().toLowerCase(), password, name: name.trim() || undefined, replaceDeleted: replaceDeleted || undefined, termsVersion: TERMS_VERSION });
            setStep("verify");
          })
        }
      />
      <Text tone="muted" style={{ fontSize: 12, textAlign: "center", lineHeight: 18 }}>
        By creating an account you agree to the{" "}
        <Text tone="pink" style={{ fontSize: 12 }} accessibilityRole="link" onPress={() => void openLegal("terms")}>
          Terms of Service
        </Text>{" "}
        and{" "}
        <Text tone="pink" style={{ fontSize: 12 }} accessibilityRole="link" onPress={() => void openLegal("privacy")}>
          Privacy Policy
        </Text>
        .
      </Text>
    </AuthScreen>
  );
}
