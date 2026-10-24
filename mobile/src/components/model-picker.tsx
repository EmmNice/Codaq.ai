import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSession } from "@/lib/session";
import { radius, useTheme } from "@/lib/theme";
import { Text } from "./ui";

const planLabel = (p?: string) => (p ? `${p.charAt(0)}${p.slice(1).toLowerCase()}+` : "Higher plan");

/** "auto" (Codaq routes each request) or one of the models the account's plan allows. */
export function ModelPicker({ value, onChange, disabled }: { value: string; onChange: (m: string) => void; disabled?: boolean }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { me } = useSession();
  const [open, setOpen] = useState(false);
  const models = me?.models ?? [];
  const label = value === "auto" ? "Auto" : (models.find((m) => m.id === value)?.label ?? "Auto");

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Model: ${label}`}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={[styles.chip, { borderColor: t.line, opacity: disabled ? 0.5 : 1 }]}
      >
        <Text tone="body" style={{ fontSize: 13 }}>{label} ▾</Text>
      </Pressable>
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)} accessibilityLabel="Close" />
        <View style={[styles.sheet, { backgroundColor: t.card, borderColor: t.line, paddingBottom: insets.bottom + 16 }]}>
          <Text style={{ fontSize: 17, fontWeight: "600", marginBottom: 8 }}>Model</Text>
          <ScrollView style={{ maxHeight: 420 }}>
            {[{ id: "auto", label: "Auto", description: "Codaq picks the best model for each request.", available: true, minPlan: "FREE" }, ...models].map((m) => (
              <Pressable
                key={m.id}
                accessibilityRole="button"
                accessibilityState={{ selected: m.id === value, disabled: !m.available }}
                disabled={!m.available}
                onPress={() => {
                  onChange(m.id);
                  setOpen(false);
                }}
                style={[styles.option, { borderColor: m.id === value ? t.pink : t.lineSoft, opacity: m.available ? 1 : 0.45 }]}
              >
                <Text style={{ fontWeight: "600" }}>
                  {m.label}
                  {!m.available ? ` · ${planLabel(m.minPlan)}` : ""}
                </Text>
                <Text tone="muted" style={{ fontSize: 13 }} numberOfLines={2}>{m.description}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  chip: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 7 },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)" },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, borderWidth: 1, padding: 16 },
  option: { borderWidth: 1, borderRadius: radius.button, padding: 12, marginBottom: 8, gap: 2 },
});
