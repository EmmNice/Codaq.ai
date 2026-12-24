import { TICKET_CATEGORIES } from "@codaq/core";
import { router, useLocalSearchParams } from "expo-router";
import { ArrowLeft, Bug, CheckCircle2, LifeBuoy, MessageSquare, Plus, Send } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { LiveChat } from "@/components/live-chat";
import { Page } from "@/components/page";
import { Alert, Button, Card, Input, Text } from "@/components/ui";
import { api } from "@/lib/api";
import { appVersion } from "@/lib/app-config";
import { hardwareKind } from "@/lib/device";
import { userMessage } from "@/lib/errors";
import { useSession } from "@/lib/session";
import { radius, useTheme, type Palette } from "@/lib/theme";
import { timeAgo } from "@/lib/time";

/**
 * Help & support in the app (port of apps/web/src/app/(app)/support/page.tsx): the list of
 * requests, a new request, and each request's thread with Codaq's team. Views are routes
 * (/support, /support?new=bug, /support?t=<id>) so the Back button returns to the list.
 */
type TicketStatus = "open" | "pending_customer" | "resolved" | "closed";
interface SupportTicket {
  id: string;
  ref: string;
  subject: string;
  category: string;
  priority: string;
  status: TicketStatus;
  projectId?: string;
  createdAt: string;
  updatedAt: string;
}
interface SupportMessage {
  id: string;
  author: "customer" | "staff";
  authorName?: string;
  body: string;
  createdAt: string;
}
type Thread = { ticket: SupportTicket; messages: SupportMessage[] };

const supportApi = {
  list: () => api<{ tickets: SupportTicket[]; categories: Record<string, string> }>("/support/tickets"),
  create: (body: { subject: string; body: string; category: string; priority: string; projectId?: string; context?: string }) => api<{ ticket: SupportTicket }>("/support/tickets", { body }),
  get: (id: string) => api<Thread>(`/support/tickets/${encodeURIComponent(id)}`),
  reply: (id: string, body: string) => api<Thread>(`/support/tickets/${encodeURIComponent(id)}/messages`, { body: { body } }),
  setStatus: (id: string, status: "closed") => api<Thread>(`/support/tickets/${encodeURIComponent(id)}/status`, { body: { status } }),
};

function statusStyle(s: TicketStatus, t: Palette) {
  return {
    open: { label: "Waiting on Codaq", color: t.pink, bg: t.pinkTint },
    pending_customer: { label: "Replied — your turn", color: t.success, bg: `${t.success}26` },
    resolved: { label: "Resolved", color: t.slate2, bg: t.fill },
    closed: { label: "Closed", color: t.slate, bg: t.fill },
  }[s];
}

function StatusPill({ status }: { status: TicketStatus }) {
  const t = useTheme();
  const s = statusStyle(status, t);
  return (
    <View style={{ borderRadius: radius.full, backgroundColor: s.bg, paddingHorizontal: 10, paddingVertical: 3, alignSelf: "flex-start" }}>
      <Text weight="500" style={{ color: s.color, fontSize: 11 }}>{s.label}</Text>
    </View>
  );
}

/** A row of choice pills (category, urgency, project). */
function Choices<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  const t = useTheme();
  return (
    <View style={{ gap: 8 }}>
      <Text weight="500" style={{ fontSize: 14 }}>{label}</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {options.map((o) => {
          const on = o.value === value;
          return (
            <Pressable
              key={o.value}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              onPress={() => onChange(o.value)}
              style={{ borderRadius: radius.full, borderWidth: 1, borderColor: on ? `${t.pink}99` : t.line, backgroundColor: on ? t.pinkTint : t.charcoal, paddingHorizontal: 12, paddingVertical: 7 }}
            >
              <Text tone={on ? "white" : "slate2"} style={{ fontSize: 13 }}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function BackLink() {
  const t = useTheme();
  return (
    <Pressable accessibilityRole="link" onPress={() => (router.canGoBack() ? router.back() : router.replace("/support"))} hitSlop={8} style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start" }}>
      <ArrowLeft size={16} color={t.slate} />
      <Text tone="slate" style={{ fontSize: 14 }}>All requests</Text>
    </Pressable>
  );
}

export default function SupportScreen() {
  const params = useLocalSearchParams<{ t?: string; new?: string; project?: string }>();
  if (params.t) return <TicketThread id={params.t} />;
  if (params.new) return <NewTicket initialCategory={params.new} initialProject={params.project ?? ""} />;
  return <TicketList />;
}

function TicketList() {
  const t = useTheme();
  const [tickets, setTickets] = useState<SupportTicket[] | null>(null);
  const [categories, setCategories] = useState<Record<string, string>>({ ...TICKET_CATEGORIES });
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await supportApi.list();
      setTickets(r.tickets);
      setCategories(r.categories);
      setError(null);
    } catch (e) {
      setError(userMessage(e));
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is only set after the request resolves
    void load();
  }, [load]);
  const newRequest = (category = "bug") => router.push({ pathname: "/support", params: { new: category } });
  return (
    <Page title="Help & support" subtitle="Report a bug or ask our team anything. We reply by email and here." onRefresh={load}>
      <LiveChat />
      <Button testID="support-new" title="New request" icon={<Plus size={16} color="#ffffff" />} onPress={() => newRequest("other")} style={{ alignSelf: "flex-start" }} />
      {error ? <Alert>{error}</Alert> : null}
      {tickets === null && !error ? (
        <Text tone="slate" style={{ fontSize: 14 }}>Loading…</Text>
      ) : tickets && tickets.length === 0 ? (
        <View style={{ alignItems: "center", gap: 12, borderRadius: radius["2xl"], borderWidth: 1, borderStyle: "dashed", borderColor: t.line, padding: 32 }}>
          <LifeBuoy size={28} color={t.pink} />
          <Text tone="slate" style={{ fontSize: 14, lineHeight: 20, textAlign: "center" }}>No requests yet. If something isn&apos;t working, let us know — we read every report.</Text>
          <Button title="Report a bug" variant="outline" icon={<Bug size={16} color={t.white} />} onPress={() => newRequest("bug")} />
        </View>
      ) : (
        (tickets ?? []).map((tk) => (
          <Pressable key={tk.id} testID={`ticket-${tk.id}`} accessibilityRole="button" onPress={() => router.push({ pathname: "/support", params: { t: tk.id } })}>
            {({ pressed }) => (
              <Card style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 16, borderColor: pressed ? `${t.pink}66` : undefined }}>
                <MessageSquare size={20} color={t.slate} />
                <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
                  <Text tone="white" weight="500" numberOfLines={1} style={{ fontSize: 15 }}>{tk.subject}</Text>
                  <Text tone="slate" numberOfLines={1} style={{ fontSize: 12 }}>
                    #{tk.ref} · {categories[tk.category] ?? tk.category} · updated {timeAgo(tk.updatedAt)}
                  </Text>
                  <StatusPill status={tk.status} />
                </View>
              </Card>
            )}
          </Pressable>
        ))
      )}
    </Page>
  );
}

function NewTicket({ initialCategory, initialProject }: { initialCategory: string; initialProject: string }) {
  const { projects } = useSession();
  const [category, setCategory] = useState(initialCategory in TICKET_CATEGORIES ? initialCategory : "bug");
  const [projectId, setProjectId] = useState(initialProject);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState<"low" | "normal" | "high">("normal");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isBug = category === "bug" || category === "build";
  const submit = async () => {
    setError(null);
    if (subject.trim().length < 4) return setError("Give your request a short title (at least 4 characters).");
    if (body.trim().length < 10) return setError(isBug ? "Describe what happened and what you expected (at least 10 characters)." : "Tell us a bit more (at least 10 characters).");
    setBusy(true);
    try {
      // Bug reports carry the app version and device type for our team (nothing else).
      const context = isBug ? [`app: Codaq ${appVersion} (${Platform.OS} ${String(Platform.Version)})`, `device: ${hardwareKind()}`, `time: ${new Date().toISOString()}`].join("\n") : undefined;
      const r = await supportApi.create({ subject: subject.trim(), body: body.trim(), category, priority, projectId: projectId || undefined, context });
      router.replace({ pathname: "/support", params: { t: r.ticket.id } });
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const recent = projects.slice(0, 6);
  return (
    <Page title={isBug ? "Report a bug" : "Contact support"} subtitle="Our team will reply by email and in this thread. Never include passwords or API keys.">
      <BackLink />
      {error ? <Alert>{error}</Alert> : null}
      <Choices label="What is it about?" value={category} onChange={setCategory} options={Object.entries(TICKET_CATEGORIES).map(([value, label]) => ({ value, label }))} />
      {recent.length ? (
        <Choices label="Which project? (optional)" value={projectId} onChange={setProjectId} options={[{ value: "", label: "None" }, ...recent.map((p) => ({ value: p.projectId, label: p.name.length > 28 ? `${p.name.slice(0, 27)}…` : p.name }))]} />
      ) : null}
      <Input testID="support-subject" label="Title" value={subject} onChangeText={setSubject} maxLength={140} placeholder={isBug ? "e.g. Preview stays blank after a build" : "A short summary"} />
      <Input
        testID="support-body"
        label={isBug ? "What happened, and what did you expect?" : "Details"}
        value={body}
        onChangeText={setBody}
        maxLength={8000}
        multiline
        textAlignVertical="top"
        placeholder={isBug ? "1. What I did…\n2. What happened…\n3. What I expected…" : "Tell us what you need."}
        style={{ minHeight: 150 }}
      />
      <Choices
        label="Urgency"
        value={priority}
        onChange={setPriority}
        options={[
          { value: "low", label: "Low" },
          { value: "normal", label: "Normal" },
          { value: "high", label: "High — I'm blocked" },
        ]}
      />
      <Button testID="support-send" title={busy ? "Sending…" : "Send request"} busy={busy} icon={<Send size={16} color="#ffffff" />} onPress={() => void submit()} />
      {isBug ? <Text tone="slate" style={{ fontSize: 12 }}>To help us reproduce it, your app version and device type are attached for our team (nothing else).</Text> : null}
    </Page>
  );
}

function TicketThread({ id }: { id: string }) {
  const t = useTheme();
  const [data, setData] = useState<Thread | null>(null);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => supportApi.get(id).then(setData, (e: unknown) => setError(userMessage(e))), [id]);
  useEffect(() => {
    void load();
  }, [load]);
  const run = async (fn: () => Promise<Thread>, after?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      setData(await fn());
      after?.();
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (!data)
    return (
      <Page title="Request">
        <BackLink />
        {error ? <Alert>{error}</Alert> : <Text tone="slate">Loading…</Text>}
      </Page>
    );
  const tk = data.ticket;
  const label = TICKET_CATEGORIES[tk.category as keyof typeof TICKET_CATEGORIES] ?? tk.category;
  return (
    <Page title={tk.subject} subtitle={`#${tk.ref} · ${label} · opened ${timeAgo(tk.createdAt)}`} onRefresh={load}>
      <BackLink />
      <StatusPill status={tk.status} />
      {data.messages.map((m) => {
        const staff = m.author === "staff";
        return (
          <View key={m.id} style={{ borderRadius: radius["2xl"], borderWidth: 1, borderColor: staff ? `${t.pink}4d` : t.line, backgroundColor: staff ? t.pinkTint : t.fill, padding: 16, gap: 8 }}>
            <Text tone="slate" style={{ fontSize: 12 }}>
              <Text tone={staff ? "pink" : "white"} weight="600" style={{ fontSize: 12 }}>{staff ? m.authorName || "Codaq Support" : "You"}</Text> · {timeAgo(m.createdAt)}
            </Text>
            <Text selectable style={{ fontSize: 14, lineHeight: 21 }}>{m.body}</Text>
          </View>
        );
      })}
      {error ? <Alert>{error}</Alert> : null}
      {tk.status === "closed" || tk.status === "resolved" ? (
        <Card style={{ gap: 12, padding: 16 }}>
          <Text tone="slate" style={{ fontSize: 14 }}>This request is {tk.status}, so it can&apos;t be replied to or reopened. Still need help? Start a new request.</Text>
          <Button title="New request" variant="outline" onPress={() => router.replace("/support")} style={{ alignSelf: "flex-start" }} />
        </Card>
      ) : (
        <Card style={{ padding: 16, gap: 12 }}>
          <Input testID="support-reply" value={reply} onChangeText={setReply} maxLength={8000} multiline textAlignVertical="top" placeholder="Add a reply…" style={{ minHeight: 110 }} />
          <Button testID="support-reply-send" title="Send reply" busy={busy} disabled={!reply.trim()} icon={<Send size={16} color="#ffffff" />} onPress={() => void run(() => supportApi.reply(id, reply.trim()), () => setReply(""))} />
          <Button
            title="My issue is solved — close"
            variant="ghost"
            disabled={busy}
            icon={<CheckCircle2 size={16} color={t.slate2} />}
            onPress={() => void run(() => supportApi.setStatus(id, "closed"))}
          />
        </Card>
      )}
    </Page>
  );
}
