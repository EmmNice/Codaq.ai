import * as WebBrowser from "expo-web-browser";
import { Check } from "lucide-react-native";
import { View } from "react-native";
import { formatUsd, type PlanId } from "@codaq/core";
import { useAppConfig } from "@/lib/app-config";
import { Badge, Page } from "@/components/page";
import { Button, Card, Text } from "@/components/ui";
import { config } from "@/lib/config";
import { useDeviceLayout } from "@/lib/device";
import { useMe } from "@/lib/session";
import { radius, useTheme } from "@/lib/theme";

/**
 * Plans (web: billing page plan cards). The catalog (names, features, prices, order) comes from
 * GET /app-config, so plan changes show up without an app release. Everyone sees what each plan includes and which one they
 * are on. Prices and "Choose" buttons appear only in builds with EXPO_PUBLIC_PURCHASE_LINKS=1:
 * App Store 3.1.1/3.1.3 and Google Play's Payments policy don't allow buying digital plans
 * outside the store's own billing, or pointing people to it, except where the storefront
 * permits (see config.ts / mobile/README.md).
 */
export default function Plans() {
  const t = useTheme();
  const me = useMe();
  const d = useDeviceLayout();
  const cfg = useAppConfig();
  // Pay as you go isn't a plan you pick: it shows only when it's yours.
  const ids = cfg.planOrder.filter((id): id is PlanId => Boolean(cfg.plans[id]) && (id !== "PAYG" || me.plan === "PAYG"));
  const columns = d.width >= 1000 ? 3 : d.large ? 2 : 1;

  return (
    <Page title="Plans" subtitle={`You're on the ${cfg.plans[me.plan]?.name ?? me.plan} plan with ${formatUsd(me.balanceMicro)} credit left.`}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
        {ids.map((id) => {
          const p = cfg.plans[id];
          const current = id === me.plan;
          return (
            <Card
              key={id}
              style={{
                width: columns === 1 ? "100%" : `${100 / columns - 3}%`,
                flexGrow: 1,
                padding: 20,
                gap: 12,
                borderColor: current ? `${t.pink}99` : p.highlighted ? `${t.pink}4d` : t.line,
                borderWidth: current ? 2 : 1,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <Text tone="white" weight="600" style={{ fontSize: 18 }}>{p.name}</Text>
                {current ? <Badge label="Current plan" color={t.pink} bg={t.pinkTint} /> : p.highlighted ? <Badge label="Popular" color={t.slate2} bg={t.fill} /> : null}
              </View>
              <Text tone="slate" style={{ fontSize: 14 }}>{p.tagline}</Text>
              {config.purchaseLinks && p.recurring ? (
                <Text tone="white" weight="600" style={{ fontSize: 28 }}>
                  {formatUsd(p.priceMicro, { precision: 0 })}
                  <Text tone="slate" style={{ fontSize: 14 }}> /month</Text>
                </Text>
              ) : null}
              <View style={{ gap: 8 }}>
                {p.features.map((f) => (
                  <View key={f} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                    <Check size={16} color={t.pink} style={{ marginTop: 2 }} />
                    <Text style={{ flex: 1, fontSize: 14, lineHeight: 20 }}>{f}</Text>
                  </View>
                ))}
              </View>
              {config.purchaseLinks && !current && p.recurring ? (
                <Button title={`Choose ${p.name}`} variant={p.highlighted ? "primary" : "outline"} onPress={() => void WebBrowser.openBrowserAsync(`${config.siteUrl}/billing`)} style={{ marginTop: 4 }} />
              ) : null}
            </Card>
          );
        })}
      </View>
      {!config.purchaseLinks ? (
        <View style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft, padding: 14 }}>
          <Text tone="slate" style={{ fontSize: 13, lineHeight: 19 }}>Plan changes aren&apos;t available in the app. Your plan, credit and workspaces are the same everywhere you sign in.</Text>
        </View>
      ) : null}
    </Page>
  );
}
