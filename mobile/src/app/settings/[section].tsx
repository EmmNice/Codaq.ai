import * as Clipboard from "expo-clipboard";
import { Redirect, router, useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Check, Copy, ExternalLink, RefreshCw, Search } from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Share, View, ScrollView, TextInput } from "react-native";
import { formatUsd } from "@codaq/core";
import { getAppConfig, useAppConfig } from "@/lib/app-config";
import { Panel, Row, SettingsPage } from "@/components/settings-ui";
import { Alert, Button, Input, PasswordInput, Spinner, Text, Toggle } from "@/components/ui";
import { accountApi, api } from "@/lib/api";
import { changePassword } from "@/lib/auth";
import { config } from "@/lib/config";
import { userMessage } from "@/lib/errors";
import { openLegal, type LegalSlug } from "@/lib/legal";
import { useAutoPreview, usePlanDefault, useAutonomy, useModelChoice, useSendBehavior } from "@/lib/prefs";
import { useMe, useSession } from "@/lib/session";
import { fonts, radius, useTheme } from "@/lib/theme";
import { timeAgo } from "@/lib/time";
import { byokApi, refreshByok, type ByokKey, type ByokModel, type ByokProviderInfo } from "@/lib/byok";
import { notificationsApi, useAgentBuzz } from "@/lib/notifications";
import { SECTIONS } from "@/lib/settings-sections";
import { showDialog } from "@/components/dialog";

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

  // A new username is a public identity change: say what happens before doing it.
  const confirmSave = () => {
    if (!(changed && handle && me.username)) return void save();
    showDialog(
      "Change your username?",
      `@${me.username} → @${handle}\n\nLinks and invites that use @${me.username} will stop working, and someone else can take it.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Change username", onPress: () => void save() },
      ],
    );
  };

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
      footer={<Button title="Save changes" busy={busy} disabled={!dirty || !usernameOk} onPress={confirmSave} style={{ minHeight: 38, paddingVertical: 8 }} />}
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

/** Everyone: what a message sent mid-task does, and whether Preview opens by itself. */
function WorkingPrefs() {
  const t = useTheme();
  const [send, setSend] = useSendBehavior();
  const [autoPreview, setAutoPreview] = useAutoPreview();
  const opts = [
    { id: "steer" as const, title: "Steer", body: "Codaq takes it into account in the task it's working on." },
    { id: "queue" as const, title: "Queue", body: "It waits and runs as the next task when this one finishes." },
  ];
  return (
    <>
      <Panel title="Messages while Codaq works" description="What happens when you send a message before the current task is done.">
        <View accessibilityRole="radiogroup" style={{ gap: 8 }}>
          {opts.map((o) => {
            const on = send === o.id;
            return (
              <Pressable key={o.id} testID={`send-${o.id}`} accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={() => setSend(o.id)} style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: on ? `${t.pink}99` : t.line, backgroundColor: on ? t.pinkTint : t.obsidian, padding: 14, gap: 4 }}>
                <Text tone="white" weight="500" style={{ fontSize: 14 }}>{o.title}</Text>
                <Text tone="slate" style={{ fontSize: 12, lineHeight: 18 }}>{o.body}</Text>
              </Pressable>
            );
          })}
        </View>
      </Panel>
      <Panel title="Preview" description="Show the app by itself when a build finishes.">
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text tone="white" style={{ fontSize: 14 }}>Open Preview automatically</Text>
          <Toggle value={autoPreview} onValueChange={setAutoPreview} accessibilityLabel="Open Preview automatically" />
        </View>
      </Panel>
    </>
  );
}

function AgentSection() {
  return (
    <>
      <AgentModes />
      <WorkingPrefs />
    </>
  );
}

function AgentModes() {
  const t = useTheme();
  const me = useMe();
  const [autonomy, setAutonomy] = useAutonomy();
  const [planDefault, setPlanDefault] = usePlanDefault();
  const canBuild = me.limits?.agent !== false;
  const paid = me.plan !== "FREE";
  // The AI mode is chosen in the chat's prompt box; Settings holds how the agent works.
  if (!canBuild || !paid)
    return (
      <Panel title="How Codaq works" description="Ask first or Autonomous, and Plan mode, are included in the paid plans.">
        <Text style={{ fontSize: 13, lineHeight: 19 }}>{!canBuild ? "Your plan includes AI chat only." : "On Free, Codaq asks before sensitive steps and builds straight away."}</Text>
      </Panel>
    );
  const options = [
    { id: "ask" as const, title: "Ask first", body: "Codaq stops and asks before sensitive steps: deleting files, adding packages, running risky commands." },
    { id: "auto" as const, title: "Autonomous", body: "Codaq works through the whole task without stopping. You can still message it while it works." },
  ];
  return (
    <>
      <Panel title="How Codaq works" description="Applies to every project on this phone.">
        <View accessibilityRole="radiogroup" style={{ gap: 8 }}>
          {options.map((o) => {
            const on = autonomy === o.id;
            return (
              <Pressable
                key={o.id}
                testID={`autonomy-${o.id}`}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                onPress={() => setAutonomy(o.id)}
                style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: on ? `${t.pink}99` : t.line, backgroundColor: on ? t.pinkTint : t.obsidian, padding: 14, gap: 4 }}
              >
                <Text tone="white" weight="500" style={{ fontSize: 14 }}>{o.title}</Text>
                <Text tone="slate" style={{ fontSize: 12, lineHeight: 18 }}>{o.body}</Text>
              </Pressable>
            );
          })}
        </View>
      </Panel>
      <Panel title="Plan mode" description="Codaq writes a plan for you to review before it builds. Tap Build this plan to go ahead, or turn Plan off in the chat box for one message.">
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text tone="white" style={{ fontSize: 14 }}>{planDefault ? "On by default" : "Off by default"}</Text>
          <Toggle value={planDefault} onValueChange={setPlanDefault} accessibilityLabel="Plan mode by default" />
        </View>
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
        } else if (r.status === "pending") setNotice("Your export is still being prepared. You'll get a notification (and an email) when it's ready.");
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
            <Toggle value={freeOnly} onValueChange={setFreeOnly} trackColor={{ true: t.pink, false: t.line }} thumbColor="#ffffff" accessibilityLabel="Free models only" />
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
        {saved ? <Toggle value={saved.enabled} disabled={busy} onValueChange={(v) => void run(() => byokApi.update(info.id, { enabled: v }), v)} trackColor={{ true: t.pink, false: t.line }} thumbColor="#ffffff" accessibilityLabel={`Use my ${info.label} key`} /> : null}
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
                showDialog(`Delete your ${info.label} key from Codaq?`, undefined, [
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
      <Toggle value={value} disabled={opts.disabled} onValueChange={onChange} trackColor={{ true: t.pink, false: t.line }} thumbColor="#ffffff" accessibilityLabel={title} />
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
                  <Toggle value={cancelRenewal} onValueChange={setCancelRenewal} trackColor={{ true: t.pink, false: t.line }} thumbColor="#ffffff" accessibilityLabel="Cancel my plan's renewal too" />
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

interface ReferralDashboard {
  welcome: { status: ReferralStatus; statusText: string; rewardMicro: number } | null;
  code: string;
  link: string;
  rewardMicro: number;
  totals: { signups: number; pending: number; active: number; pendingMicro: number; earnedMicro: number };
  referrals: { email: string; status: ReferralStatus; statusText: string; joinedAt: string; activatedAt: string | null }[];
}
type ReferralStatus = "pending" | "review" | "active" | "rejected" | "revoked";
const REFERRAL_LABEL: Record<ReferralStatus, { label: string; tone: "warning" | "success" | "slate" | "danger" }> = {
  pending: { label: "Pending", tone: "warning" },
  review: { label: "Checking", tone: "warning" },
  active: { label: "Credit added", tone: "success" },
  rejected: { label: "Not eligible", tone: "slate" },
  revoked: { label: "Removed", tone: "danger" },
};
const usd0 = (micro: number) => `$${Math.round(micro / 1e6)}`;

function ReferralsSection() {
  const t = useTheme();
  const [data, setData] = useState<ReferralDashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    api<ReferralDashboard>("/me/referrals").then(setData, (e) => setError(userMessage(e)));
  }, []);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Spinner />;
  const reward = usd0(data.rewardMicro);
  return (
    <>
      {data.welcome ? (
        <Panel title="Your welcome reward" description={`You joined with a friend's link, so ${reward} in building credit is waiting for you. It activates when you subscribe to a paid plan.`}>
          <Text tone={REFERRAL_LABEL[data.welcome.status].tone} weight="600" style={{ fontSize: 14 }}>{REFERRAL_LABEL[data.welcome.status].label}</Text>
          <Text tone="slate2" style={{ marginTop: 4, fontSize: 14 }}>{data.welcome.statusText}</Text>
        </Panel>
      ) : null}
      <Panel title="Your referral link" description={`Each friend who joins with it gets ${reward} when they subscribe. You get ${reward} once they've subscribed and you're on a paid plan too.`}>
        <View style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.obsidian, padding: 12 }}>
          <Text tone="white" selectable style={{ fontFamily: fonts.mono, fontSize: 13 }}>{data.link}</Text>
        </View>
        <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>
          <Button
            title={copied ? "Copied" : "Copy link"}
            variant="outline"
            icon={copied ? <Check size={14} color={t.white} /> : <Copy size={14} color={t.white} />}
            onPress={async () => {
              await Clipboard.setStringAsync(data.link);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
            style={{ flex: 1 }}
          />
          <Button
            title="Share"
            onPress={() => void Share.share({ message: `Build apps with AI on Codaq. Join with my link and get ${reward} in building credit when you subscribe: ${data.link}` })}
            style={{ flex: 1 }}
          />
        </View>
      </Panel>
      <Panel title="Your referrals">
        <Row label="Sign-ups">{String(data.totals.signups)}</Row>
        <Row label="Pending">{`${data.totals.pending} (${usd0(data.totals.pendingMicro)})`}</Row>
        <Row label="Activated">{String(data.totals.active)}</Row>
        <Row label="Credit earned" last={data.referrals.length === 0}>{usd0(data.totals.earnedMicro)}</Row>
        {data.referrals.map((r, i) => (
          <Row key={i} label={r.email} last={i === data.referrals.length - 1}>
            <Text tone={REFERRAL_LABEL[r.status].tone} style={{ fontSize: 14 }}>{`${REFERRAL_LABEL[r.status].label} · ${timeAgo(r.activatedAt ?? r.joinedAt)}`}</Text>
          </Row>
        ))}
      </Panel>
      <Panel title="How it works">
        <Text tone="slate2" style={{ fontSize: 14, lineHeight: 21 }}>
          {`• Each friend who signs up with your link gets ${reward} when they subscribe to a paid plan.\n• You get ${reward} for that friend once they've paid and you're on a paid plan too. If you already pay, yours activates as soon as they pay.\n• The credit is for building on Codaq. It isn't paid out as cash and stays when your plan renews.\n• If a payment that unlocked a reward is refunded or disputed, that reward is removed. Referring yourself isn't allowed.`}
        </Text>
      </Panel>
    </>
  );
}

interface SpendingStatus {
  enabled: boolean;
  capMicro: number | null;
  usedMicro: number;
  remainingMicro: number | null;
  paused: boolean;
  warnAtPct: number[];
  maxConcurrent: number | null;
  planMaxConcurrent: number;
  resetsAt: string;
  options: { presetsUsd: number[]; minUsd: number; maxUsd: number; allowCustom: boolean; maxWarnings: number };
}

function SpendingSection() {
  const t = useTheme();
  const [st, setSt] = useState<SpendingStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState("none");
  const [custom, setCustom] = useState("");
  const [warn, setWarn] = useState("");
  const [conc, setConc] = useState<number | null>(null);
  useEffect(() => {
    api<SpendingStatus>("/me/spending").then((s) => {
      setSt(s);
      const usd = s.capMicro ? s.capMicro / 1e6 : null;
      setChoice(usd === null ? "none" : s.options.presetsUsd.includes(usd) ? String(usd) : "custom");
      setCustom(usd !== null && !s.options.presetsUsd.includes(usd) ? String(usd) : "");
      setWarn(s.warnAtPct.join(", "));
      setConc(s.maxConcurrent);
    }, (e) => setError(userMessage(e)));
  }, []);
  if (!st) return error ? <Alert>{error}</Alert> : <Spinner />;
  if (!st.enabled) return <Text tone="slate">{"Spending limits aren't available right now."}</Text>;
  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const capUsd = choice === "none" ? null : choice === "custom" ? Number(custom) : Number(choice);
      const warnAtPct = warn.split(",").map((x) => Math.round(Number(x.trim()))).filter((x) => x >= 1 && x <= 100);
      setSt(await api<SpendingStatus>("/me/spending", { method: "PUT", body: { capUsd, warnAtPct, maxConcurrent: conc } }));
      setSaved(true);
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const pct = st.capMicro ? Math.min(100, Math.round((st.usedMicro / st.capMicro) * 100)) : 0;
  const chip = (id: string, label: string, on: boolean, press: () => void) => (
    <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={press} style={{ borderRadius: radius.full, borderWidth: 1, borderColor: on ? t.pink : t.line, backgroundColor: on ? t.pinkTint : "transparent", paddingHorizontal: 14, paddingVertical: 7 }}>
      <Text tone={on ? "white" : "slate2"} style={{ fontSize: 14 }}>{label}</Text>
    </Pressable>
  );
  return (
    <>
      <Panel title="This month" description="The most you want to spend on AI building each month. When it's reached, new AI tasks pause until you raise it or the month resets. Free security fixes don't count.">
        <Row label="Used">{`${formatUsd(st.usedMicro)}${st.capMicro ? ` of ${formatUsd(st.capMicro)}` : ""}`}</Row>
        {st.capMicro ? (
          <View style={{ height: 8, borderRadius: 4, backgroundColor: t.fill, overflow: "hidden", marginTop: 8 }}>
            <View style={{ width: `${pct}%`, height: "100%", backgroundColor: st.paused ? t.danger : pct >= 80 ? t.warning : t.pink }} />
          </View>
        ) : null}
        <Row label={st.paused ? "Limit reached" : "Left"} last>{st.capMicro ? `${st.paused ? "New AI tasks are paused. " : formatUsd(st.remainingMicro ?? 0) + ". "}Resets ${new Date(st.resetsAt).toLocaleDateString()}.` : "No limit set"}</Row>
      </Panel>
      <Panel title="Monthly limit">
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {chip("none", "No limit", choice === "none", () => setChoice("none"))}
          {st.options.presetsUsd.map((p) => chip(String(p), `$${p}`, choice === String(p), () => setChoice(String(p))))}
          {st.options.allowCustom ? chip("custom", "Custom", choice === "custom", () => setChoice("custom")) : null}
        </View>
        {choice === "custom" ? <Input label={`Amount in USD ($${st.options.minUsd}–$${st.options.maxUsd})`} value={custom} onChangeText={setCustom} keyboardType="decimal-pad" /> : null}
        <Input label={`Warn me at (% of the limit, up to ${st.options.maxWarnings})`} value={warn} onChangeText={setWarn} placeholder="50, 80, 100" keyboardType="numbers-and-punctuation" />
        <Text tone="slate" style={{ fontSize: 13, marginTop: 4 }}>{`Tasks at once (your plan allows ${st.planMaxConcurrent})`}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 6 }}>
          {chip("max", "Plan maximum", conc === null, () => setConc(null))}
          {Array.from({ length: st.planMaxConcurrent }, (_, i) => i + 1).map((n) => chip(`c${n}`, String(n), conc === n, () => setConc(n)))}
        </View>
        {error ? <Alert>{error}</Alert> : null}
        {saved ? <Text tone="success" style={{ fontSize: 14 }}>Saved.</Text> : null}
        <Button title="Save limit" busy={busy} onPress={() => void save()} style={{ marginTop: 8 }} />
      </Panel>
    </>
  );
}

const PAGES: Record<string, () => React.ReactElement> = {
  profile: ProfileSection,
  spending: SpendingSection,
  referrals: ReferralsSection,
  account: AccountSection,
  security: SecuritySection,
  agent: AgentSection,
  notifications: NotificationsSection,
  api: ApiIntegrationSection,
  data: DataSection,
};

export default function SettingsSection() {
  const { section } = useLocalSearchParams<{ section: string }>();
  // Pages that moved out of Settings (the sidebar has them): old links and notifications forward.
  const moved: Record<string, "/plans" | "/integrations" | "/settings"> = { billing: "/plans", usage: "/plans", connections: "/integrations", appearance: "/settings" };
  if (section && moved[section]) return <Redirect href={moved[section]} />;
  const item = SECTIONS.flatMap((s) => s.items).find((i) => i.id === section);
  const Page = PAGES[section ?? ""];
  if (!item || !Page) return <Redirect href="/settings" />;
  return (
    <SettingsPage title={item.label} description={item.description}>
      <Page />
    </SettingsPage>
  );
}
