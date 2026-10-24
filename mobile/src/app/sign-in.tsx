import { Link } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { AuthScreen } from "@/components/auth-screen";
import { Alert, Button, Input, Text } from "@/components/ui";
import { signIn } from "@/lib/auth";
import { missingConfig } from "@/lib/config";
import { useSession } from "@/lib/session";

export default function SignIn() {
  const { signedIn } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mfa, setMfa] = useState<((code: string) => Promise<void>) | null>(null);
  const [code, setCode] = useState("");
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

  if (missingConfig.length) {
    return (
      <AuthScreen title="Not configured" brand>
        <Alert>Set {missingConfig.join(", ")} in mobile/.env (see .env.example), then restart Expo.</Alert>
      </AuthScreen>
    );
  }

  if (mfa) {
    return (
      <AuthScreen title="Two-step verification" subtitle="Enter the 6-digit code from your authenticator app." brand>
        {error ? <Alert>{error}</Alert> : null}
        <Input label="Code" value={code} onChangeText={setCode} keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={6} autoFocus />
        <Button title="Verify" busy={busy} disabled={code.trim().length !== 6} onPress={() => run(async () => { await mfa(code); await signedIn(); })} />
        <Button title="Back" variant="ghost" onPress={() => { setMfa(null); setCode(""); }} />
      </AuthScreen>
    );
  }

  return (
    <AuthScreen title="Welcome back" subtitle="Sign in to keep building with Codaq." brand>
      {error ? <Alert>{error}</Alert> : null}
      <Input testID="signin-email" label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="emailAddress" />
      <Input testID="signin-password" label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" textContentType="password" />
      <Button
        testID="signin-submit"
        title="Sign in"
        busy={busy}
        disabled={!email.trim() || !password}
        onPress={() =>
          run(async () => {
            const r = await signIn(email, password);
            if (r.status === "MFA_REQUIRED") setMfa(() => r.submit);
            else await signedIn();
          })
        }
      />
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Link href="/forgot-password">
          <Text tone="muted">Forgot password?</Text>
        </Link>
        <Link href="/sign-up">
          <Text tone="pink" style={{ fontWeight: "600" }}>Create account</Text>
        </Link>
      </View>
    </AuthScreen>
  );
}
