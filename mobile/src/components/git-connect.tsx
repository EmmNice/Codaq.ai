import * as WebBrowser from "expo-web-browser";
import { CheckCircle2, ExternalLink } from "lucide-react-native";
import { useState } from "react";
import { Alert as RNAlert, Pressable, View } from "react-native";
import { config } from "@/lib/config";
import { userMessage } from "@/lib/errors";
import { integrationsApi, type Connected, type GitHost, type ProviderId } from "@/lib/integrations";
import { radius, useTheme } from "@/lib/theme";
import { Alert, Button, PasswordInput, Text } from "./ui";

/**
 * Connect / disconnect an account with a personal access token (web: git-connect.tsx and the
 * integrations ProviderCard). The token is sent once over HTTPS and cleared from memory; the app
 * never stores it.
 */
export function TokenConnect({
  provider,
  label,
  tokenUrl,
  tokenHelp,
  connected,
  onChange,
  icon,
  readOnlyNote,
  method = "token",
}: {
  provider: GitHost | ProviderId;
  label: string;
  tokenUrl: string;
  tokenHelp: string;
  connected?: Connected;
  onChange: () => Promise<void>;
  icon?: React.ReactNode;
  readOnlyNote?: boolean;
  /** How the server says this account is connected (GET /app-config providers.*.connect). */
  method?: string;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (connected) {
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, borderRadius: radius.xl, borderWidth: 1, borderColor: `${t.success}4d`, backgroundColor: `${t.success}0f`, paddingHorizontal: 14, paddingVertical: 12 }}>
        <CheckCircle2 size={16} color={t.success} />
        <Text style={{ flex: 1, minWidth: 160, fontSize: 14 }}>
          Connected as <Text tone="white" weight="500" style={{ fontSize: 14 }}>{connected.account}</Text> <Text tone="slate" mono style={{ fontSize: 12 }}>{connected.tokenHint}</Text>
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Disconnect ${label}`}
          hitSlop={8}
          onPress={() =>
            RNAlert.alert(`Disconnect ${label}?`, "Codaq will delete the stored token.", [
              { text: "Cancel", style: "cancel" },
              {
                text: "Disconnect",
                style: "destructive",
                onPress: () => void integrationsApi.disconnect(provider).then(onChange, (e: unknown) => RNAlert.alert("Couldn't disconnect", userMessage(e))),
              },
            ])
          }
        >
          <Text tone="slate" style={{ fontSize: 13 }}>Disconnect</Text>
        </Pressable>
      </View>
    );
  }

  // A connect flow this build doesn't know yet (e.g. "oauth" sign-in): finish it on the web, where
  // it's already live. The connection then shows here on the next refresh.
  if (method !== "token")
    return <Button title={`Connect ${label}`} variant="outline" icon={icon ?? <ExternalLink size={14} color={t.white} />} onPress={() => void WebBrowser.openBrowserAsync(`${config.siteUrl}/integrations`).then(onChange)} style={{ alignSelf: "flex-start" }} />;

  if (!open) return <Button title={`Connect ${label}`} variant="outline" icon={icon} onPress={() => setOpen(true)} style={{ alignSelf: "flex-start" }} />;

  const submit = async () => {
    const value = token.trim();
    if (value.length < 10) return setError("That token looks too short. Paste the whole token.");
    setBusy(true);
    setError(null);
    try {
      await integrationsApi.connect(provider, value);
      setToken("");
      setOpen(false);
      await onChange();
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: 12, borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.obsidian, padding: 14 }}>
      {error ? <Alert>{error}</Alert> : null}
      <PasswordInput label={`${label} access token`} value={token} onChangeText={setToken} autoComplete="off" textContentType="none" importantForAutofill="no" onSubmitEditing={() => void submit()} />
      <Text tone="slate" style={{ fontSize: 12, lineHeight: 18 }}>
        {tokenHelp}
        {readOnlyNote ? "\nThe token is encrypted and never shown again. Codaq only reads repositories; it never writes to them." : "\nThe token is encrypted and never shown again."}
      </Text>
      <Pressable accessibilityRole="link" onPress={() => void WebBrowser.openBrowserAsync(tokenUrl)} style={{ flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start" }}>
        <Text tone="pink" style={{ fontSize: 13 }}>Create a token</Text>
        <ExternalLink size={12} color={t.pink} />
      </Pressable>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button title="Connect" busy={busy} disabled={!token.trim()} onPress={() => void submit()} />
        <Button title="Cancel" variant="ghost" onPress={() => (setOpen(false), setToken(""), setError(null))} />
      </View>
    </View>
  );
}
