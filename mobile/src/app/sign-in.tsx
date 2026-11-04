import * as SecureStore from "expo-secure-store";
import { router, useLocalSearchParams } from "expo-router";
import { ArrowLeft } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Pressable } from "react-native";
import { AuthOptions, AuthScreen, FooterLink } from "@/components/auth-screen";
import { Alert, Input, PasswordInput, SubmitButton, Text } from "@/components/ui";
import { signIn, type SignInResult } from "@/lib/auth";
import { missingConfig } from "@/lib/config";
import { userMessage } from "@/lib/errors";
import { useSession } from "@/lib/session";
import { palettes } from "@/lib/theme";

/** Port of apps/web/src/app/login/page.tsx. */
const EMAIL_KEY = "codaq.last-email";

export default function SignIn() {
  const { signedIn } = useSession();
  const params = useLocalSearchParams<{ email?: string; verified?: string }>();
  const verified = params.verified === "1";
  const [emailStep, setEmailStep] = useState(Boolean(params.email));
  const [email, setEmail] = useState(params.email ?? "");
  const [password, setPassword] = useState("");
  const [mfa, setMfa] = useState<Extract<SignInResult, { status: "MFA_REQUIRED" }> | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Pre-fill the address used last time on this device (never the password).
  useEffect(() => {
    if (params.email) return;
    void SecureStore.getItemAsync(EMAIL_KEY).then((v) => v && setEmail((cur) => cur || v)).catch(() => undefined);
  }, [params.email]);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (mfa) {
        await mfa.submit(code);
      } else {
        const r = await signIn(email, password);
        void SecureStore.setItemAsync(EMAIL_KEY, email.trim().toLowerCase()).catch(() => undefined);
        if (r.status === "MFA_REQUIRED") {
          setMfa(r);
          setBusy(false);
          return;
        }
      }
      await signedIn();
    } catch (e) {
      setError(userMessage(e));
      setBusy(false);
    }
  };

  if (missingConfig.length) {
    return (
      <AuthScreen title="Log in to Codaq">
        <Alert>This build isn&apos;t set up yet. Please install the latest version of Codaq.</Alert>
      </AuthScreen>
    );
  }

  return (
    <AuthScreen
      title={mfa ? "Two-factor authentication" : "Log in to Codaq"}
      subtitle={mfa ? "Enter the 6-digit code from your authenticator app." : verified ? "Your email is verified. Log in to finish setting up." : undefined}
      back={!mfa && emailStep && !verified ? () => (setEmailStep(false), setError(null)) : undefined}
      top={
        mfa ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setMfa(null);
              setCode("");
              setError(null);
            }}
            style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
          >
            <ArrowLeft size={16} color={palettes.light.slate} />
            <Text tone="slate" style={{ fontSize: 14 }}>Use a different account</Text>
          </Pressable>
        ) : undefined
      }
      footer={<FooterLink text="New to Codaq?" link="Create an account" onPress={() => router.replace("/sign-up")} />}
    >
      {!mfa && !emailStep ? (
        <AuthOptions onEmail={() => setEmailStep(true)} />
      ) : (
        <>
          {error ? <Alert>{error}</Alert> : null}
          {mfa ? (
            <Input
              label="Authentication code"
              keyboardType="number-pad"
              autoComplete="one-time-code"
              textContentType="oneTimeCode"
              maxLength={6}
              autoFocus
              value={code}
              onChangeText={(v) => setCode(v.replace(/\D/g, ""))}
              onSubmitEditing={() => code.length === 6 && void submit()}
              style={{ textAlign: "center", fontSize: 18, letterSpacing: 8 }}
            />
          ) : (
            <>
              <Input
                testID="signin-email"
                label="Email"
                value={email}
                onChangeText={setEmail}
                placeholder="you@example.com"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                keyboardType="email-address"
                textContentType="emailAddress"
                returnKeyType="next"
              />
              <PasswordInput
                testID="signin-password"
                label="Password"
                value={password}
                onChangeText={setPassword}
                autoComplete="current-password"
                textContentType="password"
                returnKeyType="go"
                onSubmitEditing={() => void submit()}
                labelAside={
                  <Text tone="slate" style={{ fontSize: 14 }} accessibilityRole="link" onPress={() => router.push({ pathname: "/forgot-password", params: email ? { email } : {} })}>
                    Forgot password?
                  </Text>
                }
              />
            </>
          )}
          <SubmitButton
            testID="signin-submit"
            title={mfa ? "Verify" : "Log in"}
            busy={busy}
            disabled={mfa ? code.length !== 6 : !email.trim() || !password}
            onPress={() => void submit()}
          />
        </>
      )}
    </AuthScreen>
  );
}
