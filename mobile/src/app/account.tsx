import * as WebBrowser from "expo-web-browser";
import { useEffect, useState } from "react";
import { Alert as RNAlert, ScrollView, Switch, View } from "react-native";
import { formatUsd, PLANS } from "@codaq/core";
import { Alert, Button, Card, Input, Text } from "@/components/ui";
import { accountApi } from "@/lib/api";
import { config } from "@/lib/config";
import { openLegal, type LegalSlug } from "@/lib/legal";
import { useMe, useSession } from "@/lib/session";
import { useTheme } from "@/lib/theme";

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 6 }}>
      <Text tone="muted">{label}</Text>
      <Text style={{ fontWeight: "600" }}>{value}</Text>
    </View>
  );
}

export default function Account() {
  const t = useTheme();
  const me = useMe();
  const { signOut } = useSession();
  const [deleting, setDeleting] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [renewal, setRenewal] = useState<{ planName: string; renewsOn: string } | null>(null);
  const [cancelRenewal, setCancelRenewal] = useState(false);
  // A plan id this build doesn't know (added on the server later) must not crash the screen.
  const plan = (PLANS as Record<string, (typeof PLANS)[keyof typeof PLANS] | undefined>)[me.plan];

  // Closing an account doesn't cancel a renewing plan by itself (server rule), so say so.
  useEffect(() => {
    if (!deleting) return;
    accountApi
      .billing()
      .then(({ subscription: s }) => {
        if (s && (s.status === "active" || s.status === "past_due") && !s.cancelAtPeriodEnd) {
          setRenewal({ planName: s.planName, renewsOn: new Date(s.currentPeriodEnd).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }) });
        }
      })
      .catch(() => undefined);
  }, [deleting]);

  const deleteAccount = async () => {
    setError(null);
    try {
      await accountApi.deleteAccount(confirmEmail.trim().toLowerCase(), cancelRenewal);
      await signOut();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={{ padding: 16, gap: 16 }}>
      <Card>
        <Text style={{ fontWeight: "600", fontSize: 17 }}>{me.name || me.email}</Text>
        {me.name ? <Text tone="muted">{me.email}</Text> : null}
      </Card>
      <Card>
        <Row label="Plan" value={plan?.name ?? me.plan} />
        <Row label="Balance" value={formatUsd(me.balanceMicro)} />
        {me.currentPeriodEnd ? <Row label="Renews" value={new Date(me.currentPeriodEnd).toLocaleDateString()} /> : null}
        {plan ? <Text tone="muted" style={{ fontSize: 13, marginTop: 6 }}>{plan.tagline}</Text> : null}
        {/* Plans are sold on the web (Stripe). A link to it is a store-policy decision: see
            config.purchaseLinks. Without it the app only shows the plan, with no call to action. */}
        {config.purchaseLinks ? (
          <Button title={me.plan === "FREE" ? "See plans" : "Manage plan"} variant="outline" style={{ marginTop: 12 }} onPress={() => void WebBrowser.openBrowserAsync(`${config.siteUrl}/billing`)} />
        ) : null}
      </Card>
      <Button
        title="Sign out"
        variant="outline"
        onPress={() =>
          RNAlert.alert("Sign out?", undefined, [
            { text: "Cancel", style: "cancel" },
            { text: "Sign out", style: "destructive", onPress: () => void signOut() },
          ])
        }
      />
      <Card style={{ borderColor: `${t.danger}66`, gap: 10 }}>
        <Text style={{ fontWeight: "600" }}>Delete account</Text>
        <Text tone="muted" style={{ fontSize: 13 }}>
          Your account is closed now and permanently deleted after a short grace period, along with your projects and published apps.
        </Text>
        {deleting ? (
          <>
            {error ? <Alert>{error}</Alert> : null}
            {renewal ? (
              <View testID="renewal-warning" style={{ gap: 10 }}>
                <Alert kind="info">
                  Your {renewal.planName} plan renews on {renewal.renewsOn}. Closing your account doesn&apos;t cancel it: you&apos;re still charged unless you cancel the renewal.
                </Alert>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <Switch value={cancelRenewal} onValueChange={setCancelRenewal} trackColor={{ true: t.pink }} accessibilityLabel="Cancel my plan's renewal too" />
                  <Text style={{ flex: 1 }}>Cancel my plan&apos;s renewal too</Text>
                </View>
              </View>
            ) : null}
            <Input label={`Type ${me.email} to confirm`} value={confirmEmail} onChangeText={setConfirmEmail} autoCapitalize="none" keyboardType="email-address" />
            <Button title="Delete my account" variant="danger" disabled={confirmEmail.trim().toLowerCase() !== me.email.toLowerCase()} onPress={deleteAccount} />
          </>
        ) : (
          <Button title="Delete account…" variant="ghost" onPress={() => setDeleting(true)} />
        )}
      </Card>
      <Card style={{ gap: 4 }}>
        <Text style={{ fontWeight: "600", marginBottom: 4 }}>Legal</Text>
        {([
          ["terms", "Terms of Service"],
          ["privacy", "Privacy Policy"],
          ["ai", "AI Usage and Disclaimer"],
          ["acceptable-use", "Acceptable Use Policy"],
          ["billing", "Billing and Refund Policy"],
        ] as [LegalSlug, string][]).map(([slug, title]) => (
          <Text key={slug} tone="pink" accessibilityRole="link" style={{ paddingVertical: 6 }} onPress={() => void openLegal(slug)}>
            {title}
          </Text>
        ))}
      </Card>
      <Text tone="muted" style={{ fontSize: 12, textAlign: "center" }}>Codaq · {config.stage}</Text>
    </ScrollView>
  );
}
