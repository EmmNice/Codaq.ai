import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { AuthScreen } from "@/components/auth-screen";
import { Alert, Input, PasswordInput, SubmitButton, Text } from "@/components/ui";
import { confirmNewPassword, forgotPassword, signIn } from "@/lib/auth";
import { userMessage } from "@/lib/errors";
import { useSession } from "@/lib/session";

/** Port of apps/web/src/app/forgot-password/page.tsx. */
export default function ForgotPassword() {
  const { signedIn } = useSession();
  const params = useLocalSearchParams<{ email?: string }>();
  const [step, setStep] = useState<"email" | "reset">("email");
  const [email, setEmail] = useState(params.email ?? "");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (step === "email") {
        await forgotPassword(email);
        setStep("reset");
      } else {
        await confirmNewPassword(email, code, password);
        await signIn(email, password);
        await signedIn();
        return;
      }
    } catch (e) {
      setError(userMessage(e));
    }
    setBusy(false);
  };

  return (
    <AuthScreen
      title={step === "email" ? "Reset your password" : "Choose a new password"}
      subtitle={step === "email" ? "We'll email you a reset code." : `If an account exists for ${email.trim()}, we sent it a code.`}
      back={() => (step === "reset" ? setStep("email") : router.back())}
      footer={
        <Text tone="pink" style={{ fontSize: 14 }} accessibilityRole="link" onPress={() => router.replace("/sign-in")}>
          Back to log in
        </Text>
      }
    >
      {error ? <Alert>{error}</Alert> : null}
      {step === "email" ? (
        <Input label="Email" value={email} onChangeText={setEmail} placeholder="you@example.com" autoFocus autoCapitalize="none" autoCorrect={false} autoComplete="email" keyboardType="email-address" textContentType="emailAddress" />
      ) : (
        <>
          <Input label="Reset code" value={code} onChangeText={(v) => setCode(v.replace(/\D/g, ""))} keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={6} autoFocus />
          <PasswordInput label="New password" value={password} onChangeText={setPassword} autoComplete="new-password" textContentType="newPassword" />
          <Text tone="slate" style={{ fontSize: 12, marginTop: -8 }}>At least 10 characters with upper and lower case letters and a number.</Text>
        </>
      )}
      <SubmitButton
        title={step === "email" ? "Send reset code" : "Reset password"}
        busy={busy}
        disabled={step === "email" ? !email.trim() : code.length !== 6 || password.length < 10}
        onPress={() => void submit()}
      />
    </AuthScreen>
  );
}
