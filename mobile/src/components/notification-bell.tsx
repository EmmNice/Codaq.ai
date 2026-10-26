import { router } from "expo-router";
import { Bell, Download, Mail, CreditCard, Sparkles, X } from "lucide-react-native";
import { useState, useSyncExternalStore } from "react";
import { AppState, Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { AppNotification } from "@codaq/core";
import { notificationsApi, targetOf } from "@/lib/notifications";
import { radius, useTheme } from "@/lib/theme";
import { timeAgo } from "@/lib/time";
import { Text } from "./ui";

const ICON = { payment: CreditCard, agent_run: Sparkles, export_ready: Download, recap: Mail, system: Bell } as const;
const POLL_MS = 60_000;

/**
 * One shared poller for every bell (each screen in the stack has its own app bar): it runs while
 * at least one bell is mounted and the app is in the foreground.
 */
type Snapshot = { items: AppNotification[] | null; unread: number };
let snap: Snapshot = { items: null, unread: 0 };
const subs = new Set<() => void>();
let stop: (() => void) | null = null;
const emit = (next: Snapshot) => {
  snap = next;
  subs.forEach((l) => l());
};
async function load() {
  const r = await notificationsApi.list().catch(() => null);
  if (r) emit({ items: r.items, unread: r.unread });
}
function subscribe(l: () => void) {
  subs.add(l);
  if (!stop) {
    void load();
    const timer = setInterval(() => AppState.currentState === "active" && void load(), POLL_MS);
    const sub = AppState.addEventListener("change", (st) => st === "active" && void load());
    stop = () => (clearInterval(timer), sub.remove());
  }
  return () => {
    subs.delete(l);
    if (!subs.size && stop) {
      stop();
      stop = null;
    }
  };
}

/**
 * Port of the web's NotificationBell: finished agent tasks, export links and weekly recaps.
 * Checks every minute while the app is open, and when it comes back to the foreground.
 */
export function NotificationBell() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const { items, unread } = useSyncExternalStore(subscribe, () => snap);

  const show = () => {
    setOpen(true);
    if (unread) {
      emit({ ...snap, unread: 0 });
      void notificationsApi.read().then(load, () => undefined);
    }
  };

  const go = (n: AppNotification) => {
    const target = targetOf(n.url);
    if (!target) return;
    setOpen(false);
    if (target.kind === "project") router.push({ pathname: "/project/[id]", params: { id: target.id } });
    else if (target.kind === "export") router.push({ pathname: "/settings/[section]", params: { section: "data", export: target.id } });
    else router.push(target.path as never);
  };

  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={unread ? `Notifications, ${unread} new` : "Notifications"} onPress={show} style={{ padding: 10 }}>
        <Bell size={20} strokeWidth={1.75} color={t.slate2} />
        {unread > 0 ? (
          <View style={{ position: "absolute", top: 4, right: 4, minWidth: 16, height: 16, borderRadius: 8, paddingHorizontal: 3, backgroundColor: t.pink, alignItems: "center", justifyContent: "center" }}>
            <Text weight="600" style={{ color: "#fff", fontSize: 10, lineHeight: 16 }}>{unread > 9 ? "9+" : unread}</Text>
          </View>
        ) : null}
      </Pressable>
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)} statusBarTranslucent>
        <Pressable style={{ flex: 1, backgroundColor: t.scrim }} onPress={() => setOpen(false)} accessibilityLabel="Close" />
        <View accessibilityViewIsModal style={{ maxHeight: "75%", backgroundColor: t.charcoal, borderTopLeftRadius: radius["2xl"], borderTopRightRadius: radius["2xl"], borderWidth: 1, borderColor: t.line, paddingBottom: insets.bottom }}>
          <View style={{ flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: t.lineSoft, paddingHorizontal: 16, paddingVertical: 12 }}>
            <Text tone="white" weight="600" accessibilityRole="header" style={{ flex: 1, fontSize: 15 }}>Notifications</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" hitSlop={8} onPress={() => setOpen(false)}>
              <X size={18} color={t.slate2} />
            </Pressable>
          </View>
          <ScrollView>
            {items === null ? (
              <Text tone="slate" style={{ padding: 24, textAlign: "center", fontSize: 14 }}>Loading…</Text>
            ) : items.length === 0 ? (
              <Text tone="slate" style={{ padding: 28, textAlign: "center", fontSize: 14, lineHeight: 20 }}>Nothing yet. You&apos;ll see finished agent tasks, exports and your weekly recap here.</Text>
            ) : (
              items.map((n, i) => {
                const Icon = ICON[n.kind] ?? Bell;
                const linked = Boolean(targetOf(n.url));
                return (
                  <Pressable
                    key={n.id}
                    accessibilityRole={linked ? "button" : "text"}
                    disabled={!linked}
                    onPress={() => go(n)}
                    style={({ pressed }) => ({ flexDirection: "row", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: i ? 1 : 0, borderTopColor: t.lineSoft, backgroundColor: pressed ? t.fill : "transparent" })}
                  >
                    <Icon size={16} color={t.pink} style={{ marginTop: 2 }} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text tone={n.read ? "slate2" : "white"} weight={n.read ? "400" : "500"} style={{ fontSize: 14 }}>{n.title}</Text>
                      <Text tone="slate" numberOfLines={3} style={{ marginTop: 2, fontSize: 12, lineHeight: 17 }}>{n.body}</Text>
                      <Text tone="slate" style={{ marginTop: 4, fontSize: 11 }}>{timeAgo(n.createdAt)}</Text>
                    </View>
                  </Pressable>
                );
              })
            )}
          </ScrollView>
          <Pressable accessibilityRole="link" onPress={() => (setOpen(false), router.push({ pathname: "/settings/[section]", params: { section: "notifications" } }))} style={{ borderTopWidth: 1, borderTopColor: t.lineSoft, paddingHorizontal: 16, paddingVertical: 12 }}>
            <Text tone="pink" style={{ fontSize: 13 }}>Notification settings</Text>
          </Pressable>
        </View>
      </Modal>
    </>
  );
}
