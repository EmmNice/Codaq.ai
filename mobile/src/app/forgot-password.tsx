import { router } from "expo-router";
import { useState } from "react";
import { AuthScreen } from "@/components/auth-screen";
import { Alert, Button, Input } from "@/components/ui";
import { confirmNewPassword, forgotPassword } from "@/lib/auth";

export default function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!sent) {
    return (
      <AuthScreen title="Forgot your password?" subtitle="We'll email you a code to set a new one.">
        {error ? <Alert>{error}</Alert> : null}
        <Input label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" />
        <Button title="Send code" busy={busy} disabled={!email.trim()} onPress={() => run(async () => { await forgotPassword(email); setSent(true); })} />
      </AuthScreen>
    );
  }
  return (
    <AuthScreen title="Set a new password" subtitle={`If ${email.trim()} has an account, a code is on its way.`}>
      {error ? <Alert>{error}</Alert> : null}
      <Input label="Code" value={code} onChangeText={setCode} keyboardType="number-pad" autoComplete="one-time-code" maxLength={6} />
      <Input label="New password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="new-password" textContentType="newPassword" />
      <Button
        title="Save password"
        busy={busy}
        disabled={code.trim().length !== 6 || password.length < 10}
        onPress={() =>
          run(async () => {
            await confirmNewPassword(email, code, password);
            router.replace("/sign-in");
          })
        }
      />
    </AuthScreen>
  );
}
