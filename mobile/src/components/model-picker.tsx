import { Check, ChevronDown, Lock, Sparkles } from "lucide-react-native";
import { useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { firstPlanWith, useAppConfig } from "@/lib/app-config";
import { useSession } from "@/lib/session";
import { radius, useTheme } from "@/lib/theme";
import { Text } from "./ui";

/**
 * Port of apps/web/src/components/prompt/model-picker.tsx: the "● Auto ▾" pill and the list of
 * models the server offers (locked ones show the plan they need). Opens as a bottom sheet.
 */
const AUTO = { id: "auto", label: "Auto", description: "Codaq picks the best model per task", available: true, minPlan: undefined as string | undefined };

export function ModelPicker({ value, onChange, disabled }: { value: string; onChange: (m: string) => void; disabled?: boolean }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { me } = useSession();
  const [open, setOpen] = useState(false);
  const cfg = useAppConfig();
  const models = me?.models ?? [];
  const options = [AUTO, ...models];
  const lockFor = (id: string) => {
    const m = models.find((x) => x.id === id);
    return m && !m.available ? (m.minPlan ?? firstPlanWith(cfg, (l) => l.agent)?.id ?? "PRO") : null;
  };
  // A saved choice the plan no longer includes (or that is no longer offered) falls back to Auto.
  const current = (!lockFor(value) && options.find((o) => o.id === value)) || AUTO;

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`AI model: ${current.label}`}
        accessibilityState={{ expanded: open, disabled: Boolean(disabled) }}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          borderRadius: radius.full,
          borderWidth: 1,
          borderColor: pressed ? `${t.pink}99` : t.line,
          backgroundColor: t.obsidian,
          paddingHorizontal: 12,
          paddingVertical: 6,
          opacity: disabled ? 0.5 : 1,
        })}
      >
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: t.pink }} />
        <Text tone="white" weight="500" style={{ fontSize: 12 }}>{current.label}</Text>
        <ChevronDown size={14} color={t.slate} />
      </Pressable>
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)} statusBarTranslucent>
        <Pressable style={{ flex: 1, backgroundColor: t.scrim }} onPress={() => setOpen(false)} accessibilityLabel="Close" />
        <View accessibilityViewIsModal style={{ maxHeight: "75%", backgroundColor: t.charcoal, borderTopLeftRadius: radius["2xl"], borderTopRightRadius: radius["2xl"], borderWidth: 1, borderColor: t.line, padding: 6, paddingBottom: 6 + insets.bottom }}>
          <Text tone="slate" weight="600" style={{ fontSize: 12, letterSpacing: 1.2, textTransform: "uppercase", paddingHorizontal: 12, paddingTop: 12, paddingBottom: 6 }}>AI model</Text>
          <ScrollView accessibilityRole="list">
            {options.map((o) => {
              const lock = o.id === "auto" ? null : lockFor(o.id);
              const selected = o.id === current.id;
              return (
                <Pressable
                  key={o.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected, disabled: Boolean(lock) }}
                  disabled={Boolean(lock)}
                  onPress={() => {
                    onChange(o.id);
                    setOpen(false);
                  }}
                  style={({ pressed }) => ({ flexDirection: "row", alignItems: "flex-start", gap: 10, borderRadius: radius.lg, paddingHorizontal: 10, paddingVertical: 10, opacity: lock ? 0.6 : 1, backgroundColor: selected ? t.pinkTint : pressed ? t.fill : "transparent" })}
                >
                  {o.id === "auto" ? <Sparkles size={16} color={t.pink} style={{ marginTop: 2 }} /> : <View style={{ marginTop: 6, width: 8, height: 8, borderRadius: 4, backgroundColor: `${t.slate}99` }} />}
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text tone="white" weight="500" numberOfLines={1} style={{ fontSize: 14 }}>{o.label}</Text>
                    <Text tone="slate" numberOfLines={2} style={{ fontSize: 12, lineHeight: 16 }}>{o.description}</Text>
                  </View>
                  {lock ? (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, borderRadius: radius.full, backgroundColor: t.pinkTint, paddingHorizontal: 8, paddingVertical: 2 }}>
                      <Lock size={12} color={t.pink} />
                      <Text tone="pink" weight="600" style={{ fontSize: 10 }}>{cfg.plans[lock as keyof typeof cfg.plans]?.shortName ?? cfg.plans[lock as keyof typeof cfg.plans]?.name ?? lock}</Text>
                    </View>
                  ) : selected ? (
                    <Check size={16} color={t.pink} style={{ marginTop: 2 }} />
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>
          {models.some((m) => !m.available) ? (
            <Text tone="slate" style={{ borderTopWidth: 1, borderTopColor: t.lineSoft, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 6, fontSize: 12 }}>
              Locked models are included in higher plans.
            </Text>
          ) : null}
        </View>
      </Modal>
    </>
  );
}
