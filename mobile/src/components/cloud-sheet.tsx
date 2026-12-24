import * as Clipboard from "expo-clipboard";
import * as WebBrowser from "expo-web-browser";
import { Activity, Check, Cloud, Copy, Database, ExternalLink, Globe, KeyRound, Lock, Rocket, ScrollText, Share2, Trash2, X } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, Share, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isUserKeyName, SERVICE_KEY_PRESETS, type ServiceKeyPreset } from "@codaq/core";
import { Button, Text } from "@/components/ui";
import { api } from "@/lib/api";
import { userMessage } from "@/lib/errors";
import { radius, useTheme } from "@/lib/theme";
import { DialogHost, showDialog } from "./dialog";

type Tab = "publish" | "keys" | "monitoring" | "domains" | "database" | "rules";
const TABS: { id: Tab; label: string; Icon: typeof KeyRound }[] = [
  { id: "publish", label: "Publishing", Icon: Rocket },
  { id: "keys", label: "Keys & tokens", Icon: KeyRound },
  { id: "monitoring", label: "Monitoring", Icon: Activity },
  { id: "domains", label: "Domains", Icon: Globe },
  { id: "database", label: "Database", Icon: Database },
  { id: "rules", label: "Rules", Icon: ScrollText },
];

/** Mobile Codaq Cloud: keys & tokens, visitors/errors of the live app, custom domain, database and project rules (same as the web). */
export function CloudSheet({
  projectId,
  published,
  owner,
  canKeys = true,
  rules,
  open,
  onClose,
  onAsk,
  onRulesSaved,
  publishedUrl,
  publishing,
  onPublish,
  onUnpublished,
}: {
  projectId: string;
  published: boolean;
  owner: boolean;
  /** Owner or admin: may see and change secret keys. */
  canKeys?: boolean;
  rules?: string;
  open: boolean;
  onClose: () => void;
  /** Sends a request to Codaq (e.g. "add a database") and closes the sheet. */
  onAsk?: (prompt: string) => void;
  onRulesSaved?: (rules: string) => void;
  publishedUrl?: string;
  publishing?: boolean;
  onPublish?: () => void;
  onUnpublished?: () => void;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<Tab>("publish");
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
          {tab === "publish" ? (
            <PublishTab projectId={projectId} owner={owner} url={publishedUrl} publishing={Boolean(publishing)} onPublish={onPublish} onUnpublished={onUnpublished} />
          ) : tab === "keys" ? (
            canKeys ? <Keys projectId={projectId} /> : <Text tone="slate" style={{ fontSize: 14 }}>Only the workspace owner or an admin can see or change secret keys.</Text>
          ) : tab === "monitoring" ? (
            <Monitoring projectId={projectId} published={published} />
          ) : tab === "domains" ? (
            <Domains projectId={projectId} published={published} owner={owner} />
          ) : tab === "database" ? (
            <DatabaseTab projectId={projectId} onAsk={onAsk} />
          ) : (
            <RulesTab projectId={projectId} owner={owner} initial={rules ?? ""} onSaved={onRulesSaved} />
          )}
        </ScrollView>
      </View>
      {open ? <DialogHost /> : null}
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
    showDialog(`Remove ${key}?`, "Codaq and your deploys will no longer be able to use it.", [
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
  monitoring?: MonitoringInfo;
}

interface MonitoringInfo {
  available: boolean;
  planOk: boolean;
  priceMultiplier: number;
  settings: { enabled: boolean; autoPublish: boolean; dailyBudgetUsd: number; maxFixesPerDay: number };
  today: { fixes: number; chargedMicro: number };
  incidents: { incidentId: string; message: string; status: string; summary?: string; createdAt: string }[];
}

const INCIDENT_LABEL: Record<string, string> = { investigating: "Investigating", fixed: "Fix ready to publish", published: "Fixed and published", held: "Fix didn't pass its checks", no_change: "No code change needed", failed: "Couldn't fix", skipped: "Not investigated" };

/** Monitoring Agent: on/off and auto-publish, the price, and recent fixes. */
function MonitoringAgent({ projectId, info, onChange }: { projectId: string; info: MonitoringInfo; onChange: (m: MonitoringInfo) => void }) {
  const t = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const s = info.settings;
  const save = (patch: Partial<MonitoringInfo["settings"]>) => {
    setBusy(true);
    setError(null);
    api<{ monitoring: MonitoringInfo["settings"] }>(`/projects/${projectId}/settings`, { method: "PUT", body: { monitoring: { ...s, ...patch } } })
      .then((r) => onChange({ ...info, settings: r.monitoring }), (e) => setError(userMessage(e)))
      .finally(() => setBusy(false));
  };
  if (!info.available) return null;
  const toggle = (label: string, hint: string, on: boolean, disabled: boolean, set: () => void) => (
    <Pressable accessibilityRole="switch" accessibilityState={{ checked: on, disabled }} disabled={disabled} onPress={set} style={{ flexDirection: "row", gap: 10, alignItems: "flex-start", opacity: disabled ? 0.5 : 1 }}>
      <View style={{ width: 18, height: 18, marginTop: 2, borderRadius: 4, borderWidth: 1, borderColor: on ? t.pink : t.slate, backgroundColor: on ? t.pink : "transparent", alignItems: "center", justifyContent: "center" }}>{on ? <Check size={12} color="#fff" /> : null}</View>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 14 }}>{label}</Text>
        <Text tone="slate" style={{ fontSize: 12, lineHeight: 17 }}>{hint}</Text>
      </View>
    </Pressable>
  );
  return (
    <View testID="monitoring-agent" style={{ gap: 10, borderWidth: 1, borderColor: t.lineSoft, borderRadius: radius.xl, padding: 14, backgroundColor: t.obsidian }}>
      <Text weight="500" style={{ fontSize: 15 }}>Monitoring Agent</Text>
      <Text tone="slate" style={{ fontSize: 12, lineHeight: 17 }}>When visitors hit an error, Codaq finds the cause, tests a fix and emails you what happened.</Text>
      {error ? <Text tone="danger" style={{ fontSize: 13 }}>{error}</Text> : null}
      {!info.planOk ? (
        <Text tone="slate" style={{ fontSize: 13 }}>Available on paid plans.</Text>
      ) : (
        <>
          {toggle("Fix errors before users report them", `Up to ${s.maxFixesPerDay} fixes and $${s.dailyBudgetUsd} a day.`, s.enabled, busy, () => save({ enabled: !s.enabled }))}
          {toggle("Publish fixes automatically", "Only fixes that pass every check. Off: you publish them yourself.", s.autoPublish, busy || !s.enabled, () => save({ autoPublish: !s.autoPublish }))}
          <Text tone="slate" style={{ fontSize: 11 }}>{`Charged at ${info.priceMultiplier}× the normal rate. Today: ${info.today.fixes} of ${s.maxFixesPerDay} fixes, $${(info.today.chargedMicro / 1e6).toFixed(2)} of $${s.dailyBudgetUsd}.`}</Text>
        </>
      )}
      {info.incidents.slice(0, 5).map((i) => (
        <View key={i.incidentId} style={{ borderTopWidth: 1, borderColor: t.lineSoft, paddingTop: 8 }}>
          <Text tone={i.status === "published" || i.status === "fixed" ? "success" : i.status === "held" || i.status === "failed" ? "warning" : "white"} style={{ fontSize: 13 }}>{INCIDENT_LABEL[i.status] ?? i.status}</Text>
          <Text style={{ fontSize: 12 }}>{i.message}</Text>
          {i.summary ? <Text tone="slate" style={{ fontSize: 12, lineHeight: 17 }}>{i.summary.slice(0, 240)}</Text> : null}
        </View>
      ))}
    </View>
  );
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
      {data.monitoring ? <MonitoringAgent projectId={projectId} info={data.monitoring} onChange={(m) => setData({ ...data, monitoring: m })} /> : null}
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
        <Text tone="slate" style={{ fontSize: 14 }}>Only the owner or an admin can connect a domain.</Text>
      )}
    </View>
  );
}

interface DatabaseInfo {
  available: boolean;
  database: { engine: string; host: string; createdAt: string } | null;
  included?: number;
}

/** The project's managed database: attached or not, and a one-tap way to add one. */
function DatabaseTab({ projectId, onAsk }: { projectId: string; onAsk?: (prompt: string) => void }) {
  const t = useTheme();
  const [info, setInfo] = useState<DatabaseInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<DatabaseInfo>(`/projects/${projectId}/database`).then(setInfo, (e) => setError(userMessage(e)));
  }, [projectId]);
  if (error) return <Text tone="danger" style={{ fontSize: 13 }}>{error}</Text>;
  if (!info) return <ActivityIndicator color={t.pink} />;
  if (!info.available)
    return (
      <View style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.obsidian, padding: 16, gap: 6 }}>
        <Text tone="white" weight="500">Managed database</Text>
        <Text style={{ fontSize: 13, lineHeight: 19 }}>Give your app real tables (users, products, orders). Until then, apps keep demo data on the device.</Text>
        <Text tone="slate" style={{ fontSize: 12 }}>Coming soon</Text>
      </View>
    );
  if (info.database)
    return (
      <View style={{ gap: 14 }}>
        <View style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: `${t.success}4d`, backgroundColor: `${t.success}0d`, padding: 16, gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: t.success }} />
            <Text tone="success" weight="500" style={{ fontSize: 12 }}>Connected</Text>
          </View>
          <Text tone="white" style={{ fontSize: 14 }}>Your app stores its data in its own database.</Text>
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text tone="slate" style={{ fontSize: 12 }}>Type</Text>
            <Text tone="white" style={{ fontSize: 12 }}>{info.database.engine}</Text>
          </View>
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text tone="slate" style={{ fontSize: 12 }}>Added</Text>
            <Text tone="white" style={{ fontSize: 12 }}>{new Date(info.database.createdAt).toLocaleDateString()}</Text>
          </View>
        </View>
        <Text tone="slate" style={{ fontSize: 12, lineHeight: 18 }}>
          Codaq keeps the connection settings in the project&apos;s secure environment variables, and your app connects with short-lived keys. Ask Codaq to add tables or change what the app stores.
        </Text>
        {onAsk ? (
          <Button
            title="Ask Codaq about my data"
            variant="outline"
            icon={<Database size={16} color={t.white} />}
            onPress={() => onAsk("Show me what my app stores in its database, and suggest anything that's missing.")}
          />
        ) : null}
      </View>
    );
  const included = info.included ?? 1;
  return (
    <View style={{ gap: 14 }}>
      <View style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.obsidian, padding: 16, gap: 8 }}>
        <Text tone="white" weight="500">Give your app a real database</Text>
        <Text style={{ fontSize: 13, lineHeight: 19 }}>
          Save sign-ups, orders, bookings and anything else your app needs, so it&apos;s still there tomorrow and for every visitor. Codaq sets it up, connects your app and creates the tables.
        </Text>
        <Text tone="slate" style={{ fontSize: 12 }}>
          Your plan includes {included} database{included === 1 ? "" : "s"}. Storage and use are billed from your credit.
        </Text>
      </View>
      {onAsk ? (
        <Button
          title="Add a database"
          icon={<Database size={16} color="#ffffff" />}
          onPress={() => onAsk("Add a managed database to this app and store its data there (create the tables it needs and connect the app to it).")}
        />
      ) : null}
    </View>
  );
}

/** Project rules: things Codaq keeps in mind on every request (owner edits; editors read). */
function RulesTab({ projectId, owner, initial, onSaved }: { projectId: string; owner: boolean; initial: string; onSaved?: (rules: string) => void }) {
  const t = useTheme();
  const [rules, setRules] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ rules: string }>(`/projects/${projectId}/settings`, { method: "PUT", body: { rules } });
      setRules(r.rules);
      setSaved(r.rules);
      onSaved?.(r.rules);
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const unchanged = rules === saved;
  return (
    <View style={{ gap: 12 }}>
      <Text style={{ fontSize: 13, lineHeight: 19 }}>Things Codaq should always keep in mind for this project. They apply to every request, so you don&apos;t have to repeat them.</Text>
      <TextInput
        testID="rules-input"
        value={rules}
        onChangeText={setRules}
        editable={owner && !busy}
        multiline
        maxLength={4000}
        textAlignVertical="top"
        placeholder={"For example:\n- Our brand colours are deep green and cream\n- The app is for nurses on night shifts: big buttons, dark mode\n- Prices are in naira\n- Never change the logo"}
        placeholderTextColor={t.slate}
        style={{ minHeight: 180, borderWidth: 1, borderColor: t.line, borderRadius: radius.xl, paddingHorizontal: 12, paddingVertical: 10, color: t.white, backgroundColor: t.obsidian, fontSize: 14, lineHeight: 20 }}
      />
      <Text tone="slate" style={{ fontSize: 11 }}>{owner ? `${rules.length}/4000 · never put passwords or keys here` : "Only the owner or an admin can change the rules."}</Text>
      {error ? <Text tone="danger" style={{ fontSize: 13 }}>{error}</Text> : null}
      {owner ? (
        <Button
          testID="rules-save"
          title={unchanged ? "Saved" : "Save rules"}
          variant={unchanged ? "outline" : "primary"}
          icon={unchanged ? <Check size={16} color={t.white} /> : undefined}
          busy={busy}
          disabled={unchanged}
          onPress={() => void save()}
        />
      ) : null}
    </View>
  );
}

/** Publishing: the live link (Open / Copy / Share), Publish update, and Unpublish for the owner. */
function PublishTab({ projectId, owner, url, publishing, onPublish, onUnpublished }: { projectId: string; owner: boolean; url?: string; publishing: boolean; onPublish?: () => void; onUnpublished?: () => void }) {
  const t = useTheme();
  const [copied, setCopied] = useState(false);
  const [launch, setLaunch] = useState<{ ready: boolean; headline: string; items: { id: string; level: string; label: string; status: string; detail?: string }[] } | null>(null);
  useEffect(() => {
    api<NonNullable<typeof launch>>(`/projects/${projectId}/launch`).then(setLaunch, () => setLaunch(null));
  }, [projectId, publishing]);
  const ready = launch?.ready === true;
  const unpublish = () =>
    showDialog("Unpublish this app?", `${url} stops working within a minute. Your project and its history stay. You can publish again any time, and it gets the same address.`, [
      { text: "Cancel", style: "cancel" },
      { text: "Unpublish", style: "destructive", onPress: () => api(`/projects/${projectId}/publish`, { method: "DELETE" }).then(() => onUnpublished?.()) },
    ]);
  return (
    <View style={{ gap: 14 }}>
      <Text style={{ fontSize: 13, lineHeight: 19 }}>Publish the current version to a public link. Publish again any time to update it.</Text>
      {url ? (
        <View testID="publish-live" style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: `${t.success}4d`, backgroundColor: `${t.success}0d`, padding: 16, gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: t.success }} />
            <Text tone="success" weight="500" style={{ fontSize: 12 }}>Live</Text>
          </View>
          <Text selectable mono style={{ fontSize: 12, color: t.white }}>{url}</Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button title="Open" variant="outline" icon={<ExternalLink size={14} color={t.white} />} onPress={() => void WebBrowser.openBrowserAsync(url)} style={{ flex: 1, minHeight: 38, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} />
            <Button
              title={copied ? "Copied" : "Copy"}
              variant="outline"
              icon={copied ? <Check size={14} color={t.white} /> : <Copy size={14} color={t.white} />}
              onPress={() => void Clipboard.setStringAsync(url).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}
              style={{ flex: 1, minHeight: 38, paddingVertical: 6 }}
              textStyle={{ fontSize: 13 }}
            />
            <Button title="Share" variant="outline" icon={<Share2 size={14} color={t.white} />} onPress={() => void Share.share({ message: url, url })} style={{ flex: 1, minHeight: 38, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} />
          </View>
        </View>
      ) : (
        <View style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.obsidian, padding: 16 }}>
          <Text tone="slate" style={{ fontSize: 13 }}>Not published yet.</Text>
        </View>
      )}
      {launch ? (
        <View testID="launch-checklist" style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: ready ? `${t.success}4d` : t.lineSoft, backgroundColor: ready ? `${t.success}0d` : t.obsidian, padding: 16, gap: 8 }}>
          <Text weight="500" tone={ready ? "success" : undefined} style={{ fontSize: 14 }}>{launch.headline}</Text>
          {launch.items
            .filter((i) => i.level === "owner" || (i.level === "required" && i.status !== "pass"))
            .map((i) => (
              <View key={i.id} style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
                {i.status === "pass" ? <Check size={14} color={t.success} /> : i.status === "fail" ? <X size={14} color={t.dangerText} /> : <View style={{ width: 9, height: 9, marginTop: 3, borderRadius: 5, borderWidth: 1, borderColor: t.slate }} />}
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 13, lineHeight: 18 }}>{i.level === "owner" ? `Check yourself: ${i.label}` : i.label}</Text>
                  {i.detail && i.level !== "owner" ? <Text tone="slate" style={{ fontSize: 12, lineHeight: 17 }}>{i.detail}</Text> : null}
                </View>
              </View>
            ))}
        </View>
      ) : null}
      {onPublish ? <Button testID="publish-button" variant={ready ? undefined : "outline"} title={ready ? (url ? "Publish update" : "Publish") : url ? "Publish update (test version)" : "Publish a test version"} busy={publishing} icon={<Rocket size={16} color={ready ? "#ffffff" : t.white} />} onPress={onPublish} /> : null}
      <Text tone="slate" style={{ fontSize: 12 }}>Published apps are public. Free SSL is included.{ready ? "" : " Until the checklist passes, share it for testing only, not with real customers."}</Text>
      {url && owner ? <Button testID="unpublish-button" title="Unpublish" variant="ghost" disabled={publishing} textStyle={{ color: t.dangerText }} onPress={unpublish} /> : null}
    </View>
  );
}
