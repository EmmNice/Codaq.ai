import { AlertTriangle, Info } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Modal, Pressable, View } from "react-native";
import { userMessage } from "@/lib/errors";
import { radius, useTheme } from "@/lib/theme";
import { Button, Text } from "./ui";

/**
 * Codaq's own dialog, used instead of the system Alert (the grey Material box looks out of place in
 * the app). Same call shape as Alert.alert, so it is a drop-in:
 *
 *   showDialog("Delete it?", "It can't be undone.", [{ text: "Cancel", style: "cancel" }, { text: "Delete", style: "destructive", onPress: remove }])
 *
 * If a button's onPress returns a promise, the dialog stays open with a spinner on that button and
 * shows the error inside the dialog if it fails, so the user always sees what happened.
 * <DialogHost /> is mounted once in the root layout.
 */
export interface DialogButton {
  text: string;
  style?: "default" | "cancel" | "destructive";
  onPress?: () => void | Promise<unknown>;
}
interface DialogRequest {
  id: number;
  title: string;
  body?: string;
  buttons: DialogButton[];
}

let nextId = 1;
let queue: DialogRequest[] = [];
const listeners = new Set<(q: DialogRequest[]) => void>();
const emit = () => listeners.forEach((l) => l(queue));

export function showDialog(title: string, body?: string, buttons?: DialogButton[]) {
  queue = [...queue, { id: nextId++, title, body, buttons: buttons?.length ? buttons : [{ text: "OK", style: "cancel" }] }];
  emit();
}

function close(id: number) {
  queue = queue.filter((d) => d.id !== id);
  emit();
}

// Hosts stack up: one in the root layout, plus one inside any full-screen Modal (iOS can't show a
// second Modal from outside an open one). Only the newest mounted host draws the dialog.
let hosts: number[] = [];
let nextHost = 1;

export function DialogHost() {
  const [items, setItems] = useState(queue);
  const [me] = useState(() => nextHost++);
  const [, rerender] = useState(0);
  useEffect(() => {
    hosts = [...hosts, me];
    const l = (q: DialogRequest[]) => (setItems(q), rerender((n) => n + 1));
    listeners.add(l);
    emit();
    return () => {
      hosts = hosts.filter((h) => h !== me);
      listeners.delete(l);
      emit();
    };
  }, [me]);
  const current = items[0];
  return current && hosts[hosts.length - 1] === me ? <DialogView key={current.id} dialog={current} /> : null;
}

function DialogView({ dialog }: { dialog: DialogRequest }) {
  const t = useTheme();
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const destructive = dialog.buttons.some((b) => b.style === "destructive");
  const cancel = dialog.buttons.find((b) => b.style === "cancel");
  // Actions first (the main one on top), Cancel last: easy to reach with a thumb.
  const ordered = [...dialog.buttons.filter((b) => b.style !== "cancel").reverse(), ...(cancel ? [cancel] : [])];

  const press = async (b: DialogButton, i: number) => {
    if (busy !== null) return;
    setError(null);
    try {
      const r = b.onPress?.();
      if (r && typeof (r as Promise<unknown>).then === "function") {
        setBusy(i);
        await r;
      }
      close(dialog.id);
    } catch (e) {
      setBusy(null);
      setError(userMessage(e));
    }
  };
  const dismiss = () => {
    if (busy !== null) return;
    if (cancel) void press(cancel, ordered.indexOf(cancel));
    else if (dialog.buttons.length === 1) void press(dialog.buttons[0]!, 0);
  };

  const Icon = destructive ? AlertTriangle : Info;
  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={dismiss}>
      <View style={{ flex: 1, justifyContent: "center", padding: 24 }}>
        <Pressable accessibilityLabel="Close" onPress={dismiss} style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.6)" }} />
        <View
          testID="dialog"
          accessibilityViewIsModal
          accessibilityRole="alert"
          style={{ alignSelf: "center", width: "100%", maxWidth: 420, backgroundColor: t.charcoal, borderRadius: radius["2xl"], borderWidth: 1, borderColor: t.line, padding: 20, gap: 14 }}
        >
          <View style={{ width: 40, height: 40, borderRadius: radius.full, alignItems: "center", justifyContent: "center", backgroundColor: destructive ? `${t.danger}1f` : t.fill }}>
            <Icon size={20} color={destructive ? t.danger : t.slate2} />
          </View>
          <View style={{ gap: 6 }}>
            <Text testID="dialog-title" tone="white" weight="600" style={{ fontSize: 18, lineHeight: 24 }}>
              {dialog.title}
            </Text>
            {dialog.body ? (
              <Text selectable style={{ fontSize: 14, lineHeight: 21 }}>
                {dialog.body}
              </Text>
            ) : null}
          </View>
          {error ? (
            <Text testID="dialog-error" tone="danger" style={{ fontSize: 13, lineHeight: 19 }}>
              {error}
            </Text>
          ) : null}
          <View style={{ gap: 8, marginTop: 4 }}>
            {ordered.map((b, i) => (
              <Button
                key={`${b.text}-${i}`}
                title={b.text}
                testID={`dialog-${b.text.toLowerCase().replace(/\s+/g, "-")}`}
                variant={b.style === "destructive" ? "danger" : b.style === "cancel" ? "outline" : i === 0 ? "primary" : "outline"}
                busy={busy === i}
                disabled={busy !== null && busy !== i}
                onPress={() => void press(b, i)}
              />
            ))}
          </View>
        </View>
      </View>
    </Modal>
  );
}

/**
 * Asked once, on a paid user's first message: Ask first or Autonomous. Resolves with the choice
 * (the caller saves it; Settings → AI & agent changes it later).
 */
export function chooseAutonomy(): Promise<"ask" | "auto"> {
  return new Promise((resolve) =>
    showDialog("How should Codaq work?", "Ask first: Codaq stops and asks before sensitive steps (deleting files, adding packages, risky commands).\n\nAutonomous: it works through the whole task without stopping. You can still message it while it works.\n\nYou can change this any time in Settings → AI & agent.", [
      { text: "Autonomous", onPress: () => resolve("auto") },
      { text: "Ask first", onPress: () => resolve("ask") },
    ]),
  );
}
