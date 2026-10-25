import * as Clipboard from "expo-clipboard";
import { Redirect, router, useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Check, Copy, ExternalLink, Monitor, Moon, RefreshCw, Search, Sun } from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Switch, View, Alert as RNAlert, ScrollView, TextInput } from "react-native";
import { formatUsd } from "@codaq/core";
import { getAppConfig, useAppConfig } from "@/lib/app-config";
import { ModelPicker } from "@/components/model-picker";
import { Panel, Row, SettingsPage } from "@/components/settings-ui";
import { Alert, Button, Input, PasswordInput, Spinner, Text } from "@/components/ui";
import { accountApi, api } from "@/lib/api";
import { changePassword } from "@/lib/auth";
import { config } from "@/lib/config";
import { userMessage } from "@/lib/errors";
import { openLegal, type LegalSlug } from "@/lib/legal";
import { useAutonomy, useModelChoice } from "@/lib/prefs";
import { useMe, useSession } from "@/lib/session";
import { fonts, radius, useTheme, useThemeChoice, type ThemeChoice } from "@/lib/theme";
import { timeAgo } from "@/lib/time";
import { byokApi, refreshByok, type ByokKey, type ByokModel, type ByokProviderInfo } from "@/lib/byok";
import { notificationsApi, useAgentBuzz } from "@/lib/notifications";
import { SECTIONS } from "@/lib/settings-sections";

const planName = (plan: string) => getAppConfig().plans[plan as keyof ReturnType<typeof getAppConfig>["plans"]]?.name ?? plan;
type Msg = { kind: "error" | "success"; text: string } | null;

function ProfileSection() {
  const me = useMe();
  const { refresh } = useSession();
  const [first, setFirst] = useState(me.firstName ?? (me.name ?? "").split(" ")[0] ?? "");
  const [last, setLast] = useState(me.lastName ?? (me.firstName ? "" : (me.name ?? "").split(" ").slice(1).join(" ")));
  const [username, setUsername] = useState(me.username ?? "");
  // Result of the availability check for `handle` (format errors are derived, not stored).
  const [check, setCheck] = useState<{ handle: string; available: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const { username: usernameRule } = useAppConfig();
  const USERNAME = useMemo(() => new RegExp(usernameRule.pattern), [usernameRule.pattern]);
  const handle = username.trim().toLowerCase();
  const changed = handle !== (me.username ?? "");
  const dirty = first.trim().length > 0 && (first.trim() !== (me.firstName ?? "") || last.trim() !== (me.lastName ?? "") || (changed && handle.length > 0));
  const state: "idle" | "checking" | "available" | "taken" | "invalid" =
    !changed || !handle ? "idle" : !USERNAME.test(handle) ? "invalid" : check?.handle !== handle ? "checking" : check.available ? "available" : "taken";
  const usernameOk = !changed || !handle || state === "available";

  useEffect(() => {
    if (!changed || !handle || !USERNAME.test(handle)) return;
    const timer = setTimeout(() => {
      accountApi
        .usernameAvailable(handle)
        .then((r) => setCheck({ handle, available: r.available }))
        .catch(() => setCheck(null));
    }, 350);
    return () => clearTimeout(timer);
  }, [handle, changed, USERNAME]);

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await accountApi.updateProfile({ firstName: first.trim(), lastName: last.trim(), ...(changed && handle ? { username: handle } : {}) });
      await refresh();
      setMsg({ kind: "success", text: "Saved." });
    } catch (e) {
      setMsg({ kind: "error", text: userMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const hint = state === "checking" ? "Checking…" : state === "available" ? "Available" : state === "taken" ? "That username is taken." : state === "invalid" ? usernameRule.rule : "Your unique handle on Codaq.";
  return (
    <Panel
      title="Name and username"
      description="Your name is shown on your account and to people you invite. Your username is your unique handle on Codaq."
      footer={<Button title="Save changes" busy={busy} disabled={!dirty || !usernameOk} onPress={() => void save()} style={{ minHeight: 38, paddingVertical: 8 }} />}
    >
      {msg ? <Alert kind={msg.kind}>{msg.text}</Alert> : null}
      <Input label="First name" value={first} onChangeText={setFirst} maxLength={40} autoComplete="given-name" textContentType="givenName" />
      <Input label="Last name" value={last} onChangeText={setLast} maxLength={40} autoComplete="family-name" textContentType="familyName" />
      <Input label="Username" value={username} onChangeText={setUsername} maxLength={30} autoCapitalize="none" autoCorrect={false} placeholder="yourname" hint={hint} />
    </Panel>
  );
}

function CopyButton({ value }: { value: string }) {
  const t = useTheme();
  const [done, setDone] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Copy"
      onPress={async () => {
        await Clipboard.setStringAsync(value).catch(() => undefined);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
      style={{ padding: 4 }}
    >
      {done ? <Check size={14} color={t.success} /> : <Copy size={14} color={t.slate} />}
    </Pressable>
  );
}

function AccountSection() {
  const me = useMe();
  const { signOut } = useSession();
  return (
    <>
      <Panel title="Account details">
        <View>
          <Row label="Email">
            <Text tone="white" style={{ fontSize: 14 }}>{me.email}</Text>
            <Text tone="slate" style={{ fontSize: 12 }}>Your email is your sign-in. Each email can have only one Codaq account, so it can&apos;t be changed.</Text>
          </Row>
          <Row label="Plan">{planName(me.plan)}</Row>
          <Row label="Status">{me.status === "ACTIVE" ? "Active" : me.status.toLowerCase().replace(/_/g, " ")}</Row>
          <Row label="Account ID" last>
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <Text tone="white" mono style={{ fontSize: 13 }}>{me.customerId ?? me.sub}</Text>
              <CopyButton value={me.customerId ?? me.sub} />
            </View>
          </Row>
        </View>
      </Panel>
      <Panel title="Sign out" description="Sign out of Codaq on this device." footer={<Button title="Log out" variant="outline" onPress={() => void signOut()} style={{ minHeight: 38, paddingVertical: 8 }} />} />
    </>
  );
}

function SecuritySection() {
  const t = useTheme();
  const { signOut } = useSession();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const strong = next.length >= 10 && /[a-z]/.test(next) && /[A-Z]/.test(next) && /\d/.test(next);
  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await changePassword(current, next);
      setCurrent("");
      setNext("");
      setConfirm("");
      setMsg({ kind: "success", text: "Password changed." });
    } catch (e) {
      setMsg({ kind: "error", text: userMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Panel
        title="Password"
        description="Use a password you don't use anywhere else."
        footer={<Button title="Change password" busy={busy} disabled={!current || !strong || next !== confirm} onPress={() => void save()} style={{ minHeight: 38, paddingVertical: 8 }} />}
      >
        {msg ? <Alert kind={msg.kind}>{msg.text}</Alert> : null}
        <PasswordInput label="Current password" value={current} onChangeText={setCurrent} autoComplete="current-password" textContentType="password" />
        <PasswordInput label="New password" value={next} onChangeText={setNext} autoComplete="new-password" textContentType="newPassword" />
        <Text tone="slate" style={{ fontSize: 12, marginTop: -8 }}>At least 10 characters with upper and lower case letters and a number.</Text>
        <PasswordInput label="Confirm new password" value={confirm} onChangeText={setConfirm} autoComplete="new-password" textContentType="newPassword" />
        {confirm && next !== confirm ? <Text tone="danger" style={{ fontSize: 12, marginTop: -8 }}>The passwords don&apos;t match.</Text> : null}
      </Panel>
      <Panel
        title="Two-factor authentication"
        description="Turn on an authenticator app for sign-in on the web. Once it's on, this app asks for the code when you log in."
        footer={<Button title="Set up on the web" variant="outline" icon={<ExternalLink size={14} color={t.white} />} onPress={() => void WebBrowser.openBrowserAsync(`${config.siteUrl}/settings?tab=security`)} style={{ minHeight: 38, paddingVertical: 8 }} />}
      />
      <Panel
        title="Sessions"
        description="Signed in on a device you no longer use? Sign out everywhere, including this phone. You'll need to log in again."
        footer={<Button title="Sign out everywhere" variant="outline" onPress={() => void signOut()} style={{ minHeight: 38, paddingVertical: 8 }} />}
      />
    </>
  );
}

function AppearanceSection() {
  const t = useTheme();
  const [choice, setChoice] = useThemeChoice();
  const opts: { id: ThemeChoice; label: string; icon: typeof Sun; hint: string }[] = [
    { id: "light", label: "Light", icon: Sun, hint: "Bright background" },
    { id: "dark", label: "Dark", icon: Moon, hint: "Easy on the eyes" },
    { id: "system", label: "System", icon: Monitor, hint: "Match your device" },
  ];
  return (
    <Panel title="Theme" description="Applies on this device.">
      <View accessibilityRole="radiogroup" style={{ gap: 10 }}>
        {opts.map((o) => {
          const on = choice === o.id;
          return (
            <Pressable
              key={o.id}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              onPress={() => setChoice(o.id)}
              style={{ flexDirection: "row", alignItems: "center", gap: 12, borderRadius: radius.xl, borderWidth: 1, borderColor: on ? t.pink : t.line, backgroundColor: on ? t.pinkTint : t.obsidian, padding: 14 }}
            >
              <o.icon size={18} color={on ? t.pink : t.slate} />
              <View style={{ flex: 1 }}>
                <Text tone="white" weight="500" style={{ fontSize: 14 }}>{o.label}</Text>
                <Text tone="slate" style={{ fontSize: 12 }}>{o.hint}</Text>
              </View>
              {on ? <Check size={16} color={t.pink} /> : null}
            </Pressable>
          );
        })}
      </View>
    </Panel>
  );
}

function AgentSection() {
  const t = useTheme();
  const me = useMe();
  const [model, setModel] = useModelChoice();
  const [autonomy, setAutonomy] = useAutonomy();
  const canBuild = me.limits?.agent !== false;
  return (
    <>
      <Panel title="Default AI mode" description="Used for new requests. Auto lets Codaq pick the best model for each task; Fast, Pro and Max set how hard it works.">
        <View style={{ flexDirection: "row" }}>
          <ModelPicker value={model} onChange={setModel} />
        </View>
      </Panel>
      {canBuild ? (
        <Panel title="Autonomous mode" description="Off: Codaq asks before sensitive steps (deleting your files, new packages, destructive commands). On: it does them without asking.">
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text tone="white" style={{ fontSize: 14 }}>Autonomous mode</Text>
            <Switch value={autonomy === "auto"} onValueChange={(v) => setAutonomy(v ? "auto" : "ask")} trackColor={{ true: t.pink, false: t.line }} thumbColor="#ffffff" accessibilityLabel="Autonomous mode" />
          </View>
        </Panel>
      ) : (
        <Panel title="Codaq agent" description="Your plan includes AI chat only." />
      )}
    </>
  );
}

interface LedgerEntry {
  kind: string;
  amountUsd: number;
  createdAt: string;
  modelId?: string;
}

function UsageSection() {
  const t = useTheme();
  const me = useMe();
  const [ledger, setLedger] = useState<LedgerEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [spent30, setSpent30] = useState(0);
  useEffect(() => {
    api<{ entries: LedgerEntry[] }>("/me/ledger")
      .then((r) => {
        const since = Date.now() - 30 * 86400_000;
        setLedger(r.entries);
        setSpent30(r.entries.filter((e) => e.amountUsd < 0 && Date.parse(e.createdAt) >= since).reduce((n, e) => n - e.amountUsd, 0));
      })
      .catch((e: unknown) => (setLedger([]), setError(userMessage(e))));
  }, []);
  const pct = me.periodCreditsMicro > 0 ? Math.min(100, Math.round((me.balanceMicro / me.periodCreditsMicro) * 100)) : 0;
  const stat = (label: string, value: string, mono = true) => (
    <View style={{ flex: 1, minWidth: 140, borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.obsidian, padding: 16 }}>
      <Text tone="slate" style={{ fontSize: 12 }}>{label}</Text>
      <Text tone="white" mono={mono} style={{ marginTop: 4, fontSize: 20 }}>{value}</Text>
    </View>
  );
  return (
    <>
      <Panel
        title="Credits"
        footer={<Button title={me.plan === "FREE" && config.purchaseLinks ? "Upgrade plan" : "See plans"} onPress={() => router.push("/plans")} style={{ minHeight: 38, paddingVertical: 8 }} />}
      >
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
          {stat("Remaining", formatUsd(me.balanceMicro))}
          {stat("Used (last 30 days)", `$${spent30.toFixed(2)}`)}
          {stat("Plan", planName(me.plan), false)}
        </View>
        {me.periodCreditsMicro > 0 ? (
          <View>
            <View style={{ height: 8, overflow: "hidden", borderRadius: 4, backgroundColor: t.fill }}>
              <View style={{ height: "100%", width: `${pct}%`, borderRadius: 4, backgroundColor: t.pink }} />
            </View>
            <Text tone="slate" style={{ marginTop: 6, fontSize: 12 }}>
              {pct}% of {formatUsd(me.periodCreditsMicro)} left{me.currentPeriodEnd ? ` · renews ${new Date(me.currentPeriodEnd).toLocaleDateString()}` : ""}
            </Text>
          </View>
        ) : null}
      </Panel>
      <Panel title="Recent activity">
        {error ? <Alert>{error}</Alert> : null}
        {ledger === null ? (
          <Spinner />
        ) : ledger.length === 0 ? (
          <Text tone="slate" style={{ fontSize: 14 }}>No activity yet.</Text>
        ) : (
          <View>
            {ledger.slice(0, 10).map((e, i) => (
              <View key={i} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderTopColor: t.lineSoft }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ fontSize: 14, textTransform: "capitalize" }}>{e.kind.replace(/_/g, " ").toLowerCase()}</Text>
                  <Text tone="slate" numberOfLines={1} style={{ fontSize: 12 }}>{timeAgo(e.createdAt)}{e.modelId ? ` · ${e.modelId}` : ""}</Text>
                </View>
                <Text mono tone={e.amountUsd < 0 ? "slate2" : "success"} style={{ fontSize: 13 }}>
                  {e.amountUsd < 0 ? "−" : "+"}${Math.abs(e.amountUsd).toFixed(4)}
                </Text>
              </View>
            ))}
          </View>
        )}
      </Panel>
    </>
  );
}

/**
 * Bulk export (web: ExportAppsPanel): Codaq prepares one zip of all your apps on its servers, then
 * emails a link and adds it to your notifications. The link works for 7 days. Opened from a
 * notification (?export=<id>), it fetches a fresh link and starts the download.
 */
function ExportAppsPanel() {
  const { projects } = useSession();
  const { export: exportId } = useLocalSearchParams<{ export?: string }>();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!exportId) return;
    let alive = true;
    notificationsApi
      .exportStatus(exportId)
      .then((r) => {
        if (!alive) return;
        if (r.status === "ready" && r.url) {
          setNotice(`Downloading ${r.count ?? ""} app${r.count === 1 ? "" : "s"}. The link works until ${new Date(r.expiresAt).toLocaleDateString()}.`);
          void WebBrowser.openBrowserAsync(r.url);
        } else if (r.status === "pending") setNotice("Your export is still being prepared. We'll email you when it's ready.");
        else setError("That export didn't finish. Start a new one.");
      })
      .catch((e: unknown) => alive && setError(userMessage(e)));
    return () => {
      alive = false;
    };
  }, [exportId]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await notificationsApi.startExport();
      setConfirm(false);
      setNotice("We're preparing your apps. You'll get an email and a notification with the download link, usually within a few minutes.");
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      title="Export apps"
      description="Bulk export your personal apps. We'll send you a download link when it's ready."
      footer={
        confirm ? (
          <>
            <Button title="Cancel" variant="ghost" disabled={busy} onPress={() => setConfirm(false)} style={{ minHeight: 38, paddingVertical: 8 }} />
            <Button title="Start export" busy={busy} onPress={() => void start()} style={{ minHeight: 38, paddingVertical: 8 }} />
          </>
        ) : (
          <Button title="Start export" variant="outline" disabled={projects.length === 0} onPress={() => setConfirm(true)} style={{ minHeight: 38, paddingVertical: 8 }} />
        )
      }
    >
      {notice ? <Alert kind="success">{notice}</Alert> : null}
      {error ? <Alert>{error}</Alert> : null}
      {confirm ? <Text style={{ fontSize: 14, lineHeight: 20 }}>We&apos;ll prepare a folder with your apps and send it to your email address and your notifications. Your export link will be available for 7 days.</Text> : null}
    </Panel>
  );
}

/**
 * Bring your own key (web: ApiIntegrationSection). Keys are checked with the provider, then
 * stored encrypted; the app only ever gets a masked hint. Paid plans only (enforced by the server).
 */
function ApiIntegrationSection() {
  const me = useMe();
  const [model, setModel] = useModelChoice();
  const [data, setData] = useState<{ keys: ByokKey[]; providers: ByokProviderInfo[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const paid = me.plan !== "FREE";
  const load = async () => {
    try {
      setData(await byokApi.list());
      setError(null);
    } catch (e) {
      setError(userMessage(e));
    }
  };
  useEffect(() => {
    if (!paid) return;
    let alive = true;
    byokApi
      .list()
      .then((r) => alive && setData(r))
      .catch((e: unknown) => alive && setError(userMessage(e)));
    return () => {
      alive = false;
    };
  }, [paid]);
  const changed = async (provider: string, stillUsable: boolean) => {
    // Turning off or removing the key you're using switches you back to Codaq's models.
    if (!stillUsable && model === `byok:${provider}`) setModel("auto");
    refreshByok(true);
    await load();
  };

  if (!paid)
    return (
      <Panel title="API integration" description="Use your own OpenAI, Anthropic, Google Gemini or OpenRouter key with Codaq's agent.">
        <Text style={{ fontSize: 14 }}>Using your own API keys is available on paid plans.</Text>
        <Button title="See plans" variant="outline" onPress={() => router.push("/plans")} style={{ alignSelf: "flex-start" }} />
      </Panel>
    );
  return (
    <Panel title="API integration" description="Add your own key and choose it in the prompt box. Codaq then runs the agent and chat on your key and uses no Codaq AI credit for those requests; your provider bills you. Choose Auto or a Codaq mode to go back to Codaq's models.">
      {error ? <Alert>{error}</Alert> : null}
      {!data ? (
        <Spinner />
      ) : (
        data.providers.map((p) => <ByokCard key={p.id} info={p} saved={data.keys.find((k) => k.provider === p.id)} inUse={model === `byok:${p.id}`} onChanged={(usable) => changed(p.id, usable)} />)
      )}
      <Text tone="slate" style={{ fontSize: 12, lineHeight: 18 }}>
        Keys are checked with the provider before they&apos;re saved, then encrypted (AES-256 with a key held in a separate key service). Codaq never shows a key again and never sends it to the app. Workspace time (when the agent runs your code) is still charged as usual.
      </Text>
    </Panel>
  );
}

const ctx = (n?: number) => (!n ? "" : n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M context` : `${Math.round(n / 1000)}K context`);

/** Web: ModelChooser. The models a saved key can use: search, pick one (tested with the provider first), refresh. */
function ModelChooser({ saved, busy, onPick, onRefresh }: { saved: ByokKey; busy: boolean; onPick: (id: string) => void; onRefresh: () => void }) {
  const t = useTheme();
  const [query, setQuery] = useState("");
  const [freeOnly, setFreeOnly] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const all: ByokModel[] = saved.models.some((m) => m.id === saved.model) ? saved.models : [{ id: saved.model, name: saved.model }, ...saved.models];
  const hasFree = all.some((m) => m.free);
  const q = query.trim().toLowerCase();
  const shown = all.filter((m) => (!freeOnly || m.free) && (!q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)));
  const current = all.find((m) => m.id === saved.model);
  return (
    <View style={{ gap: 8, borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.obsidian, padding: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ flex: 1, fontSize: 13 }}>
          Model: <Text tone="white" weight="500" style={{ fontSize: 13 }}>{current?.name ?? saved.model}</Text>
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Refresh models" disabled={busy} onPress={() => (setPending(null), onRefresh())} style={{ flexDirection: "row", alignItems: "center", gap: 4, padding: 4, opacity: busy ? 0.5 : 1 }}>
          <RefreshCw size={13} color={t.slate2} />
          <Text style={{ fontSize: 12 }}>Refresh</Text>
        </Pressable>
      </View>
      <Text tone="slate" style={{ fontSize: 11, lineHeight: 16 }}>
        {all.length} model{all.length === 1 ? "" : "s"} available with this key{saved.modelsCheckedAt ? ` · list updated ${timeAgo(saved.modelsCheckedAt)}` : ""}. Codaq tests a model with your provider before switching to it.
      </Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View style={{ flex: 1, justifyContent: "center" }}>
          <View pointerEvents="none" style={{ position: "absolute", left: 10, zIndex: 1 }}>
            <Search size={14} color={t.slate} />
          </View>
          <TextInput value={query} onChangeText={setQuery} placeholder="Search models" placeholderTextColor={t.slate} selectionColor={t.pink} autoCapitalize="none" autoCorrect={false} accessibilityLabel="Search models" style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.charcoal, paddingVertical: 7, paddingLeft: 30, paddingRight: 8, color: t.white, fontFamily: fonts.regular, fontSize: 14 }} />
        </View>
        {hasFree ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text style={{ fontSize: 12 }}>Free only</Text>
            <Switch value={freeOnly} onValueChange={setFreeOnly} trackColor={{ true: t.pink, false: t.line }} thumbColor="#ffffff" accessibilityLabel="Free models only" />
          </View>
        ) : null}
      </View>
      <ScrollView nestedScrollEnabled style={{ maxHeight: 256 }} accessibilityRole="list">
        {shown.length === 0 ? <Text tone="slate" style={{ padding: 10, fontSize: 12 }}>No models match.</Text> : null}
        {shown.slice(0, 200).map((m) => {
          const selected = m.id === saved.model;
          return (
            <Pressable
              key={m.id}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected, disabled: busy }}
              disabled={busy || selected}
              onPress={() => (setPending(m.id), onPick(m.id))}
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 10, borderRadius: radius.lg, paddingHorizontal: 10, paddingVertical: 7, backgroundColor: selected ? t.pinkTint : pressed ? t.fill : "transparent" })}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text tone={selected ? "white" : "slate2"} weight="500" numberOfLines={1} style={{ fontSize: 13 }}>{m.name}</Text>
                <Text tone="slate" mono numberOfLines={1} style={{ fontSize: 10 }}>{m.id}{m.context ? ` · ${ctx(m.context)}` : ""}</Text>
              </View>
              {m.free ? <View style={{ borderRadius: radius.full, backgroundColor: `${t.success}26`, paddingHorizontal: 6, paddingVertical: 1 }}><Text tone="success" weight="600" style={{ fontSize: 10 }}>Free</Text></View> : null}
              {pending === m.id && busy ? <Spinner /> : selected ? <Check size={14} color={t.pink} /> : null}
            </Pressable>
          );
        })}
        {shown.length > 200 ? <Text tone="slate" style={{ padding: 8, fontSize: 11 }}>Showing 200 of {shown.length}. Search to find more.</Text> : null}
      </ScrollView>
    </View>
  );
}

function ByokCard({ info, saved, inUse, onChanged }: { info: ByokProviderInfo; saved?: ByokKey; inUse: boolean; onChanged: (stillUsable: boolean) => Promise<void> }) {
  const t = useTheme();
  const [editing, setEditing] = useState(!saved);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, stillUsable = true) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onChanged(stillUsable);
      return true;
    } catch (e) {
      setError(userMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 10, borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft, padding: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text tone="white" weight="500" style={{ fontSize: 14 }}>{info.label}</Text>
            {saved && inUse ? (
              <View style={{ borderRadius: radius.full, backgroundColor: t.pinkTint, paddingHorizontal: 8, paddingVertical: 1 }}>
                <Text tone="pink" weight="600" style={{ fontSize: 10 }}>In use</Text>
              </View>
            ) : null}
          </View>
          <Text tone="slate" mono={Boolean(saved)} numberOfLines={2} style={{ marginTop: 2, fontSize: 12 }}>
            {saved ? `${saved.hint} · checked ${timeAgo(saved.validatedAt)}${saved.lastUsedAt ? ` · last used ${timeAgo(saved.lastUsedAt)}` : ""}` : "Not added"}
          </Text>
        </View>
        {saved ? <Switch value={saved.enabled} disabled={busy} onValueChange={(v) => void run(() => byokApi.update(info.id, { enabled: v }), v)} trackColor={{ true: t.pink, false: t.line }} thumbColor="#ffffff" accessibilityLabel={`Use my ${info.label} key`} /> : null}
      </View>
      {saved?.problem ? <Alert>{saved.problem.message}</Alert> : null}
      {error ? <Alert>{error}</Alert> : null}
      {saved && !editing ? (
        <>
          <ModelChooser saved={saved} busy={busy} onPick={(id) => void run(() => byokApi.update(info.id, { model: id }))} onRefresh={() => void run(() => byokApi.refreshModels(info.id))} />
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button title="Replace key" variant="ghost" disabled={busy} onPress={() => setEditing(true)} style={{ minHeight: 34, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} />
            <Button
              title="Delete"
              variant="ghost"
              disabled={busy}
              textStyle={{ fontSize: 12, color: t.dangerText }}
              style={{ minHeight: 34, paddingVertical: 6 }}
              onPress={() =>
                RNAlert.alert(`Delete your ${info.label} key from Codaq?`, undefined, [
                  { text: "Cancel", style: "cancel" },
                  { text: "Delete", style: "destructive", onPress: () => void run(() => byokApi.remove(info.id), false) },
                ])
              }
            />
          </View>
        </>
      ) : null}
      {editing ? (
        <>
          <PasswordInput label={`${info.label} API key`} value={apiKey} onChangeText={setApiKey} autoComplete="off" textContentType="none" importantForAutofill="no" placeholder={info.usualPrefixes?.length ? `Usually starts with ${info.usualPrefixes.join(" or ")}` : undefined} />
          <Text tone="slate" style={{ fontSize: 12, lineHeight: 18 }}>
            {info.keyHelp} New key formats work too: {info.label} checks the key, and Codaq lists the models it can use.{" "}
            <Text tone="pink" accessibilityRole="link" onPress={() => void WebBrowser.openBrowserAsync(info.keyUrl)} style={{ fontSize: 12 }}>Get a key</Text>
          </Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button
              title="Check and save"
              busy={busy}
              disabled={apiKey.trim().length < 16 || /\s/.test(apiKey.trim())}
              onPress={() =>
                void run(() => byokApi.save(info.id, apiKey.trim())).then((ok) => {
                  if (ok) {
                    setApiKey("");
                    setEditing(false);
                  }
                })
              }
              style={{ minHeight: 38, paddingVertical: 8 }}
            />
            {saved ? <Button title="Cancel" variant="ghost" disabled={busy} onPress={() => (setEditing(false), setApiKey(""))} style={{ minHeight: 38, paddingVertical: 8 }} /> : null}
          </View>
        </>
      ) : null}
    </View>
  );
}

/** Web: NotificationsSection. Email switches are on the account; the buzz is per device. */
function NotificationsSection() {
  const t = useTheme();
  const me = useMe();
  const { refresh } = useSession();
  const [buzz, setBuzz] = useAgentBuzz();
  const [prefs, setPrefs] = useState(me.notificationPrefs ?? { productEmails: true, agentRunEmail: true, recapEmail: true });
  const [error, setError] = useState<string | null>(null);
  const save = async (next: typeof prefs) => {
    const before = prefs;
    setPrefs(next);
    setError(null);
    try {
      await notificationsApi.savePrefs(next);
      await refresh();
    } catch (e) {
      setPrefs(before);
      setError(userMessage(e));
    }
  };
  const row = (title: string, description: string, value: boolean, onChange: (v: boolean) => void, opts: { disabled?: boolean; indent?: boolean } = {}) => (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16, borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft, padding: 14, marginLeft: opts.indent ? 16 : 0, opacity: opts.disabled ? 0.6 : 1 }}>
      <View style={{ flex: 1 }}>
        <Text tone="white" weight="500" style={{ fontSize: 14 }}>{title}</Text>
        <Text tone="slate" style={{ marginTop: 2, fontSize: 12, lineHeight: 17 }}>{description}</Text>
      </View>
      <Switch value={value} disabled={opts.disabled} onValueChange={onChange} trackColor={{ true: t.pink, false: t.line }} thumbColor="#ffffff" accessibilityLabel={title} />
    </View>
  );
  return (
    <>
      <Panel title="Agent notifications" description="On this device.">
        {row("Vibrate when Codaq needs you", "Buzz when the agent asks a question or needs your permission while you're in the chat.", buzz, setBuzz)}
      </Panel>
      <Panel title="Email notifications" description={`Sent to ${me.email}. Security, sign-in and billing emails are always sent.`}>
        {error ? <Alert>{error}</Alert> : null}
        {row("Product emails", "Your app's build status, recaps and other product updates.", prefs.productEmails, (v) => void save({ ...prefs, productEmails: v }))}
        {row("Agent run complete", "Email me when the agent finishes working on my app, so I can come back and see what was built.", prefs.productEmails && prefs.agentRunEmail, (v) => void save({ ...prefs, agentRunEmail: v }), { disabled: !prefs.productEmails, indent: true })}
        {row("Recap of recent work", "A short email every Sunday with what you built and ideas for next steps.", prefs.productEmails && prefs.recapEmail, (v) => void save({ ...prefs, recapEmail: v }), { disabled: !prefs.productEmails, indent: true })}
      </Panel>
    </>
  );
}

function DataSection() {
  const t = useTheme();
  const me = useMe();
  const { signOut } = useSession();
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renewal, setRenewal] = useState<{ planName: string; renewsOn: string } | null>(null);
  const [cancelRenewal, setCancelRenewal] = useState(false);
  const matches = typed.trim().toLowerCase() === me.email.toLowerCase();

  // Closing an account doesn't cancel a renewing plan by itself (server rule), so say so.
  useEffect(() => {
    if (!deleting) return;
    accountApi
      .billing()
      .then(({ subscription: s }) => {
        if (s && (s.status === "active" || s.status === "past_due") && !s.cancelAtPeriodEnd) setRenewal({ planName: s.planName, renewsOn: new Date(s.currentPeriodEnd).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }) });
      })
      .catch(() => undefined);
  }, [deleting]);

  const del = async () => {
    setBusy(true);
    setError(null);
    try {
      await accountApi.deleteAccount(typed.trim().toLowerCase(), cancelRenewal);
      await signOut();
    } catch (e) {
      setError(userMessage(e));
      setBusy(false);
    }
  };

  const legal: [LegalSlug, string][] = [
    ["terms", "Terms of Service"],
    ["privacy", "Privacy Policy"],
    ["ai", "AI Usage and Disclaimer"],
    ["acceptable-use", "Acceptable Use Policy"],
    ["billing", "Billing, Subscription and Refund Policy"],
  ];
  return (
    <>
      <ExportAppsPanel />
      <Panel title="Legal">
        <View>
          {legal.map(([slug, title], i) => (
            <Pressable key={slug} accessibilityRole="link" onPress={() => void openLegal(slug)} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderTopColor: t.lineSoft }}>
              <Text tone="white" style={{ fontSize: 14 }}>{title}</Text>
              <ExternalLink size={14} color={t.slate} />
            </Pressable>
          ))}
        </View>
      </Panel>
      <Panel
        danger
        title="Delete account"
        description="Your account is closed now and permanently deleted after a short grace period, with your projects, published apps, databases and files."
        footer={!deleting ? <Button title="Delete account…" variant="outline" onPress={() => setDeleting(true)} style={{ minHeight: 38, paddingVertical: 8, borderColor: `${t.danger}66` }} textStyle={{ color: t.danger }} /> : undefined}
      >
        {deleting ? (
          <>
            {error ? <Alert>{error}</Alert> : null}
            {renewal ? (
              <View style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.obsidian, padding: 14, gap: 10 }}>
                <Text style={{ fontSize: 14, lineHeight: 20 }}>
                  Your <Text tone="white" style={{ fontSize: 14 }}>{renewal.planName}</Text> plan renews on {renewal.renewsOn}. Closing your account doesn&apos;t cancel it: your card is still charged unless you cancel renewal.
                </Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <Switch value={cancelRenewal} onValueChange={setCancelRenewal} trackColor={{ true: t.pink, false: t.line }} thumbColor="#ffffff" accessibilityLabel="Cancel my plan's renewal too" />
                  <Text tone="white" style={{ flex: 1, fontSize: 14 }}>Cancel my plan&apos;s renewal too</Text>
                </View>
              </View>
            ) : null}
            <Input label={`Type ${me.email} to confirm`} value={typed} onChangeText={setTyped} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" />
            <Button title="Delete my account" variant="danger" busy={busy} disabled={!matches} onPress={() => void del()} />
            <Button title="Cancel" variant="ghost" onPress={() => (setDeleting(false), setTyped(""))} />
          </>
        ) : null}
      </Panel>
    </>
  );
}

const PAGES: Record<string, () => React.ReactElement> = {
  profile: ProfileSection,
  account: AccountSection,
  security: SecuritySection,
  appearance: AppearanceSection,
  agent: AgentSection,
  notifications: NotificationsSection,
  api: ApiIntegrationSection,
  billing: UsageSection,
  data: DataSection,
};

export default function SettingsSection() {
  const { section } = useLocalSearchParams<{ section: string }>();
  const item = SECTIONS.flatMap((s) => s.items).find((i) => i.id === section);
  const Page = PAGES[section ?? ""];
  if (!item || !Page) return <Redirect href="/settings" />;
  return (
    <SettingsPage title={item.label} description={item.description}>
      <Page />
    </SettingsPage>
  );
}
