import * as WebBrowser from "expo-web-browser";
import { useState } from "react";
import { Alert as RNAlert, ScrollView, View } from "react-native";
import { formatUsd, PLANS } from "@codaq/core";
import { Alert, Button, Card, Input, Text } from "@/components/ui";
import { accountApi } from "@/lib/api";
import { config } from "@/lib/config";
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
  const plan = PLANS[me.plan];

  const deleteAccount = async () => {
    setError(null);
    try {
      await accountApi.deleteAccount(confirmEmail.trim().toLowerCase());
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
        <Row label="Plan" value={plan.name} />
        <Row label="Balance" value={formatUsd(me.balanceMicro)} />
        {me.currentPeriodEnd ? <Row label="Renews" value={new Date(me.currentPeriodEnd).toLocaleDateString()} /> : null}
        <Text tone="muted" style={{ fontSize: 13, marginTop: 6 }}>{plan.tagline}</Text>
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
            <Input label={`Type ${me.email} to confirm`} value={confirmEmail} onChangeText={setConfirmEmail} autoCapitalize="none" keyboardType="email-address" />
            <Button title="Delete my account" variant="danger" disabled={confirmEmail.trim().toLowerCase() !== me.email.toLowerCase()} onPress={deleteAccount} />
          </>
        ) : (
          <Button title="Delete account…" variant="ghost" onPress={() => setDeleting(true)} />
        )}
      </Card>
      <Text tone="muted" style={{ fontSize: 12, textAlign: "center" }}>Codaq · {config.stage}</Text>
    </ScrollView>
  );
}
