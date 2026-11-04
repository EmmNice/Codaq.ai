import { router } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { GitHostIcon } from "@/components/git-icons";
import { TokenConnect } from "@/components/git-connect";
import { Badge, Page, SectionLabel } from "@/components/page";
import { Alert, Button, Card, Spinner, Text } from "@/components/ui";
import { userMessage } from "@/lib/errors";
import { useAppConfig } from "@/lib/app-config";
import { integrationsApi, type Connected, type GitHost, type ProviderId } from "@/lib/integrations";
import { useTheme } from "@/lib/theme";

/** Port of apps/web/src/app/(app)/integrations/page.tsx. Providers come from GET /app-config. */
export default function Integrations() {
  const t = useTheme();
  const { providers } = useAppConfig();
  const GIT_INFO = providers.git;
  const PROVIDER_INFO = providers.hosting;
  const [connected, setConnected] = useState<Connected[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setConnected((await integrationsApi.list()).connected);
      setError(null);
    } catch (e) {
      setError(userMessage(e));
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is only set after the request resolves
    void load();
  }, [load]);

  return (
    <Page title="Integrations" subtitle="Connect your Git and hosting accounts. Tokens are encrypted and never shown again after you save them." onRefresh={load}>
      {error ? (
        <View style={{ gap: 12 }}>
          <Alert>{error}</Alert>
          <Button title="Try again" variant="outline" onPress={() => void load()} style={{ alignSelf: "flex-start" }} />
        </View>
      ) : null}
      {!connected ? (
        !error ? (
          <View style={{ paddingVertical: 48, alignItems: "center" }}>
            <Spinner />
          </View>
        ) : null
      ) : (
        <>
          <View>
            <SectionLabel>Git providers</SectionLabel>
            <Text tone="slate" style={{ marginTop: 4, fontSize: 14 }}>
              Import repositories into Codaq.{" "}
              <Text tone="pink" accessibilityRole="link" onPress={() => router.push("/import")} style={{ fontSize: 14 }}>Go to Import →</Text>
            </Text>
          </View>
          {(Object.keys(GIT_INFO) as GitHost[]).filter((id) => GIT_INFO[id]).map((id) => (
            <Card key={id} style={{ padding: 20, gap: 12 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <GitHostIcon host={id} size={20} color={t.white} />
                <Text tone="white" weight="500" style={{ fontSize: 18 }}>{GIT_INFO[id].label}</Text>
              </View>
              <Text tone="slate" style={{ fontSize: 14, lineHeight: 20 }}>{GIT_INFO[id].summary}</Text>
              <TokenConnect provider={id} compact readOnlyNote method={GIT_INFO[id].connect} label={GIT_INFO[id].label} tokenUrl={GIT_INFO[id].tokenUrl} tokenHelp={GIT_INFO[id].tokenHelp} connected={connected.find((c) => c.provider === id)} onChange={load} icon={<GitHostIcon host={id} color={t.white} />} />
            </Card>
          ))}

          <View>
            <SectionLabel style={{ marginTop: 20 }}>Hosting</SectionLabel>
            <Text tone="slate" style={{ marginTop: 4, fontSize: 14 }}>Codaq deploys your projects to these accounts, including their environment variables.</Text>
          </View>
          {(Object.keys(PROVIDER_INFO) as ProviderId[]).filter((id) => PROVIDER_INFO[id]).map((id) => {
            const c = connected.find((x) => x.provider === id);
            return (
              <Card key={id} style={{ padding: 20, gap: 12 }}>
                <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
                  <View style={{ flex: 1 }}>
                    <Text tone="white" weight="500" style={{ fontSize: 18 }}>{PROVIDER_INFO[id].label}</Text>
                    <Text tone="slate" style={{ marginTop: 4, fontSize: 14, lineHeight: 20 }}>{PROVIDER_INFO[id].summary}</Text>
                  </View>
                  {c ? <Badge label="Connected" color={t.success} bg={`${t.success}1f`} /> : null}
                </View>
                <TokenConnect provider={id} method={PROVIDER_INFO[id].connect} label={PROVIDER_INFO[id].label} tokenUrl={PROVIDER_INFO[id].tokenUrl} tokenHelp={PROVIDER_INFO[id].tokenHelp} connected={c} onChange={load} />
              </Card>
            );
          })}
          <Pressable accessibilityRole="link" onPress={() => router.push("/deployments")} style={{ alignSelf: "flex-start", paddingVertical: 4 }}>
            <Text tone="pink" style={{ fontSize: 14 }}>See where your apps are live →</Text>
          </Pressable>
        </>
      )}
    </Page>
  );
}
