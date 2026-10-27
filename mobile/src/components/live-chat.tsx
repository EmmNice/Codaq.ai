import * as WebBrowser from "expo-web-browser";
import { ArrowUp, Lock } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, AppState, Pressable, TextInput, View } from "react-native";
import { api } from "@/lib/api";
import { config } from "@/lib/config";
import { userMessage } from "@/lib/errors";
import { fonts, radius, useTheme } from "@/lib/theme";
import { timeAgo } from "@/lib/time";
import { Button, Card, Text } from "./ui";

interface LiveMessage {
  id: string;
  author: "customer" | "staff";
  authorName: string;
  body: string;
  createdAt: string;
}
interface LiveState {
  available: boolean;
  chat: { ticket: { id: string; ref: string }; messages: LiveMessage[]; agent?: { firstName: string } | null } | null;
}

/** Live chat with the Codaq team (paid plans; the server enforces it). Replies appear within seconds. */
export function LiveChat() {
  const t = useTheme();
  const [state, setState] = useState<LiveState | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  // A failed poll clears itself on the next good one; a failed send stays until the next send.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<LiveState>("/support/live").then((s) => { setState(s); setLoadError(null); }, (e: unknown) => setLoadError(userMessage(e))), []);
  useEffect(() => {
    void load();
  }, [load]);
  const open = Boolean(state?.chat);
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => AppState.currentState === "active" && void load(), 3000);
    return () => clearInterval(timer);
  }, [open, load]);
  const send = async () => {
    const body = text.trim();
    if (!body) return;
    setBusy(true);
    setError(null);
    try {
      const chat = await api<LiveState["chat"]>("/support/live", { body: { body } });
      setState((s) => ({ available: true, chat: chat ?? s?.chat ?? null }));
      setText("");
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (!state) return null;
  if (!state.available)
    return (
      <Card style={{ padding: 16, gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Lock size={18} color={t.pink} />
          <Text tone="white" weight="500" style={{ fontSize: 15 }}>Live chat with our team</Text>
        </View>
        <Text tone="slate" style={{ fontSize: 13, lineHeight: 19 }}>Talk to a real person in real time. Included in the paid plans.</Text>
        {config.purchaseLinks ? <Button title="Upgrade" onPress={() => void WebBrowser.openBrowserAsync(`${config.siteUrl}/billing`)} style={{ alignSelf: "flex-start" }} /> : null}
      </Card>
    );
  return (
    <Card style={{ padding: 0, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, borderBottomWidth: 1, borderBottomColor: t.lineSoft, paddingHorizontal: 16, paddingVertical: 12 }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: t.success }} />
        <Text tone="white" weight="500" style={{ fontSize: 15 }}>Live chat</Text>
        <Text tone="slate" numberOfLines={1} style={{ fontSize: 12, flex: 1 }}>
          {state.chat?.agent ? `${state.chat.agent.firstName} from the Codaq team is helping you` : state.chat ? "Waiting for the next available person…" : "A person from the team replies here"}
        </Text>
      </View>
      <View style={{ padding: 16, gap: 10 }}>
        {!state.chat ? <Text tone="slate" style={{ fontSize: 13 }}>Say hello, tell us what you need, and we&apos;ll reply right here.</Text> : null}
        {state.chat?.messages.slice(-30).map((m) => {
          const mine = m.author === "customer";
          return (
            <View key={m.id} style={{ alignItems: mine ? "flex-end" : "flex-start", gap: 2 }}>
              {!mine ? <Text tone="slate2" style={{ fontSize: 11 }}>{staffFirst(m.authorName)} · Codaq team</Text> : null}
              <View style={{ maxWidth: "85%", borderRadius: radius["2xl"], paddingHorizontal: 12, paddingVertical: 8, backgroundColor: mine ? t.pinkTint : t.fill, borderWidth: mine ? 0 : 1, borderColor: t.line }}>
                <Text selectable tone={mine ? "white" : "slate2"} style={{ fontSize: 14, lineHeight: 20 }}>{m.body}</Text>
              </View>
              <Text tone="slate" style={{ fontSize: 11 }}>{mine ? "You · " : ""}{timeAgo(m.createdAt)}</Text>
            </View>
          );
        })}
        {error ?? loadError ? <Text tone="danger" style={{ fontSize: 13 }}>{error ?? loadError}</Text> : null}
      </View>
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, borderTopWidth: 1, borderTopColor: t.lineSoft, padding: 10 }}>
        <TextInput
          testID="live-input"
          value={text}
          onChangeText={setText}
          multiline
          maxLength={4000}
          placeholder="Message the Codaq team…"
          placeholderTextColor={t.slate}
          selectionColor={t.pink}
          style={{ flex: 1, maxHeight: 110, minHeight: 40, borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.obsidian, paddingHorizontal: 12, paddingVertical: 8, color: t.white, fontFamily: fonts.regular, fontSize: 15 }}
        />
        <Pressable testID="live-send" accessibilityRole="button" accessibilityLabel="Send" disabled={busy || !text.trim()} onPress={() => void send()} style={{ width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: text.trim() ? t.pink : t.fill }}>
          {busy ? <ActivityIndicator size="small" color="#fff" /> : <ArrowUp size={16} color={text.trim() ? "#fff" : t.slate} />}
        </Pressable>
      </View>
    </Card>
  );
}

/** "Grace from Codaq Support" → "Grace"; older replies just say "Codaq Support". */
function staffFirst(authorName: string): string {
  const m = /^(.+?) from Codaq Support$/.exec(authorName ?? "");
  return m ? m[1]! : "Codaq Support";
}
