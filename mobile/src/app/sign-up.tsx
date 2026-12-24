import AsyncStorage from "@react-native-async-storage/async-storage";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { Linking, View } from "react-native";
import { AuthOptions, AuthScreen, FooterLink } from "@/components/auth-screen";
import { Alert, Button, Input, PasswordInput, SubmitButton, Text } from "@/components/ui";
import { accountApi, ApiError } from "@/lib/api";
import { confirmSignUp, resendCode, signIn } from "@/lib/auth";
import { userMessage } from "@/lib/errors";
import { openLegal } from "@/lib/legal";
import { formatUsd } from "@codaq/core";
import { useAppConfig } from "@/lib/app-config";
import { TurnstileSheet } from "@/components/turnstile-sheet";
import { useSession } from "@/lib/session";
import { palettes, radius } from "@/lib/theme";

/** Port of apps/web/src/app/signup/page.tsx (options → email form → verify code). */
const DRAFT_KEY = "codaq-signup-draft";
interface Draft {
  email: string;
  step: "form" | "verify";
  at: number;
}
const t = palettes.light;

function PasswordChecklist({ password }: { password: string }) {
  const rules = [
    { ok: password.length >= 10, label: "10+ characters" },
    { ok: /[a-z]/.test(password) && /[A-Z]/.test(password), label: "Upper & lower case" },
    { ok: /\d/.test(password), label: "A number" },
  ];
  return (
    <View accessibilityLabel="Password requirements" style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 4, marginTop: -8 }}>
      {rules.map((r) => (
        <View key={r.label} style={{ flexDirection: "row", alignItems: "center", gap: 6 }} accessibilityLabel={`${r.label}${r.ok ? ", done" : ""}`}>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: r.ok ? t.success : `${t.slate}99` }} />
          <Text tone={r.ok ? "success" : "slate"} style={{ fontSize: 12 }}>{r.label}</Text>
        </View>
      ))}
    </View>
  );
}

export default function SignUp() {
  const appCfg = useAppConfig();
  const SUPPORT = appCfg.supportEmail;
  // Staff can pause sign-ups from the console; say so before anyone fills in the form.
  const paused = appCfg.features.signups ? null : <Alert>New sign-ups are paused. {appCfg.maintenanceMessage}</Alert>;
  const freeMicro = appCfg.plans.FREE?.creditsMicro ?? 0;
  const freeCredit = freeMicro > 0 ? formatUsd(freeMicro, { precision: 0 }) : null;
  const { signedIn } = useSession();
  const [step, setStep] = useState<"options" | "form" | "verify">("options");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  // Turnstile, only when the server asks for it (high-risk sign-ups with keys configured).
  const [captcha, setCaptcha] = useState<{ siteKey: string; resolve: (t: string | null) => void } | null>(null);
  const [closedAccount, setClosedAccount] = useState<{ purgeAfter?: string } | null>(null);

  // Resume an interrupted sign-up (app closed, lost connection). The password is never stored.
  useEffect(() => {
    void AsyncStorage.getItem(DRAFT_KEY).then((raw) => {
      const d = raw ? (JSON.parse(raw) as Draft) : null;
      if (!d || Date.now() - d.at > 24 * 3600_000) return void AsyncStorage.removeItem(DRAFT_KEY);
      setEmail(d.email);
      if (d.step === "verify") {
        setStep("verify");
        setInfo(`Enter the 6-digit code we sent to ${d.email}.`);
      } else setStep("form");
    });
  }, []);
  useEffect(() => {
    if (step === "options" || !email) return;
    void AsyncStorage.setItem(DRAFT_KEY, JSON.stringify({ email, step: step === "verify" ? "verify" : "form", at: Date.now() } satisfies Draft));
  }, [email, step]);

  const valid = /^\S+@\S+\.\S+$/.test(email.trim()) && password.length >= 10 && /[a-z]/.test(password) && /[A-Z]/.test(password) && /\d/.test(password);

  const signup = async (replaceDeleted = false) => {
    setBusy(true);
    setError(null);
    try {
      const address = email.trim().toLowerCase();
      await accountApi.signUp(
        { email: address, password, termsVersion: appCfg.termsVersion, ...(replaceDeleted ? { replaceDeleted: true } : {}) },
        () => setInfo("Checking your connection, one moment…"),
        (siteKey) => new Promise<string | null>((resolve) => setCaptcha({ siteKey, resolve })),
      );
      setClosedAccount(null);
      setStep("verify");
      setInfo(replaceDeleted ? `We sent a 6-digit code to ${address}. When you verify it, your old account is permanently deleted.` : `We sent a 6-digit code to ${address}.`);
    } catch (e) {
      if (e instanceof ApiError && e.code === "RECENTLY_DELETED") setClosedAccount({ purgeAfter: e.details?.purgeAfter as string | undefined });
      else if (e instanceof ApiError && e.code === "EMAIL_EXISTS") setError("An account with this email already exists.");
      else setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    setBusy(true);
    setError(null);
    try {
      await confirmSignUp(email, code);
      await AsyncStorage.removeItem(DRAFT_KEY);
      // Resumed after a restart: the password isn't kept, so log in to continue.
      if (!password) return router.replace({ pathname: "/sign-in", params: { email: email.trim().toLowerCase(), verified: "1" } });
      await signIn(email, password);
      await signedIn();
    } catch (e) {
      setError(userMessage(e));
      setBusy(false);
    }
  };

  const loginFooter = <FooterLink text="Already have an account?" link="Log in" onPress={() => router.replace("/sign-in")} />;

  if (step === "verify") {
    return (
      <AuthScreen
        title="Check your email"
        subtitle={info ?? undefined}
        back={() => {
          void AsyncStorage.removeItem(DRAFT_KEY);
          setCode("");
          setStep("form");
        }}
      >
        {error ? <Alert>{error}</Alert> : null}
        <Input
          label="Verification code"
          keyboardType="number-pad"
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
          maxLength={6}
          autoFocus
          value={code}
          onChangeText={(v) => setCode(v.replace(/\D/g, ""))}
          onSubmitEditing={() => code.length === 6 && void verify()}
          style={{ textAlign: "center", fontSize: 18, letterSpacing: 8 }}
        />
        <SubmitButton title="Verify and continue" busy={busy} disabled={code.length !== 6} onPress={() => void verify()} />
        <Button
          title="Resend code"
          variant="ghost"
          onPress={async () => {
            setError(null);
            try {
              await resendCode(email);
              setInfo(`New code sent to ${email.trim().toLowerCase()}.`);
            } catch (e) {
              setError(userMessage(e));
            }
          }}
        />
      </AuthScreen>
    );
  }

  if (closedAccount) {
    const until = closedAccount.purgeAfter ? new Date(closedAccount.purgeAfter).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }) : null;
    const mail = () => void Linking.openURL(`mailto:${SUPPORT}?subject=${encodeURIComponent("Restore my Codaq account")}`);
    return (
      <AuthScreen title="You recently deleted an account" subtitle={`An account with ${email.trim()} was deleted${until ? ` and will be permanently removed on ${until}` : " recently"}.`}>
        {error ? <Alert>{error}</Alert> : null}
        <View style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.charcoal, padding: 16 }}>
          <Text tone="white" weight="500" style={{ fontSize: 14 }}>Want your old account back?</Text>
          <Text style={{ marginTop: 4, fontSize: 14, lineHeight: 21 }}>
            Until then our support team can restore it with all its projects. Email{" "}
            <Text tone="pink" style={{ fontSize: 14 }} onPress={mail}>{SUPPORT}</Text> from this address.
          </Text>
        </View>
        <View style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: `${t.danger}66`, backgroundColor: `${t.danger}1a`, padding: 16 }}>
          <Text tone="danger" weight="500" style={{ fontSize: 14 }}>Starting a new account deletes the old one for good</Text>
          <Text tone="danger" style={{ marginTop: 4, fontSize: 14, lineHeight: 21 }}>
            As soon as you verify the new account, the old account and everything in it (projects, published apps, databases and files) are permanently deleted. Support can no longer restore it.
          </Text>
        </View>
        <SubmitButton title="Contact support to restore it" onPress={mail} />
        <Button title={busy ? "Working…" : "Delete the old account and create a new one"} variant="outline" disabled={busy} onPress={() => void signup(true)} style={{ minHeight: 48 }} />
        <Button title="Use a different email" variant="ghost" onPress={() => setClosedAccount(null)} />
      </AuthScreen>
    );
  }

  if (step === "options") {
    return (
      <AuthScreen title="Create a Codaq account" footer={loginFooter}>
        {paused}
        <AuthOptions onEmail={() => setStep("form")} />
      </AuthScreen>
    );
  }

  return (
    <AuthScreen title="Sign up with email" subtitle={freeCredit ? `Includes ${freeCredit} of AI credit. No card needed.` : "No card needed."} back={() => setStep("options")} footer={loginFooter}>
      {captcha ? <TurnstileSheet siteKey={captcha.siteKey} onToken={(tok) => (captcha.resolve(tok), setCaptcha(null))} onClose={() => (captcha.resolve(null), setCaptcha(null))} /> : null}
      {paused}
      {error ? (
        <Alert>
          <Text tone="danger" style={{ fontSize: 14, lineHeight: 20 }}>
            {error}{" "}
            {error.includes("already exists") ? (
              <Text tone="danger" style={{ fontSize: 14, textDecorationLine: "underline" }} onPress={() => router.replace({ pathname: "/sign-in", params: { email: email.trim().toLowerCase() } })}>
                Log in instead
              </Text>
            ) : null}
          </Text>
        </Alert>
      ) : null}
      <Input label="Email" value={email} onChangeText={setEmail} placeholder="you@example.com" autoFocus autoCapitalize="none" autoCorrect={false} autoComplete="email" keyboardType="email-address" textContentType="emailAddress" />
      <PasswordInput label="Password" value={password} onChangeText={setPassword} autoComplete="new-password" textContentType="newPassword" onSubmitEditing={() => valid && appCfg.features.signups && void signup()} />
      <PasswordChecklist password={password} />
      <SubmitButton title="Create account" busy={busy} disabled={!valid || !appCfg.features.signups} onPress={() => void signup()} />
      <Text tone="slate" style={{ fontSize: 12, lineHeight: 18, textAlign: "center" }}>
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
