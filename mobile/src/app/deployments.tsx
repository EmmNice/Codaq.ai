import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { AlertTriangle, CheckCircle2, ExternalLink, Globe, Rocket } from "lucide-react-native";
import { Pressable, Share, View } from "react-native";
import { Badge, Page, SectionLabel } from "@/components/page";
import { Card, Text } from "@/components/ui";
import type { Project } from "@/lib/api";
import { useSession } from "@/lib/session";
import { radius, useTheme } from "@/lib/theme";
import { timeAgo } from "@/lib/time";

/** Port of apps/web/src/app/(app)/deployments/page.tsx. */
const PROVIDER: Record<string, string> = { vercel: "Vercel", netlify: "Netlify", railway: "Railway" };
const isLive = (p: Project) => Boolean(p.publishedUrl || Object.keys(p.deployments ?? {}).length);
const open = (id: string) => router.push({ pathname: "/project/[id]", params: { id } });

function Status({ p }: { p: Project }) {
  const t = useTheme();
  const behind = p.publishedUrl && p.publishedVersion !== undefined ? p.version - p.publishedVersion : 0;
  if (!isLive(p)) return <Badge label="Not live" color={t.slate2} bg={t.fill} />;
  if (behind > 0) return <Badge label={`${behind} unpublished change${behind > 1 ? "s" : ""}`} color={t.warning} bg={`${t.warning}26`} icon={<AlertTriangle size={12} color={t.warning} />} />;
  return <Badge label="Live" color={t.success} bg={`${t.success}26`} icon={<CheckCircle2 size={12} color={t.success} />} />;
}

function Target({ label, url, when, note }: { label: string; url?: string; when?: string; note?: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4 }}>
      <Text tone="slate" style={{ width: 104, fontSize: 12 }}>{label}</Text>
      {url ? (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`Open ${url}`}
          accessibilityHint="Long press to share"
          onPress={() => void WebBrowser.openBrowserAsync(url)}
          onLongPress={() => void Share.share({ message: url, url })}
          style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 }}
        >
          <Text mono numberOfLines={1} style={{ fontSize: 12, flexShrink: 1 }}>{url.replace(/^https?:\/\//, "")}</Text>
          <ExternalLink size={12} color={t.slate2} />
        </Pressable>
      ) : (
        <Text tone="slate" style={{ fontSize: 12 }}>no URL</Text>
      )}
      {note ? <Text tone="warning" style={{ fontSize: 12 }}>{note}</Text> : null}
      {when ? <Text tone="slate" style={{ marginLeft: "auto", fontSize: 12 }}>{timeAgo(when)}</Text> : null}
    </View>
  );
}

export default function Deployments() {
  const t = useTheme();
  const { projects, refreshProjects } = useSession();
  const live = projects.filter(isLive);
  const notLive = projects.filter((p) => !isLive(p) && p.fileCount > 0);

  return (
    <Page title="Deployments" subtitle="Where your apps are live, and what still needs publishing. Ask Codaq in any project to get it production-ready for the cloud you choose." onRefresh={refreshProjects}>
      {live.length === 0 ? (
        <View style={{ alignItems: "center", gap: 12, borderRadius: radius["2xl"], borderWidth: 1, borderStyle: "dashed", borderColor: t.line, padding: 32 }}>
          <Rocket size={28} color={t.pink} />
          <Text tone="slate" style={{ textAlign: "center", fontSize: 14, lineHeight: 20 }}>Nothing is live yet. Open a project and tap Publish, or deploy it to your own Vercel, Netlify or Railway account.</Text>
        </View>
      ) : (
        live.map((p) => (
          <Card key={p.projectId} style={{ gap: 12 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
              <Pressable accessibilityRole="button" accessibilityLabel={`Open ${p.name}`} onPress={() => open(p.projectId)} style={{ flex: 1, minWidth: 120 }}>
                <Text tone="white" weight="500" numberOfLines={1} style={{ fontSize: 16 }}>{p.name}</Text>
              </Pressable>
              <Status p={p} />
            </View>
            <View style={{ gap: 8 }}>
              {p.publishedUrl ? <Target label="Codaq hosting" url={p.publishedUrl} when={p.publishedAt ?? p.updatedAt} /> : null}
              {Object.entries(p.deployments ?? {}).map(([k, d]) => (
                <Target key={k} label={PROVIDER[k] ?? k} url={d.url} when={d.deployedAt} note={d.mode === "setup-only" ? "set up — connect your repo to finish" : undefined} />
              ))}
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Globe size={14} color={t.slate} />
                <Text tone="slate" style={{ fontSize: 12 }}>No custom domain</Text>
              </View>
            </View>
          </Card>
        ))
      )}

      {notLive.length > 0 ? (
        <View>
          <SectionLabel style={{ marginTop: 20, marginBottom: 12 }}>Not live yet</SectionLabel>
          <View style={{ overflow: "hidden", borderRadius: radius["2xl"], borderWidth: 1, borderColor: t.lineSoft }}>
            {notLive.map((p, i) => (
              <Pressable
                key={p.projectId}
                accessibilityRole="button"
                onPress={() => open(p.projectId)}
                style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? t.charcoal2 : t.charcoal, borderTopWidth: i ? 1 : 0, borderTopColor: t.lineSoft })}
              >
                <Text tone="white" numberOfLines={1} style={{ flex: 1, fontSize: 14 }}>{p.name}</Text>
                <Text tone="slate" style={{ fontSize: 12 }}>edited {timeAgo(p.updatedAt)}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
    </Page>
  );
}
