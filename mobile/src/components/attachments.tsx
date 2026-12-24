import * as ImagePicker from "expo-image-picker";
import { Film, Paperclip, X } from "lucide-react-native";
import { useRef, useState } from "react";
import { ActivityIndicator, Image, Pressable, View } from "react-native";
import { Text } from "@/components/ui";
import { api } from "@/lib/api";
import { userMessage } from "@/lib/errors";
import { radius, useTheme } from "@/lib/theme";

export interface PendingAttachment {
  localId: string;
  id?: string;
  name: string;
  kind: "image" | "video";
  uri: string;
  error?: string;
}
const MAX_FILES = 4;

/** Picks photos/videos and uploads each straight to Codaq's private storage (presigned PUT). */
export function useAttachments() {
  const [items, setItems] = useState<PendingAttachment[]>([]);
  const count = useRef(0);
  const update = (fn: (l: PendingAttachment[]) => PendingAttachment[]) =>
    setItems((l) => {
      const next = fn(l);
      count.current = next.length;
      return next;
    });
  const patch = (localId: string, p: Partial<PendingAttachment>) => update((l) => l.map((i) => (i.localId === localId ? { ...i, ...p } : i)));

  const pick = async () => {
    const left = MAX_FILES - count.current;
    if (left <= 0) return;
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return;
    // quality < 1 re-encodes photos as smaller JPEGs: quicker on slow networks.
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images", "videos"], allowsMultipleSelection: true, selectionLimit: left, quality: 0.6 });
    if (r.canceled) return;
    for (const a of r.assets.slice(0, left)) {
      const kind = a.type === "video" ? "video" : "image";
      const localId = Math.random().toString(36).slice(2);
      const name = a.fileName ?? (kind === "video" ? "video.mp4" : "photo.jpg");
      count.current++;
      update((l) => [...l, { localId, name, kind, uri: a.uri }]);
      try {
        const blob = await (await fetch(a.uri)).blob();
        const type = a.mimeType ?? blob.type ?? (kind === "video" ? "video/mp4" : "image/jpeg");
        const up = await api<{ id: string; uploadUrl: string }>("/attachments", { method: "POST", body: { name, contentType: type, size: blob.size } });
        const res = await fetch(up.uploadUrl, { method: "PUT", headers: { "content-type": type }, body: blob });
        if (!res.ok) throw new Error(`Upload failed (${res.status})`);
        patch(localId, { id: up.id });
      } catch (e) {
        patch(localId, { error: userMessage(e) });
      }
    }
  };
  return {
    items,
    pick,
    remove: (localId: string) => update((l) => l.filter((i) => i.localId !== localId)),
    clear: () => update(() => []),
    ready: items.filter((i) => i.id && !i.error).map((i) => i.id!),
    uploading: items.some((i) => !i.id && !i.error),
  };
}

export function AttachButton({ onPress, disabled }: { onPress: () => void; disabled?: boolean }) {
  const t = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Attach photos or a video" disabled={disabled} onPress={onPress} hitSlop={6} style={{ padding: 6, opacity: disabled ? 0.5 : 1 }}>
      <Paperclip size={18} color={t.slate2} />
    </Pressable>
  );
}

export function AttachmentChips({ items, onRemove }: { items: PendingAttachment[]; onRemove: (localId: string) => void }) {
  const t = useTheme();
  if (!items.length) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
      {items.map((a) => (
        <View key={a.localId} style={{ width: 64, height: 64, borderRadius: radius.lg, overflow: "hidden", borderWidth: 1, borderColor: a.error ? t.danger : t.line, backgroundColor: t.fill, alignItems: "center", justifyContent: "center" }}>
          {a.kind === "image" ? <Image source={{ uri: a.uri }} style={{ width: 64, height: 64 }} /> : <Film size={20} color={t.slate2} />}
          {!a.id && !a.error ? (
            <View style={{ position: "absolute", inset: 0, alignItems: "center", justifyContent: "center", backgroundColor: t.scrim }}>
              <ActivityIndicator size="small" color="#fff" />
            </View>
          ) : null}
          {a.error ? (
            <View style={{ position: "absolute", bottom: 0, left: 0, right: 0, backgroundColor: t.danger }}>
              <Text tone="white" numberOfLines={1} style={{ fontSize: 9, textAlign: "center" }}>Failed</Text>
            </View>
          ) : null}
          <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${a.name}`} onPress={() => onRemove(a.localId)} hitSlop={6} style={{ position: "absolute", top: 2, right: 2, borderRadius: 10, backgroundColor: t.scrim, padding: 2 }}>
            <X size={12} color="#fff" />
          </Pressable>
        </View>
      ))}
    </View>
  );
}
