import * as Clipboard from "expo-clipboard";
import * as WebBrowser from "expo-web-browser";
import { Activity, Cloud, Copy, Globe, KeyRound, Lock, Trash2, X } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert as RNAlert, Modal, Pressable, ScrollView, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isUserKeyName, SERVICE_KEY_PRESETS, type ServiceKeyPreset } from "@codaq/core";
import { Button, Text } from "@/components/ui";
import { api } from "@/lib/api";
import { userMessage } from "@/lib/errors";
import { radius, useTheme } from "@/lib/theme";

type Tab = "keys" | "monitoring" | "domains";
const TABS: { id: Tab; label: string; Icon: typeof KeyRound }[] = [
  { id: "keys", label: "Keys & tokens", Icon: KeyRound },
  { id: "monitoring", label: "Monitoring", Icon: Activity },
  { id: "domains", label: "Domains", Icon: Globe },
];

/** Mobile Codaq Cloud: keys & tokens for the agent, visitors/errors of the live app, custom domain. */
export function CloudSheet({ projectId, published, owner, open, onClose }: { projectId: string; published: boolean; owner: boolean; open: boolean; onClose: () => void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<Tab>("keys");
  return (
    <Modal visible={open} animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      <View style={{ flex: 1, backgroundColor: t.charcoal, paddingTop: 12, paddingBottom: insets.bottom + 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingBottom: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Cloud size={18} color={t.pink} />
            <Text tone="white" weight="600" style={{ fontSize: 17 }}>Codaq Cloud</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={8}>
            <X size={20} color={t.slate2} />
          </Pressable>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, borderBottomWidth: 1, borderBottomColor: t.lineSoft }} contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 8, gap: 6 }}>
          {TABS.map(({ id, label, Icon }) => (
            <Pressable
              key={id}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === id }}
              onPress={() => setTab(id)}
              style={{ flexDirection: "row", alignItems: "center", gap: 6, borderRadius: radius.full, paddingHorizontal: 12, paddingVertical: 7, backgroundColor: tab === id ? t.pinkTint : t.fill }}
            >
              <Icon size={14} color={tab === id ? t.pink : t.slate2} />
              <Text tone={tab === id ? "white" : "slate2"} style={{ fontSize: 13 }}>{label}</Text>
            </Pressable>
          ))}
        </ScrollView>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 14 }}>
          {tab === "keys" ? <Keys projectId={projectId} /> : tab === "monitoring" ? <Monitoring projectId={projectId} published={published} /> : <Domains projectId={projectId} published={published} owner={owner} />}
        </ScrollView>
      </View>
    </Modal>
  );
}

interface EnvVar {
  key: string;
  set: boolean;
  required: boolean;
  managed?: boolean;
  preview?: string;
}
const OTHER: ServiceKeyPreset = { id: "other", label: "Other", vars: [], link: "", help: "Any other API key or token. Use the name the service's docs use, in CAPITALS_WITH_UNDERSCORES." };

function Field({ value, onChangeText, placeholder, secure, mono = true }: { value: string; onChangeText: (v: string) => void; placeholder: string; secure?: boolean; mono?: boolean }) {
  const t = useTheme();
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={t.slate}
      secureTextEntry={secure}
      autoCapitalize="none"
      autoCorrect={false}
      style={{ borderWidth: 1, borderColor: t.line, borderRadius: radius.lg, paddingHorizontal: 12, paddingVertical: 10, color: t.white, backgroundColor: t.obsidian, fontFamily: mono ? "monospace" : undefined, fontSize: 13 }}
    />
  );
}

function Keys({ projectId }: { projectId: string }) {
  const t = useTheme();
  const [vars, setVars] = useState<EnvVar[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preset, setPreset] = useState<ServiceKeyPreset | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<{ vars: EnvVar[] }>(`/projects/${projectId}/env`).then((r) => setVars(r.vars), (e) => setError(userMessage(e))), [projectId]);
  useEffect(() => {
    void load();
  }, [load]);
  const fields = preset?.id === "other" ? [{ key: name.trim().toUpperCase(), label: "Value", placeholder: "Paste the key or token" }] : (preset?.vars ?? []);
  const ready = Boolean(preset) && (preset?.id !== "other" || isUserKeyName(name.trim().toUpperCase())) && fields.every((f) => (values[f.key] ?? "").trim());
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/projects/${projectId}/env`, { method: "PUT", body: { vars: Object.fromEntries(fields.map((f) => [f.key, values[f.key]!.trim()])) } });
      setPreset(null);
      setValues({});
      await load();
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = (key: string) =>
    RNAlert.alert(`Remove ${key}?`, "Codaq and your deploys will no longer be able to use it.", [
      { text: "Cancel", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: () => void api(`/projects/${projectId}/env`, { method: "PUT", body: { vars: { [key]: null } } }).then(load, (e) => setError(userMessage(e))) },
    ]);
  if (!vars && !error) return <ActivityIndicator color={t.pink} />;
  const mine = (vars ?? []).filter((v) => v.set && !v.managed);
  return (
    <View style={{ gap: 14 }}>
      <Text tone="slate2" style={{ fontSize: 14, lineHeight: 20 }}>Give Codaq access to your own cloud or database. Paste a token (for example your Railway token or a database URL), then ask Codaq to use it.</Text>
      {error ? <Text tone="danger" style={{ fontSize: 13 }}>{error}</Text> : null}
      <Text tone="slate" weight="500" style={{ fontSize: 12 }}>SAVED FOR THIS PROJECT</Text>
      {mine.length === 0 ? <Text tone="slate" style={{ fontSize: 13 }}>No keys yet.</Text> : null}
      {mine.map((v) => (
        <View key={v.key} style={{ flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderColor: t.lineSoft, borderRadius: radius.xl, padding: 12, backgroundColor: t.obsidian }}>
          <KeyRound size={16} color={t.pink} />
          <View style={{ flex: 1 }}>
            <Text mono tone="white" style={{ fontSize: 12 }}>{v.key}</Text>
            <Text mono tone="slate" style={{ fontSize: 11 }}>{v.preview ?? ""}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${v.key}`} onPress={() => remove(v.key)} hitSlop={8}>
            <Trash2 size={16} color={t.slate2} />
          </Pressable>
        </View>
      ))}
      <Text tone="slate" weight="500" style={{ fontSize: 12 }}>ADD A KEY</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {[...SERVICE_KEY_PRESETS, OTHER].map((p) => (
          <Pressable key={p.id} onPress={() => { setPreset(p); setValues({}); setName(""); }} style={{ borderRadius: radius.full, borderWidth: 1, borderColor: preset?.id === p.id ? t.pink : t.line, backgroundColor: preset?.id === p.id ? t.pinkTint : "transparent", paddingHorizontal: 12, paddingVertical: 6 }}>
            <Text tone={preset?.id === p.id ? "white" : "slate2"} style={{ fontSize: 13 }}>{p.label}</Text>
          </Pressable>
        ))}
      </View>
      {preset ? (
        <View style={{ gap: 10, borderWidth: 1, borderColor: t.lineSoft, borderRadius: radius.xl, padding: 14, backgroundColor: t.obsidian }}>
          <Text tone="slate" style={{ fontSize: 12, lineHeight: 17 }}>{preset.help}</Text>
          {preset.link ? (
            <Pressable accessibilityRole="link" onPress={() => void WebBrowser.openBrowserAsync(preset.link)}>
              <Text tone="pink" style={{ fontSize: 13 }}>{`Get a ${preset.label} key`}</Text>
            </Pressable>
          ) : null}
          {preset.id === "other" ? <Field value={name} onChangeText={(v) => setName(v.toUpperCase().replace(/[^A-Z0-9_]/g, "_"))} placeholder="STRIPE_SECRET_KEY" /> : null}
          {fields.map((f) => (
            <View key={f.key || "value"} style={{ gap: 4 }}>
              <Text tone="slate2" style={{ fontSize: 12 }}>{f.label}</Text>
              <Field secure value={values[f.key] ?? ""} onChangeText={(v) => setValues((s) => ({ ...s, [f.key]: v }))} placeholder={f.placeholder} />
            </View>
          ))}
          <Button title="Save securely" icon={<Lock size={14} color="#fff" />} busy={busy} disabled={!ready} onPress={() => void save()} />
        </View>
      ) : null}
      <Text tone="slate" style={{ fontSize: 11, lineHeight: 16 }}>Keys are encrypted and never shown again. Codaq uses them only inside its secure workspace for this project, hides them from every log and message, and is told to ask you before anything destructive.</Text>
    </View>
  );
}

interface Analytics {
  days: { day: string; views: number; errors: number }[];
  totals: { views7: number; views30: number; errors7: number };
  recentErrors: { at: string; message: string; count: number }[];
}

function Monitoring({ projectId, published }: { projectId: string; published: boolean }) {
  const t = useTheme();
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (published) api<Analytics>(`/projects/${projectId}/analytics`).then(setData, (e) => setError(userMessage(e)));
  }, [projectId, published]);
  if (!published) return <Text tone="slate" style={{ fontSize: 14 }}>Publish the app to see its visitors and errors here.</Text>;
  if (error) return <Text tone="danger" style={{ fontSize: 13 }}>{error}</Text>;
  if (!data) return <ActivityIndicator color={t.pink} />;
  const max = Math.max(1, ...data.days.map((d) => d.views));
  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", gap: 8 }}>
        {[
          ["Visits · 7d", data.totals.views7],
          ["Visits · 30d", data.totals.views30],
          ["Errors · 7d", data.totals.errors7],
        ].map(([k, v]) => (
          <View key={String(k)} style={{ flex: 1, borderWidth: 1, borderColor: t.lineSoft, borderRadius: radius.xl, padding: 10, backgroundColor: t.obsidian }}>
            <Text tone="slate" style={{ fontSize: 11 }}>{String(k)}</Text>
            <Text mono tone={k === "Errors · 7d" && Number(v) > 0 ? "warning" : "white"} style={{ fontSize: 18 }}>{Number(v).toLocaleString()}</Text>
          </View>
        ))}
      </View>
      <View accessibilityLabel="Visits per day, last 30 days" style={{ flexDirection: "row", alignItems: "flex-end", height: 80, gap: 2, borderWidth: 1, borderColor: t.lineSoft, borderRadius: radius.xl, padding: 10, backgroundColor: t.obsidian }}>
        {data.days.map((d) => (
          <View key={d.day} style={{ flex: 1, height: `${Math.max(3, (d.views / max) * 100)}%`, backgroundColor: t.pink, opacity: d.views ? 0.85 : 0.2, borderTopLeftRadius: 2, borderTopRightRadius: 2 }} />
        ))}
      </View>
      {data.recentErrors.map((e) => (
        <View key={e.message} style={{ borderWidth: 1, borderColor: t.warning, borderRadius: radius.lg, padding: 10 }}>
          <Text tone="white" style={{ fontSize: 13 }}>{e.message}</Text>
          <Text tone="slate" style={{ fontSize: 11 }}>{`${e.count}× · last ${new Date(e.at).toLocaleString()}`}</Text>
        </View>
      ))}
      <Text tone="slate" style={{ fontSize: 11 }}>Counted anonymously in visitors&apos; browsers: no cookies, no personal data.</Text>
    </View>
  );
}

interface DomainState {
  domain: string;
  status: "dns_needed" | "certificate_pending" | "active" | "failed" | "removing";
  message: string;
  dns: { type: string; name: string; value: string };
  apex: boolean;
}
const STATUS: Record<DomainState["status"], string> = { active: "Live", dns_needed: "Waiting for DNS", certificate_pending: "Issuing SSL", failed: "Failed", removing: "Removing" };

function Domains({ projectId, published, owner }: { projectId: string; published: boolean; owner: boolean }) {
  const t = useTheme();
  const [info, setInfo] = useState<{ available: boolean; planOk: boolean; domain: DomainState | null } | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<NonNullable<typeof info>>(`/projects/${projectId}/domain`).then(setInfo, (e) => setError(userMessage(e))), [projectId]);
  useEffect(() => {
    void load();
  }, [load]);
  const act = async (body: Record<string, string>) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ domain: DomainState | null }>(`/projects/${projectId}/domain`, { method: "POST", body });
      setInfo((i) => (i ? { ...i, domain: r.domain } : i));
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (!info && !error) return <ActivityIndicator color={t.pink} />;
  const d = info?.domain;
  return (
    <View style={{ gap: 14 }}>
      <Text tone="slate2" style={{ fontSize: 14, lineHeight: 20 }}>Put your app on your own address, like app.yourbusiness.com, with a free SSL certificate.</Text>
      {error ? <Text tone="danger" style={{ fontSize: 13 }}>{error}</Text> : null}
      {d ? (
        <View style={{ gap: 10, borderWidth: 1, borderColor: d.status === "active" ? t.success : t.lineSoft, borderRadius: radius.xl, padding: 14, backgroundColor: t.obsidian }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <Text mono tone="white" style={{ fontSize: 13, flexShrink: 1 }}>{d.domain}</Text>
            <Text tone={d.status === "active" ? "success" : d.status === "failed" ? "danger" : "warning"} style={{ fontSize: 12 }}>{STATUS[d.status]}</Text>
          </View>
          <Text tone="slate2" style={{ fontSize: 13, lineHeight: 18 }}>{d.message}</Text>
          {d.status !== "active" && d.status !== "removing"
            ? [
                ["Type", d.dns.type],
                ["Name", d.dns.name],
                ["Value", d.dns.value],
              ].map(([k, v]) => (
                <Pressable key={k} onPress={() => void Clipboard.setStringAsync(v!)} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <Text tone="slate" style={{ fontSize: 12 }}>{k}</Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 }}>
                    <Text mono tone="white" numberOfLines={1} style={{ fontSize: 12, flexShrink: 1 }}>{v}</Text>
                    <Copy size={12} color={t.slate2} />
                  </View>
                </Pressable>
              ))
            : null}
          {d.apex && d.status !== "active" ? <Text tone="warning" style={{ fontSize: 12 }}>{`Root domains often can't use a CNAME: use www.${d.domain}, or a DNS provider with ALIAS records.`}</Text> : null}
          <View style={{ flexDirection: "row", gap: 8 }}>
            {d.status === "active" ? <Button title="Open" variant="outline" style={{ flex: 1 }} onPress={() => void WebBrowser.openBrowserAsync(`https://${d.domain}`)} /> : <Button title="Check now" variant="outline" style={{ flex: 1 }} onPress={() => void load()} />}
            {owner && d.status !== "removing" ? <Button title="Disconnect" variant="outline" busy={busy} onPress={() => void act({ action: "remove" })} /> : null}
          </View>
        </View>
      ) : !published ? (
        <Text tone="slate" style={{ fontSize: 14 }}>Publish the app first, then connect your domain.</Text>
      ) : info && !info.planOk ? (
        <Text tone="slate" style={{ fontSize: 14 }}>Custom domains are included in paid plans.</Text>
      ) : owner ? (
        <View style={{ gap: 8 }}>
          <Field value={input} onChangeText={setInput} placeholder="app.yourbusiness.com" />
          <Button title="Connect domain" busy={busy} disabled={!input.trim() || !info?.available} onPress={() => void act({ action: "connect", domain: input.trim() })} />
        </View>
      ) : (
        <Text tone="slate" style={{ fontSize: 14 }}>Only the project owner can connect a domain.</Text>
      )}
    </View>
  );
}
