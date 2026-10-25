import * as WebBrowser from "expo-web-browser";
import { CheckCircle2, ExternalLink } from "lucide-react-native";
import { useState } from "react";
import { Alert as RNAlert, Pressable, View } from "react-native";
import { config } from "@/lib/config";
import { userMessage } from "@/lib/errors";
import { integrationsApi, signInWithGit, type Connected, type GitHost, type ProviderId } from "@/lib/integrations";
import { radius, useTheme } from "@/lib/theme";
import { Alert, Button, PasswordInput, Text } from "./ui";

/**
 * Connect / disconnect an account (web: git-connect.tsx and the integrations ProviderCard).
 *  - GitHub / GitLab ("oauth"): sign in with the provider in a secure browser tab and choose what
 *    Codaq may use; Codaq can then push to its own branch and open pull/merge requests.
 *  - Hosting ("token"): paste a personal access token. It's sent once over HTTPS and cleared from
 *    memory; the app never stores it.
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
  compact,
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
  /** The card around it already explains the provider (Integrations page): skip the help line. */
  compact?: boolean;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signIn = async (install?: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await signInWithGit(provider as GitHost, { install });
      if (!r.unchanged || install) await onChange();
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const isGit = provider === "github" || provider === "gitlab";
  const legacy = Boolean(connected && isGit && method === "oauth" && connected.authType !== "oauth");

  if (connected) {
    return (
      <View style={{ gap: 8 }}>
      {error ? <Alert>{error}</Alert> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, borderRadius: radius.xl, borderWidth: 1, borderColor: `${t.success}4d`, backgroundColor: `${t.success}0f`, paddingHorizontal: 14, paddingVertical: 12 }}>
        <CheckCircle2 size={16} color={t.success} />
        <Text style={{ flex: 1, minWidth: 160, fontSize: 14 }}>
          Connected as <Text tone="white" weight="500" style={{ fontSize: 14 }}>{connected.account}</Text>{connected.authType === "oauth" ? null : <Text tone="slate" mono style={{ fontSize: 12 }}> {connected.tokenHint}</Text>}
        </Text>
        {provider === "github" && connected.authType === "oauth" ? (
          <Pressable accessibilityRole="button" disabled={busy} hitSlop={8} onPress={() => void signIn(true)}>
            <Text tone="pink" style={{ fontSize: 13 }}>Choose repositories</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Disconnect ${label}`}
          hitSlop={8}
          onPress={() =>
            RNAlert.alert(`Disconnect ${label}?`, isGit && connected.authType === "oauth" ? "Codaq will stop working on your repositories." : "Codaq will delete the stored token.", [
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
      {legacy ? (
        <Text tone="slate" style={{ fontSize: 12, lineHeight: 18 }}>
          This account was connected with a token, so Codaq can only import from it.{" "}
          <Text tone="pink" style={{ fontSize: 12 }} onPress={() => void signIn()}>Sign in with {label}</Text> to let Codaq push changes and open {provider === "gitlab" ? "merge" : "pull"} requests.
        </Text>
      ) : null}
      </View>
    );
  }

  // GitHub / GitLab: sign in with the provider (GitHub also asks which repositories Codaq may use).
  if (method === "oauth" && isGit)
    return (
      <View style={{ gap: 8 }}>
        {error ? <Alert>{error}</Alert> : null}
        {compact ? null : <Text tone="slate" style={{ fontSize: 13, lineHeight: 19 }}>{tokenHelp}</Text>}
        <Button title={`Connect ${label}`} busy={busy} icon={icon} onPress={() => void signIn(provider === "github")} style={{ alignSelf: "flex-start" }} />
      </View>
    );

  // A connect flow this build doesn't know: finish it on the web. It shows here on the next refresh.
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
